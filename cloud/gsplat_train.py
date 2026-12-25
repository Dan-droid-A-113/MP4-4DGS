"""Alpha-aware 3DGS trainer on gsplat (Linux + CUDA).
Input: a Brush-style dataset dir made by the pipeline: <data>/images/*.png (RGBA, RGB = photo, A = matte) and <data>/sparse/0/{cameras,images,points3D}.txt (PINHOLE).
Train views = all but every 8th sorted image (same split as Brush --eval-split-every 8); eval views = every 8th.
Loss (composited on black): (1-ssim_w)*L1(render, photo*matte) + ssim_w*(1-SSIM) + alpha_w*L1(render_alpha, matte).
Options: --alpha-w 0 gives the plain masked baseline; --prune-frac f prunes the least important f of splats at --prune-at, then fine-tunes.
Importance = opacity * mean scale^2 * (fraction of train views in which the splat is visible) -- a simple heuristic, not a published method.
Whole pictures (the RGB version, Room scans): --whole turns on MCMC densification, opacity and size penalties, depth supervision and the
floater prune of floaters.py. Without it training is exactly what it was.
Outputs: <out>/splats.ply (standard 3DGS PLY, opens in SuperSplat), <out>/metrics.json (same fair metrics as tools/sweep_brush.py).
Usage: python gsplat_train.py <data_dir> <out_dir> [--steps 15000] [--alpha-w 0.1] [--ssim-w 0.2] [--prune-frac 0.0] [--prune-at 12000] [--max-splats 400000] [--seed 42]"""
import argparse, json, math, time
from pathlib import Path
import cv2, numpy as np, torch
from gsplat.rendering import rasterization
from gsplat.strategy import DefaultStrategy, MCMCStrategy
import floaters

ap = argparse.ArgumentParser()
ap.add_argument("data"); ap.add_argument("out")
ap.add_argument("--steps", type=int, default=15000); ap.add_argument("--alpha-w", type=float, default=0.1); ap.add_argument("--ssim-w", type=float, default=0.2)
ap.add_argument("--prune-frac", type=float, default=0.0); ap.add_argument("--prune-at", type=int, default=12000)
ap.add_argument("--max-splats", type=int, default=400000); ap.add_argument("--seed", type=int, default=42); ap.add_argument("--sh-degree", type=int, default=3)
ap.add_argument("--long-side", type=int, default=1280, help="render at this long side (Brush used 720 short side)")
ap.add_argument("--short-side", type=int, default=0, help="render at this short side instead (what --train-res means)")
ap.add_argument("--eval-dir", default=None, help="pipeline mode: also write each held-out render as <stem>.png (uint8 BGR) here, like Brush --eval-save-to-disk")
ap.add_argument("--ply-path", default=None, help="pipeline mode: write the PLY to this path instead of <out>/splats.ply")
ap.add_argument("--scene", choices=("subject", "room"), default="subject", help="room: the cameras stand inside the scene, so its size is also judged from the 3D points")
ap.add_argument("--whole", action="store_true", help="the whole picture is trained, nothing is cut out: keep free space empty (see floaters.py)")
ap.add_argument("--strategy", choices=("auto", "default", "mcmc"), default="auto", help="auto: mcmc with --whole, else default")
ap.add_argument("--opacity-reg", type=float, default=0.01, help="--whole with mcmc: penalty on opacity, so splats nothing needs fade away")
ap.add_argument("--scale-reg", type=float, default=0.01, help="--whole with mcmc: penalty on size (measured against the scene)")
ap.add_argument("--sparse-w", type=float, default=0.01, help="--whole: weight of the depth of COLMAP points")
ap.add_argument("--dense-w", type=float, default=0.5, help="--whole: starting weight of the MoGe depth (fades to 2%% of it); 0 = off")
ap.add_argument("--no-prune", action="store_true", help="--whole: skip the floater prune")
a = ap.parse_args()
torch.manual_seed(a.seed); np.random.seed(a.seed)
dev = "cuda"
data, out = Path(a.data), Path(a.out); out.mkdir(parents=True, exist_ok=True)


