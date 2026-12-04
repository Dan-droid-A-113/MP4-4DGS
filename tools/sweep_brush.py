"""Brush training sweep on an existing alpha dataset (run with gs-env python). Used for E-007: does a heavier alpha loss (--match-alpha-weight) change quality?
Usage: python tools/sweep_brush.py <data_dir (brush_data/alpha)> <out_dir> [variant ...]
Metrics on the held-out views (every 8th image): old matte-region PSNR (for comparability), and the fair core / edge / support PSNR + SSIM on black
(see pipe_stage_report.py for what each means; edge is biased toward rgb-style renders, core is the trustworthy one)."""
import json, subprocess, sys, time
from pathlib import Path
import cv2, numpy as np

ROOT = Path(__file__).resolve().parents[1]; BRUSH = ROOT / "third_party" / "brush" / "unz" / "brush_app.exe"
data, out = Path(sys.argv[1]), Path(sys.argv[2]); want = [a for a in sys.argv[3:] if a != "child"]
STEPS, CAP = 15000, 400000
# tag: (max splats, extra Brush flags). w* = weight of the alpha L1 loss (Brush default 0.1); cap* = splat budget curve (E-006's alpha arm ended at 112,236 splats)
VARIANTS = {"w0.1_default": (CAP, []), "w0.5": (CAP, ["--match-alpha-weight", "0.5"]), "w1.0": (CAP, ["--match-alpha-weight", "1.0"]),
            "w2.0": (CAP, ["--match-alpha-weight", "2.0"]), "cap50k": (50000, []), "cap25k": (25000, []),
            "thr2e-4": (CAP, ["--growth-grad-threshold", "0.0002"]), "thr5e-4": (CAP, ["--growth-grad-threshold", "0.0005"]), "thr1e-3": (CAP, ["--growth-grad-threshold", "0.001"])}
def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)
def psnr(m): return 10 * np.log10(255.0 ** 2 / max(m, 1e-9))
def ssim(a, b):
    a = a.astype(np.float64); b = b.astype(np.float64); C1, C2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)[5:-5, 5:-5]; r = []
    for c in range(3):
        x, y = a[..., c], b[..., c]; mx, my = g(x), g(y); sx, sy, sxy = g(x * x) - mx ** 2, g(y * y) - my ** 2, g(x * y) - mx * my
        r.append((((2 * mx * my + C1) * (2 * sxy + C2)) / ((mx ** 2 + my ** 2 + C1) * (sx + sy + C2))).mean())
    return float(np.mean(r))

def metrics(evdir):
    m = {"fg_old": [], "support": [], "core": [], "edge": [], "ssim": []}
    for fp in sorted(evdir.glob("*.png")):
        al = cv2.imread(str(data / "images" / fp.name), cv2.IMREAD_UNCHANGED); ra = cv2.imread(str(fp)); H, W = ra.shape[:2]
        gt = cv2.resize(al[:, :, :3], (W, H), interpolation=cv2.INTER_AREA).astype(np.float64)
        a = cv2.resize(al[:, :, 3], (W, H), interpolation=cv2.INTER_AREA).astype(np.float64) / 255.0
        se = ((ra.astype(np.float64) - gt) ** 2).mean(axis=2); m["fg_old"].append(psnr((se * a).sum() / max(a.sum(), 1e-9)))
        se2 = ((ra.astype(np.float64) - gt * a[..., None]) ** 2).mean(axis=2); sup = a > 0.02; core = a >= 0.98; edge = sup & ~core
        m["support"].append(psnr(se2[sup].mean())); m["core"].append(psnr(se2[core].mean()) if core.sum() > 50 else np.nan)
        m["edge"].append(psnr(se2[edge].mean()) if edge.sum() > 50 else np.nan); m["ssim"].append(ssim(ra * a[..., None], gt * a[..., None]))
    return {"n_views": len(m["fg_old"]), **{k: round(float(np.nanmean(v)), 3) for k, v in m.items()}}

out.mkdir(parents=True, exist_ok=True); rp = out / "results.json"
res = json.load(open(rp)) if rp.exists() else {}
for tag, (cap, extra) in VARIANTS.items():
    if want and tag not in want: continue
    od = out / tag
    if od.exists() and (od / "metrics.json").exists() and not want:
        log("skip (done):", tag); res[tag] = json.load(open(od / "metrics.json")); continue
    od.mkdir(parents=True, exist_ok=True); t = time.time(); log("=== train", tag, "cap", cap, extra)
    cmd = [str(BRUSH), str(data), "--total-steps", str(STEPS), "--max-splats", str(cap), "--max-resolution", "720",
           "--eval-split-every", "8", "--eval-every", str(STEPS), "--eval-save-to-disk", "--export-every", str(STEPS), "--export-path", str(od),
           "--export-name", f"{tag}_{{iter}}.ply", "--seed", "42"] + extra
    rc = subprocess.call(cmd)
    plys = sorted(od.glob("*.ply")); ev = od / f"eval_{STEPS}"
    if rc != 0 or not plys or not ev.exists():
        res[tag] = {"error": f"brush exit {rc}, ply {bool(plys)}, eval {ev.exists()}"}; log(res[tag]); continue
    r = metrics(ev); r.update({"train_s": round(time.time() - t), "splats": None, "mb": round(plys[-1].stat().st_size / 1e6, 1), "extra": extra, "cap": cap})
    head = open(plys[-1], "rb").read(4000).decode("latin-1"); import re; mm = re.search(r"element vertex (\d+)", head); r["splats"] = int(mm.group(1)) if mm else None
    json.dump(r, open(od / "metrics.json", "w"), indent=1); res[tag] = r; log(tag, r)
    json.dump(res, open(rp, "w"), indent=1)
lines = ["| variant | splats | MB | train s | old matte-region dB | core dB | edge dB | support dB | SSIM on black |", "|---|---|---|---|---|---|---|---|---|"]
for k, v in res.items():
    if "error" in v: lines.append(f"| {k} | ERROR {v['error']} |||||||"); continue
    lines.append(f"| {k} | {v['splats']} | {v['mb']} | {v['train_s']} | {v['fg_old']} | {v['core']} | {v['edge']} | {v['support']} | {v['ssim']} |")
(out / "results.md").write_text("\n".join(lines) + "\n"); json.dump(res, open(rp, "w"), indent=1)
log("done:", out / "results.md")
