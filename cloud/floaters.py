"""Keeping free space empty in a whole-picture scan (the RGB version and Room scans). Used by gsplat_train.py.

A cut-out subject is held together by its matte: everything outside it is taught to be transparent. A whole picture has no such
teacher, so splats are free to hang in mid-air wherever that lowers the error of a few views. Three things are done about it:

  sparse depth  every COLMAP point was triangulated by several cameras, so its distance from each of them is known.
  dense depth   MoGe-2 (Microsoft, MIT; already shipped for the matting) guesses the depth of every pixel. The guess is lined up with
                the COLMAP points of that frame first, and a frame where the two disagree is not used.
  prune         a splat is a floater when, in the views that see it, the surface behind it is what the picture really shows.

How the prune measures that: rendering a per-splat colour c gives sum_i w_i(p) c_i at pixel p, where w_i(p) is exactly how much splat i
adds to that pixel. The gradient of the summed picture with respect to c_i is therefore the splat's total contribution, and the gradient
of the picture weighted by the rendered depth D(p) gives the average depth of what is seen through it."""
import sys
from pathlib import Path
import numpy as np
import torch
from gsplat.rendering import rasterization
from gsplat.strategy.ops import remove

ROOT = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------- depth from the camera solve
def sparse_depths(txt_dir, ims):
    """{image name: (uv [n,2] in full-size pixels, depth [n])} from COLMAP's text model. Only well-supported points count."""
    xyz = {}
    for l in open(Path(txt_dir) / "points3D.txt"):
        if l.startswith("#") or not l.strip(): continue
        p = l.split()
        if float(p[7]) < 2.0 and (len(p) - 8) // 2 >= 3: xyz[int(p[0])] = (float(p[1]), float(p[2]), float(p[3]))
    lines = [l for l in open(Path(txt_dir) / "images.txt") if not l.startswith("#")]
    seen = {}
    for i in range(0, len(lines) - 1, 2):
        ids = {int(v) for v in lines[i + 1].split()[2::3]}
        seen[lines[i].split()[9]] = [xyz[j] for j in ids if j in xyz]
    out = {}
    for im in ims:
        P = np.array(seen.get(im["name"], []), np.float64).reshape(-1, 3)
        c = P @ im["w2c"][:3, :3].T + im["w2c"][:3, 3]; c = c[c[:, 2] > 1e-6]
        uv = np.stack([c[:, 0] / c[:, 2] * im["K"][0, 0] + im["K"][0, 2], c[:, 1] / c[:, 2] * im["K"][1, 1] + im["K"][1, 2]], 1)   # the picture is undistorted: project again
        ok = (uv[:, 0] >= 0) & (uv[:, 0] < im["W"]) & (uv[:, 1] >= 0) & (uv[:, 1] < im["H"])
        out[im["name"]] = (uv[ok].astype(np.float32), c[ok, 2].astype(np.float32))
    return out


def sample(img, uv):
    """Bilinear lookup of img [H,W] at pixel positions uv [n,2] (pixel centres at .5)."""
    H, W = img.shape
    g = torch.stack([uv[:, 0] / W * 2 - 1, uv[:, 1] / H * 2 - 1], -1)[None, None]
    return torch.nn.functional.grid_sample(img[None, None], g, align_corners=False, padding_mode="border")[0, 0, 0]


# ---------------------------------------------------------------- depth from a network, tied to the camera solve
def fit_disparity(pred, true, rounds=10):
    """Scale and shift that turn pred into true (both 1/depth), ignoring outliers. -> (scale, shift, median relative error) or None"""
    if len(pred) < 30: return None
    w = np.ones(len(pred)); s = t = 0.0
    for _ in range(rounds):
        A = np.stack([pred, np.ones_like(pred)], 1); s, t = np.linalg.lstsq(A * w[:, None], true * w, rcond=None)[0]
        r = np.abs(s * pred + t - true); w = 1 / np.sqrt(np.maximum(r, 1e-3 * np.median(true) + 0.3 * np.median(r)))
    return float(s), float(t), float(np.median(np.abs(s * pred + t - true) / true))