def qvec2rot(q):
    w, x, y, z = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def read_scene():
    cams = {}
    for l in open(data / "sparse/0/cameras.txt"):
        if l.startswith("#") or not l.strip(): continue
        p = l.split(); assert p[1] == "PINHOLE", "undistort to PINHOLE first"
        cams[int(p[0])] = (int(p[2]), int(p[3]), *map(float, p[4:8]))
    ims = []
    lines = [l for l in open(data / "sparse/0/images.txt") if not l.startswith("#")]
    for i in range(0, len(lines) - 1, 2):
        p = lines[i].split(); q = np.array(list(map(float, p[1:5]))); t = np.array(list(map(float, p[5:8])))
        W, H, fx, fy, cx, cy = cams[int(p[8])]
        w2c = np.eye(4); w2c[:3, :3] = qvec2rot(q); w2c[:3, 3] = t
        ims.append({"name": p[9], "w2c": w2c, "K": np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1.0]]), "W": W, "H": H})
    ims.sort(key=lambda d: d["name"])
    pts, cols = [], []
    for l in open(data / "sparse/0/points3D.txt"):
        if l.startswith("#") or not l.strip(): continue
        p = l.split(); pts.append(list(map(float, p[1:4]))); cols.append(list(map(float, p[4:7])))
    return ims, np.array(pts, np.float32), np.array(cols, np.float32) / 255.0


def load(im):
    """-> (K scaled, W, H, target rgb*matte [H,W,3] float32 0..1, matte [H,W,1])"""
    rgba = cv2.imread(str(data / "images" / im["name"]), cv2.IMREAD_UNCHANGED)
    if rgba.ndim == 2 or rgba.shape[2] == 3:   # rgb arm: plain photo, matte = 1 everywhere
        rgba = np.dstack([rgba[:, :, :3] if rgba.ndim == 3 else np.dstack([rgba] * 3), np.full(rgba.shape[:2], 255, np.uint8)])
    s = min(1.0, a.short_side / min(im["W"], im["H"])) if a.short_side else a.long_side / max(im["W"], im["H"]); W, H = int(round(im["W"] * s)), int(round(im["H"] * s))
    rgba = cv2.resize(rgba, (W, H), interpolation=cv2.INTER_AREA)
    rgb = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0; m = rgba[:, :, 3:4].astype(np.float32) / 255.0
    K = im["K"].copy(); K[:2] *= s
    return K, W, H, rgb * m, m


ims, pts, cols = read_scene()
test_idx = set(range(0, len(ims), 8)); train = [im for i, im in enumerate(ims) if i not in test_idx]; test = [im for i, im in enumerate(ims) if i in test_idx]
print(f"{len(train)} train / {len(test)} test views, {len(pts)} init points", flush=True)
# --- whole pictures: what is known about depth
whole = a.whole; mcmc = a.strategy == "mcmc" or (a.strategy == "auto" and whole)
sparse, dense = {}, {}
if whole:
    sparse = floaters.sparse_depths(data / "sparse/0", ims)
    if a.dense_w > 0:
        def frames():
            for im in train:
                K, W, H, tgt, _ = load(im); yield im["name"], torch.tensor(tgt, device=dev), W / im["W"], math.degrees(2 * math.atan(W / 2 / K[0, 0]))
        dense = floaters.dense_disparities(frames(), sparse, dev)
cache = {}
def get(im):
    if im["name"] not in cache:
        K, W, H, tgt, m = load(im)
        cache[im["name"]] = (torch.tensor(K, dtype=torch.float32, device=dev), W, H, torch.tensor(tgt, device=dev), torch.tensor(m, device=dev))
    return cache[im["name"]]

# --- parameters (standard 3DGS parameterisation, as in gsplat's examples)
N = len(pts); P = torch.tensor(pts, device=dev)
d = torch.cdist(P[:4096], P).topk(4, largest=False).values[:, 1:].mean(1) if N > 4 else torch.ones(1, device=dev)
init_scale = float(d.median().clamp_min(1e-4))
if mcmc:   # MCMC starts from small, fairly solid splats, each sized by its own neighbours (gsplat's preset)
    knn = torch.cat([torch.cdist(q, P).topk(4, largest=False).values[:, 1:].mean(1) for q in P.split(2048)])
    log_scale = torch.log((0.1 * knn).clamp(1e-6, 0.1 * float(knn.quantile(0.98))))[:, None].repeat(1, 3)
