"""Pipeline stage: held-out PSNR / SSIM + montage (run in gs-env). Arms: alpha, and rgb if trained.
Metrics (all on the held-out views):
  matte_region / on_black : the original E-005/E-006 definitions, kept for comparability. They compare the render with the UN-premultiplied photo, which
                            penalises the alpha arm at semi-transparent edge pixels (its render is premultiplied foreground; the photo contains background).
  core_dB  : fair, pixels where the GT matte >= 0.98 (solid object). Alpha-arm render vs photo; rgb-arm render vs photo. Trustworthy.
  edge_dB  : pixels with 0.02 < matte < 0.98. BIASED toward the rgb arm (the target is photo x matte, which still contains background); do not read as a fidelity gap.
  support_dB / ssim : whole support (matte > 0.02) on black; alpha render vs photo x matte, rgb render x GT matte vs photo x matte.
LPIPS is not computed (needs the lpips package and weights, not installed in gs-env)."""
import json, sys
from pathlib import Path
import cv2, numpy as np
job = Path(sys.argv[1]); cfg = json.load(open(job / "config.json")); steps = cfg["steps"]
rep = job / "reports"; rep.mkdir(exist_ok=True)
def psnr(mse): return 10 * np.log10(255.0 ** 2 / max(mse, 1e-9))
def ssim(a, b):
    """Mean SSIM, 11x11 Gaussian window (sigma 1.5), per channel, inputs uint8/float HxWx3 in 0..255."""
    a = a.astype(np.float64); b = b.astype(np.float64); C1, C2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)[5:-5, 5:-5]
    out = []
    for c in range(a.shape[2]):
        x, y = a[..., c], b[..., c]; mx, my = g(x), g(y)
        sx, sy, sxy = g(x * x) - mx ** 2, g(y * y) - my ** 2, g(x * y) - mx * my
        out.append((((2 * mx * my + C1) * (2 * sxy + C2)) / ((mx ** 2 + my ** 2 + C1) * (sx + sy + C2))).mean())
    return float(np.mean(out))
arms = ["alpha"] + (["rgb"] if cfg["rgb_arm"] else [])
ev = {arm: job / "brush_out" / arm / f"eval_{steps}" for arm in arms}
res = {arm: {"fg": [], "black": [], "ssim_black": [], "core": [], "edge": [], "support": []} for arm in arms}; tiles = []
files = sorted(ev["alpha"].glob("*.png")) if ev["alpha"].exists() else []
for fp in files:
    stem = fp.stem
    al = cv2.imread(str(job / "brush_data" / "alpha" / "images" / f"{stem}.png"), cv2.IMREAD_UNCHANGED)
    ra = cv2.imread(str(fp))
    H, W = ra.shape[:2]
    gt = cv2.resize(al[:, :, :3], (W, H), interpolation=cv2.INTER_AREA).astype(np.float64)
    a = cv2.resize(al[:, :, 3], (W, H), interpolation=cv2.INTER_AREA).astype(np.float64) / 255.0
    row = [gt.astype(np.uint8), (gt * a[..., None]).astype(np.uint8)]
    for arm in arms:
        im = cv2.imread(str(ev[arm] / fp.name))
        if im is None: continue
        if im.shape[:2] != (H, W): im = cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA)   # the rgb version is trained on larger pictures (tools/pipeline.py)
        d = im.astype(np.float64) - gt; se = (d ** 2).mean(axis=2)
        res[arm]["fg"].append(psnr((se * a).sum() / max(a.sum(), 1e-9))); res[arm]["black"].append(psnr((((d) * a[..., None]) ** 2).mean()))
        res[arm]["ssim_black"].append(ssim(im * a[..., None], gt * a[..., None]))
        comp = im.astype(np.float64) if arm == "alpha" else im.astype(np.float64) * a[..., None]      # alpha render is already on black
        se2 = ((comp - gt * a[..., None]) ** 2).mean(axis=2); sup = a > 0.02; core = a >= 0.98; edge = sup & ~core
        res[arm]["support"].append(psnr(se2[sup].mean()) if sup.sum() > 50 else np.nan)
        res[arm]["core"].append(psnr(se2[core].mean()) if core.sum() > 50 else np.nan)
        res[arm]["edge"].append(psnr(se2[edge].mean()) if edge.sum() > 50 else np.nan)
        row.append(im)
    tiles.append(row)
ds = {}
if (rep / "dataset.json").exists(): ds = json.load(open(rep / "dataset.json"))
out = {"n_views": len(files), "eval_mode": ds.get("eval", "standard"), "eval_gap": ds.get("eval_gap"), "crop": ds.get("crop"), "psnr": {}, "ssim": {}}
for arm in arms:
    if res[arm]["fg"]:
        out["psnr"][f"{arm}_matte_region_dB"] = round(float(np.mean(res[arm]["fg"])), 2)
        out["psnr"][f"{arm}_on_black_dB"] = round(float(np.mean(res[arm]["black"])), 2)
        out["ssim"][f"{arm}_on_black"] = round(float(np.mean(res[arm]["ssim_black"])), 4)
        for key in ("support", "core", "edge"):
            out["psnr"][f"{arm}_{key}_dB"] = round(float(np.nanmean(res[arm][key])), 2)
if tiles:
    pick = [tiles[i] for i in sorted({0, len(tiles) // 3, 2 * len(tiles) // 3, len(tiles) - 1})]
    th = 360; rows = []
    for r in pick:
        rows.append(np.hstack([cv2.resize(t, (int(t.shape[1] * th / t.shape[0]), th)) for t in r]))
    wmax = max(r.shape[1] for r in rows)
    rows = [np.pad(r, ((0, 0), (0, wmax - r.shape[1]), (0, 0))) for r in rows]
    cv2.imwrite(str(rep / "montage.jpg"), np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 90])
ps = out["psnr"]
if "rgb_matte_region_dB" in ps and "alpha_matte_region_dB" in ps:
    out["delta_rgb_minus_alpha_dB"] = {"matte_region_old": round(ps["rgb_matte_region_dB"] - ps["alpha_matte_region_dB"], 2),
                                       "on_black_old": round(ps["rgb_on_black_dB"] - ps["alpha_on_black_dB"], 2),
                                       "core": round(ps["rgb_core_dB"] - ps["alpha_core_dB"], 2), "support": round(ps["rgb_support_dB"] - ps["alpha_support_dB"], 2),
                                       "edge_biased": round(ps["rgb_edge_dB"] - ps["alpha_edge_dB"], 2)}
json.dump(out, open(job / "report.json", "w"), indent=1)
print(json.dumps(out), flush=True)
