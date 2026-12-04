"""RGB-only Brush dataset from a pycolmap model (gs-env). Usage: make_brush_dataset_rgb.py <E-004 run> <model id> <out name>"""
import sys, shutil
from pathlib import Path
import cv2, numpy as np, pycolmap
ROOT = Path(__file__).resolve().parents[1]
RUN, MID, NAME = sys.argv[1], sys.argv[2], sys.argv[3]
SP = ROOT / "experiments" / "E-004" / RUN / "sparse"
if MID == "best":
    MID = max((d.name for d in SP.iterdir() if d.name.isdigit()), key=lambda n: pycolmap.Reconstruction(str(SP / n)).num_reg_images())
    print("best model id", MID, flush=True)
MODEL = SP / MID
IMGS = ROOT / "experiments" / "E-004" / RUN / "images"
OUT = ROOT / "experiments" / "E-004" / NAME / "rgb"
rec = pycolmap.Reconstruction(str(MODEL))
print("model images", rec.num_reg_images(), "points", rec.num_points3D(), flush=True)
cam = next(iter(rec.cameras.values()))
f, cx, cy, k = cam.params[:4]; w, h = cam.width, cam.height
K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]], dtype=np.float64)
m1, m2 = cv2.initUndistortRectifyMap(K, np.array([k, 0, 0, 0], dtype=np.float64), None, K, (w, h), cv2.CV_32FC1)
print(f"camera f={f:.1f} cx={cx} cy={cy} k={k:.4f} size {w}x{h}", flush=True)
if OUT.parent.exists(): shutil.rmtree(OUT.parent, ignore_errors=True)
(OUT / "images").mkdir(parents=True); (OUT / "sparse" / "0").mkdir(parents=True)
rec.write_text(str(OUT / "sparse" / "0"))
cp = OUT / "sparse" / "0" / "cameras.txt"
lines = [l for l in cp.read_text().splitlines() if l.startswith("#")]
lines.append(f"{cam.camera_id} PINHOLE {w} {h} {f} {f} {cx} {cy}")
cp.write_text("\n".join(lines) + "\n")
for im in rec.images.values():
    src = cv2.imread(str(IMGS / im.name), cv2.IMREAD_COLOR)
    cv2.imwrite(str(OUT / "images" / im.name), cv2.remap(src, m1, m2, cv2.INTER_LINEAR), [cv2.IMWRITE_JPEG_QUALITY, 95])
print("wrote", rec.num_reg_images(), "undistorted rgb images", flush=True)