else: log_scale = torch.full((N, 3), math.log(init_scale), device=dev)
sh0 = ((torch.tensor(cols, device=dev) - 0.5) / 0.28209479177387814)[:, None, :]
shN = torch.zeros((N, (a.sh_degree + 1) ** 2 - 1, 3), device=dev)
params = torch.nn.ParameterDict({"means": torch.nn.Parameter(P), "scales": torch.nn.Parameter(log_scale),
                                 "quats": torch.nn.Parameter(torch.nn.functional.normalize(torch.randn(N, 4, device=dev), dim=-1)),
                                 "opacities": torch.nn.Parameter(torch.logit(torch.full((N,), 0.5 if mcmc else 0.1, device=dev))),
                                 "sh0": torch.nn.Parameter(sh0), "shN": torch.nn.Parameter(shN)})
# scene scale from the camera centres (as gsplat's simple_trainer does). The old point-cloud radius was ~10x too big on
# real clips because of far-away SfM outliers, which made the means LR too high and stopped big blurry splats being split/pruned.
cc = np.array([-im["w2c"][:3, :3].T @ im["w2c"][:3, 3] for im in ims])
scene_scale = float(np.linalg.norm(cc - cc.mean(0), axis=1).max()) * 1.1
if a.scene == "room" and N > 10:
    # filmed from inside, the cameras can sit close together while the walls are far away: a scale from the cameras alone would
    # cap splat sizes far too small. Use half the typical camera-to-point distance when that is larger.
    by_points = 0.5 * float(np.median(np.linalg.norm(pts - cc.mean(0), axis=1)))
    if by_points > scene_scale: print(f"room: scene scale raised from {scene_scale:.3f} (cameras) to {by_points:.3f} (points)", flush=True); scene_scale = by_points