@torch.no_grad()
def dense_disparities(images, sparse, dev, max_err=0.12, side=560):
    """images: iterable of (name, rgb [H,W,3] 0..1 on dev, scale of that picture against full size, horizontal field of view in degrees).
    -> {name: 1/depth map in the scene's units (half precision, on the CPU; 0 where unknown)}. Empty when the network is not available."""
    out, bad = {}, 0
    try:
        if str(ROOT / "third_party" / "MoGe") not in sys.path: sys.path.insert(0, str(ROOT / "third_party" / "MoGe"))
        from moge.model.v2 import MoGeModel
        net = MoGeModel.from_pretrained(str(ROOT / "vfms" / "moge" / "model.pt")).to(dev).eval()
    except Exception as e:  # noqa
        print(f"dense depth not available, sparse depth only: {str(e)[:200]}", flush=True); return out
    for name, rgb, s, fov in images:
        H, W = rgb.shape[:2]; k = min(1.0, side / max(H, W))
        small = torch.nn.functional.interpolate(rgb.permute(2, 0, 1)[None], size=(round(H * k), round(W * k)), mode="area")[0].clamp(0, 1)
        d = net.infer(small, fov_x=fov, resolution_level=6)["depth"].float()
        disp = torch.where(torch.isfinite(d) & (d > 0), 1 / d.clamp_min(1e-6), torch.zeros_like(d))
        uv, z = sparse[name]; uv = torch.tensor(uv, device=dev) * s * k
        p = sample(disp, uv).cpu().numpy(); ok = p > 0
        fit = fit_disparity(p[ok].astype(np.float64), 1 / z[ok].astype(np.float64)) if ok.sum() >= 30 else None
        if fit is None or fit[0] <= 0 or fit[2] > max_err: bad += 1; continue
        a = fit[0] * disp + fit[1]
        out[name] = torch.where((disp > 0) & (a > 0), a, torch.zeros_like(a)).half().cpu()
    del net; torch.cuda.empty_cache()
    print(f"dense depth: {len(out)} frames lined up with the camera solve, {bad} left out", flush=True)
    return out


# ---------------------------------------------------------------- the prune
def _render(params, colors, vm, K, W, H, mode="RGB", sh=None):
    return rasterization(params["means"].detach(), torch.nn.functional.normalize(params["quats"].detach(), dim=-1), torch.exp(params["scales"].detach()),
                         torch.sigmoid(params["opacities"].detach()), colors, vm, K[None], W, H, sh_degree=sh, render_mode=mode, packed=False)


def measure(params, views, near=0.85):
    """views: list of (w2c tensor [1,4,4], K, W, H, nearest distance a real surface may have). Per splat, over all views:
    total contribution, the most it adds to any one view (in pixels), and the share of its contribution that hangs in front of the scene."""
    n = len(params["means"]); dev = params["means"].device
    tot, most, front = (torch.zeros(n, device=dev) for _ in range(3))
    size = torch.exp(params["scales"].detach()).max(-1).values; one = torch.ones(n, 1, device=dev)
    for vm, K, W, H, zmin in views:
        with torch.no_grad(): D = _render(params, one, vm, K, W, H, "ED")[0][0, ..., 0]
        c = torch.zeros(n, 2, device=dev, requires_grad=True)
        r = _render(params, c, vm, K, W, H)[0][0]
        g, = torch.autograd.grad(r[..., 0].sum() + (r[..., 1] * D).sum(), c)
        w = g[:, 0].clamp_min(0); behind = g[:, 1] / w.clamp_min(1e-9)
        z = params["means"].detach() @ vm[0, 2, :3] + vm[0, 2, 3]
        # clearly in front of what the picture shows there, even allowing for the splat's own size; or closer than anything real can be
        hang = ((z < near * behind) & (z + 2 * size < behind)) | (z < zmin)
        tot += w; front += w * hang; most = torch.maximum(most, w)
    return tot, most, front / tot.clamp_min(1e-9)


def prune(params, opts, state, views, quality=None, max_loss_db=0.1, share=0.5, min_px=0.5):
    """Remove floaters and splats no camera ever sees. With `quality` (a function returning the PSNR of the training views) a cut that
    costs more than max_loss_db is taken back and tried again with a stricter rule, so real surface is not eaten. -> dict for the log."""
    n0 = len(params["means"]); _, most, front = measure(params, views)
    unseen = most < min_px; info = {"before": n0, "unseen": int(unseen.sum())}
    q0 = quality() if quality else None
    for s in (share, 0.7, 0.9, None):
        drop = unseen | (front > s) if s is not None else unseen
        if quality:                                        # try it on a copy: opacity far below zero makes a splat vanish
            keep_op = params["opacities"].data.clone(); params["opacities"].data[drop] = -30.0
            q1 = quality(); params["opacities"].data.copy_(keep_op)
            info.update(psnr_before=round(q0, 3), psnr_after=round(q1, 3))
            if q0 - q1 > max_loss_db and s is not None: continue
        break
    info.update(floaters=int((drop & ~unseen).sum()), rule=s)
    if drop.any() and not drop.all(): remove(params, opts, state, drop)
    info["after"] = len(params["means"])
    return info
