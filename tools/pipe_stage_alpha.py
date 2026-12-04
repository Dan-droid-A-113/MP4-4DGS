"""Pipeline stage: CorridorKey alpha EXR -> 16-bit PNG (run in venv, whose cv2 reads EXR) + automatic matte check.
Matte check per frame: IoU between the matte (alpha>0.5) and the hint mask, matte area, and temporal area jumps vs neighbours.
Frames with IoU < 0.4 or a >60% area jump from BOTH neighbours are listed as 'bad' and are left out of Brush training by the dataset stage."""
import json, os, sys
from pathlib import Path
os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
import cv2, numpy as np
job = Path(sys.argv[1])
src = next((job / "matte" / "out").glob("*_alpha_exr"))
dst = job / "alpha_png16"; dst.mkdir(exist_ok=True)
rep = job / "reports"; rep.mkdir(exist_ok=True)
hints = sorted((job / "matte" / "hints").glob("*.png"))
iou, area = [], []
for k, p in enumerate(sorted(src.glob("alpha_*.exr"))):
    a = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    if a is None: sys.exit(f"cannot read {p}")
    if a.ndim == 3: a = a[..., 0]
    a = a.astype(np.float32)
    cv2.imwrite(str(dst / (p.stem + ".png")), np.clip(a * 65535.0 + 0.5, 0, 65535).astype(np.uint16))
    m = a > 0.5; area.append(float(m.mean()))
    if k < len(hints):
        h = cv2.imread(str(hints[k]), 0) > 127
        if h.shape != m.shape: h = cv2.resize(h.astype(np.uint8), (m.shape[1], m.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
        u = (m | h).sum(); iou.append(float((m & h).sum() / u) if u else 1.0)
n = len(area); area = np.array(area); iou = np.array(iou) if iou else np.ones(n)
bad = set(int(i) for i in np.nonzero(iou < 0.4)[0])
for i in range(1, n - 1):
    ref = max(area[i - 1], area[i + 1], 1e-6)
    if abs(area[i] - area[i - 1]) > 0.6 * max(area[i - 1], 1e-6) and abs(area[i] - area[i + 1]) > 0.6 * max(area[i + 1], 1e-6): bad.add(i)
out = {"frames": n, "iou_vs_hint_mean": round(float(iou.mean()), 3), "iou_vs_hint_min": round(float(iou.min()), 3),
       "mean_alpha_area": round(float(area.mean()), 4), "bad_frames": sorted(bad), "n_bad": len(bad)}
json.dump(out, open(rep / "matte_check.json", "w"), indent=1)
print(f"converted {n} alpha frames; IoU vs hint mean {out['iou_vs_hint_mean']} min {out['iou_vs_hint_min']}; bad frames {len(bad)}", flush=True)