print(f"scene scale {scene_scale:.3f} (cameras); point-cloud radius would be {float((P - P.mean(0)).norm(dim=1).max()) * 1.1:.3f}", flush=True)
lrs = {"means": 1.6e-4 * scene_scale, "scales": 5e-3, "quats": 1e-3, "opacities": 5e-2, "sh0": 2.5e-3, "shN": 2.5e-3 / 20}
opts = {k: torch.optim.Adam([{"params": params[k], "lr": lrs[k], "name": k}], eps=1e-15) for k in params}
stop_at = int(a.steps * 0.8)
strategy = MCMCStrategy(cap_max=a.max_splats, refine_stop_iter=stop_at, refine_every=min(100, max(25, a.steps // 150))) if mcmc else DefaultStrategy(refine_stop_iter=stop_at, verbose=False)
means_sched = torch.optim.lr_scheduler.ExponentialLR(opts["means"], gamma=0.01 ** (1.0 / max(a.steps, 1)))   # means LR decays 100x over training, as in gsplat/3DGS
strategy.check_sanity(params, opts); state = strategy.initialize_state() if mcmc else strategy.initialize_state(scene_scale=scene_scale)


def ssim_t(x, y):  # x,y [H,W,3]; 11x11 gaussian
    k = cv2.getGaussianKernel(11, 1.5); w = torch.tensor(k @ k.T, dtype=torch.float32, device=dev)[None, None].repeat(3, 1, 1, 1)
    f = lambda t: torch.nn.functional.conv2d(t.permute(2, 0, 1)[None], w, groups=3)
    mx, my = f(x), f(y); sx, sy, sxy = f(x * x) - mx ** 2, f(y * y) - my ** 2, f(x * y) - mx * my
    C1, C2 = 0.01 ** 2, 0.03 ** 2
    return (((2 * mx * my + C1) * (2 * sxy + C2)) / ((mx ** 2 + my ** 2 + C1) * (sx + sy + C2))).mean()


def importance():
    vis = torch.zeros(len(params["means"]), device=dev)
    with torch.no_grad():
        for im in train[:: max(1, len(train) // 40)]:
            K, W, H, _, _ = get(im); vm = torch.tensor(im["w2c"], dtype=torch.float32, device=dev)[None]
            _, _, info = rasterization(params["means"], torch.nn.functional.normalize(params["quats"], dim=-1), torch.exp(params["scales"]), torch.sigmoid(params["opacities"]),
                                       torch.cat([params["sh0"], params["shN"]], 1), vm, K[None], W, H, sh_degree=0, packed=False)
            vis += (info["radii"][0] > 0).all(-1).float() if info["radii"].dim() == 3 else (info["radii"][0] > 0).float()
        vis /= len(train[:: max(1, len(train) // 40)])
        return torch.sigmoid(params["opacities"]) * torch.exp(params["scales"]).mean(-1) ** 2 * vis


def prune(frac):
    imp = importance(); k = int(frac * len(imp)); keep = imp.argsort(descending=True)[: len(imp) - k]
    for key in params:
        params[key] = torch.nn.Parameter(params[key].data[keep]);
    for key in params:
        opts[key] = torch.optim.Adam([{"params": params[key], "lr": lrs[key], "name": key}], eps=1e-15)
    global state
    state = {kk: (v[keep] if torch.is_tensor(v) and v.shape[:1] == imp.shape else v) for kk, v in state.items()}
    print(f"pruned {k} splats -> {len(keep)}", flush=True)


def psnr(mse): return 10 * np.log10(1.0 / max(mse, 1e-12))


def as_view(im):
    K, W, H, _, _ = get(im); z = sparse[im["name"]][1]
    return torch.tensor(im["w2c"], dtype=torch.float32, device=dev)[None], K, W, H, 0.3 * float(np.percentile(z, 2)) if len(z) > 20 else 0.0


def train_psnr():
    e = []
    with torch.no_grad():
        for im in train[:: max(1, len(train) // 24)]:
            K, W, H, tgt, _ = get(im); vm = torch.tensor(im["w2c"], dtype=torch.float32, device=dev)[None]
            r = floaters._render(params, torch.cat([params["sh0"], params["shN"]], 1), vm, K, W, H, sh=a.sh_degree)[0][0]
            e.append(psnr(float(((r.clamp(0, 1) - tgt) ** 2).mean())))
    return float(np.mean(e))


prunes = []
def prune_floaters(step, final=False):
    if a.no_prune or not whole: return
    # while training goes on the surface closes again, so a cut may cost a little; the last one may not
    i = floaters.prune(params, opts, {} if mcmc else state, [as_view(im) for im in train], quality=train_psnr, max_loss_db=0.1 if final else 0.6)
    prunes.append({"step": step, **i}); print(f"floater prune at step {step}: {i}", flush=True)


t0 = time.time(); order = np.random.permutation(len(train)); oi = 0
for step in range(a.steps):
    if oi >= len(order): order = np.random.permutation(len(train)); oi = 0
    im = train[order[oi]]; oi += 1
    K, W, H, tgt, m = get(im)
    vm = torch.tensor(im["w2c"], dtype=torch.float32, device=dev)[None]
    sh_deg = min(a.sh_degree, step // 1000)
    r, al, info = rasterization(params["means"], torch.nn.functional.normalize(params["quats"], dim=-1), torch.exp(params["scales"]), torch.sigmoid(params["opacities"]),
                                torch.cat([params["sh0"], params["shN"]], 1), vm, K[None], W, H, sh_degree=sh_deg, packed=False, render_mode="RGB+ED" if whole else "RGB")
    r, al = r[0], al[0]
    if whole: r, dep = r[..., :3], r[..., 3]
    loss = (1 - a.ssim_w) * (r - tgt).abs().mean() + a.ssim_w * (1 - ssim_t(r, tgt)) + a.alpha_w * (al - m).abs().mean()
    if mcmc: loss = loss + a.opacity_reg * torch.sigmoid(params["opacities"]).mean() + a.scale_reg * torch.exp(params["scales"]).mean() / scene_scale
    if whole:
        near_d = 1 / dep.clamp_min(1e-3 * scene_scale); solid = al[..., 0].detach() > 0.5
        uv, z = sparse[im["name"]]
        if len(z) and a.sparse_w > 0:
            uv, z = torch.tensor(uv, device=dev) * (W / im["W"]), torch.tensor(z, device=dev)
            loss = loss + a.sparse_w * scene_scale * (floaters.sample(near_d, uv) - 1 / z).abs().mean()
        if im["name"] in dense:
            q = dense[im["name"]].to(dev).float(); q = torch.nn.functional.interpolate(q[None, None], size=(H, W), mode="bilinear", align_corners=False)[0, 0]
            ok = (q > 0) & solid
            if ok.sum() > 100: loss = loss + a.dense_w * 0.02 ** (step / a.steps) * (near_d - q)[ok].abs().mean() / q[ok].median()
    if not mcmc: strategy.step_pre_backward(params, opts, state, step, info)
    loss.backward()
    if not mcmc: strategy.step_post_backward(params, opts, state, step, info)
    for o in opts.values(): o.step(); o.zero_grad(set_to_none=True)
    means_sched.step()
    if mcmc:   # the noise is a step length x covariance: scene units are taken out, as gsplat's own trainer works on scenes of size 1
        strategy.step_post_backward(params, opts, state, step, info, lr=opts["means"].param_groups[0]["lr"] / scene_scale ** 2)
    if whole and step in (int(a.steps * 0.5), int(a.steps * 0.7), stop_at): prune_floaters(step)
    if a.prune_frac > 0 and step == a.prune_at: prune(a.prune_frac)
    if not mcmc and len(params["means"]) >= a.max_splats and strategy.refine_stop_iter > step:
        strategy.refine_stop_iter = step; print(f"splat cap {a.max_splats} reached at step {step}: densification stopped", flush=True)
    if step % 500 == 0: print(f"step {step} loss {loss.item():.4f} splats {len(params['means'])} {time.time()-t0:.0f}s", flush=True)
prune_floaters(a.steps, final=True)
train_s = round(time.time() - t0)
res = {"fg_old": [], "support": [], "core": [], "edge": []}
with torch.no_grad():
    for im in test:
        K, W, H, tgt, m = get(im); vm = torch.tensor(im["w2c"], dtype=torch.float32, device=dev)[None]
        r, al, _ = rasterization(params["means"], torch.nn.functional.normalize(params["quats"], dim=-1), torch.exp(params["scales"]), torch.sigmoid(params["opacities"]),
                                 torch.cat([params["sh0"], params["shN"]], 1), vm, K[None], W, H, sh_degree=a.sh_degree, packed=False)
        r = r[0].clamp(0, 1).cpu().numpy(); tg = tgt.cpu().numpy(); mm = m.cpu().numpy()[..., 0]
        if a.eval_dir:
            Path(a.eval_dir).mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(Path(a.eval_dir) / (Path(im["name"]).stem + ".png")), cv2.cvtColor((r * 255 + 0.5).astype(np.uint8), cv2.COLOR_RGB2BGR))
        photo = tg / np.maximum(mm[..., None], 1e-6)  # un-premultiplied photo (only where matte is not tiny)
        se_old = ((r - photo) ** 2).mean(2); res["fg_old"].append(psnr((se_old * mm).sum() / max(mm.sum(), 1e-9)))
        se = ((r - tg) ** 2).mean(2); sup = mm > 0.02; core = mm >= 0.98; edge = sup & ~core
        res["support"].append(psnr(se[sup].mean())); res["core"].append(psnr(se[core].mean()) if core.sum() > 50 else np.nan); res["edge"].append(psnr(se[edge].mean()) if edge.sum() > 50 else np.nan)
metrics = {k: round(float(np.nanmean(v)), 3) for k, v in res.items()}; metrics.update({"n_views": len(test), "splats": int(len(params["means"])), "train_s": train_s, "args": vars(a)})
if whole:   # how much of the picture still hangs in mid-air, over the held-out views (lower is better)
    tot, _, front = floaters.measure(params, [as_view(im) for im in test]); metrics.update(floating_pct=round(100 * float((tot * front).sum() / tot.sum()), 3), prunes=prunes, dense_frames=len(dense))
json.dump(metrics, open(out / "metrics.json", "w"), indent=1); print(metrics, flush=True)

# --- standard 3DGS PLY
with torch.no_grad():
    xyz = params["means"].cpu().numpy(); f_dc = params["sh0"].reshape(len(xyz), -1).cpu().numpy()
    f_rest = params["shN"].permute(0, 2, 1).reshape(len(xyz), -1).cpu().numpy()
    op = params["opacities"].cpu().numpy()[:, None]; sc = params["scales"].cpu().numpy(); qt = torch.nn.functional.normalize(params["quats"], dim=-1).cpu().numpy()
names = ["x", "y", "z", "nx", "ny", "nz"] + [f"f_dc_{i}" for i in range(3)] + [f"f_rest_{i}" for i in range(f_rest.shape[1])] + ["opacity"] + [f"scale_{i}" for i in range(3)] + [f"rot_{i}" for i in range(4)]
arr = np.concatenate([xyz, np.zeros_like(xyz), f_dc, f_rest, op, sc, qt], 1).astype("<f4")
ply_out = Path(a.ply_path) if a.ply_path else out / "splats.ply"; ply_out.parent.mkdir(parents=True, exist_ok=True)
with open(ply_out, "wb") as f:
    f.write(("ply\nformat binary_little_endian 1.0\nelement vertex %d\n" % len(arr) + "".join(f"property float {n}\n" for n in names) + "end_header\n").encode()); f.write(arr.tobytes())
print("wrote", ply_out, flush=True)
