"""Alpha arm for the horse (E-005), run in gs-env. Uses the E-004 poses (horse_s2_exh/sparse/<id>) and the CorridorKey alpha
for video frame k = pose image k (names NNNN_fXXXXXX.jpg, NNNN = k). Writes experiments/E-005/brush_data/alpha/{images,sparse/0}.
Same undistortion as make_brush_dataset_rgb.py (SIMPLE_RADIAL -> PINHOLE, new K = old K); alpha is remapped identically."""
import os, re, sys, shutil
from pathlib import Path
os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
import cv2, numpy as np, pycolmap
ROOT = Path(__file__).resolve().parents[1]
MODEL_ID = sys.argv[1] if len(sys.argv) > 1 else "0"
RUN = ROOT / "experiments" / "E-004" / "horse_s2_exh"
ALPHA = ROOT / "out" / "E001" / "E001_H_720_hintseq" / "horse402_720p_alpha_png16"
OUT = ROOT / "experiments" / "E-005" / "brush_data" / "alpha"
rec = pycolmap.Reconstruction(str(RUN / "sparse" / MODEL_ID))
print("model images", rec.num_reg_images(), "points", rec.num_points3D(), flush=True)
cam = next(iter(rec.cameras.values()))
f, cx, cy, k = cam.params[:4]; w, h = cam.width, cam.height
K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]], dtype=np.float64)
m1, m2 = cv2.initUndistortRectifyMap(K, np.array([k, 0, 0, 0], dtype=np.float64), None, K, (w, h), cv2.CV_32FC1)
if OUT.exists(): shutil.rmtree(OUT, ignore_errors=True)
(OUT / "images").mkdir(parents=True); (OUT / "sparse" / "0").mkdir(parents=True)
rec.write_text(str(OUT / "sparse" / "0"))
cams = OUT / "sparse" / "0" / "cameras.txt"
lines = [l for l in cams.read_text().splitlines() if l.startswith("#")]
lines.append(f"{cam.camera_id} PINHOLE {w} {h} {f} {f} {cx} {cy}")
cams.write_text("\n".join(lines) + "\n")
ma = []
for im in rec.images.values():
    name = im.name
    kk = int(re.match(r"(\d+)_f\d+\.jpg", name).group(1))
    src = cv2.imread(str(RUN / "images" / name), cv2.IMREAD_COLOR)
    und = cv2.remap(src, m1, m2, cv2.INTER_LINEAR)
    a = cv2.imread(str(ALPHA / f"alpha_{kk:06d}.png"), cv2.IMREAD_UNCHANGED)
    if a is None: raise SystemExit(f"no alpha for pose image {kk}")
    if a.ndim == 3: a = a[..., 0]
    a = a.astype(np.float32) / 65535.0
    if a.shape[:2] != (h, w): a = cv2.resize(a, (w, h), interpolation=cv2.INTER_LINEAR)
    a = cv2.remap(a, m1, m2, cv2.INTER_LINEAR)
    ma.append(float(a.mean()))
    a8 = np.clip(a * 255.0 + 0.5, 0, 255).astype(np.uint8)
    cv2.imwrite(str(OUT / "images" / name.replace(".jpg", ".png")), np.dstack([und, a8]))
ip = OUT / "sparse" / "0" / "images.txt"
ip.write_text(ip.read_text().replace(".jpg", ".png"))
print(f"wrote {len(ma)} rgba images; mean alpha {np.mean(ma):.3f} (min {min(ma):.3f} max {max(ma):.3f})", flush=True)
