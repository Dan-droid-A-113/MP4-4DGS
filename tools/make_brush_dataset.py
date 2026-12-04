"""Build COLMAP-style datasets for Brush from the E-002 clip A model (run in gs-env).

Arms written under experiments/E-003/brush_data/:
  rgb/    undistorted RGB JPG images + sparse/0 (PINHOLE) text model
  alpha/  same frames as RGBA PNG (alpha = CorridorKey per-frame-hint matte E001_A_720_hintseq)
Undistortion is done here with cv2 using the SIMPLE_RADIAL parameters from the model (new K = old K).
"""
import os, re, sys, shutil
from pathlib import Path

os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
import cv2
import numpy as np
import pycolmap

ROOT = Path(__file__).resolve().parents[1]
RUN = sys.argv[1] if len(sys.argv) > 1 else "clipA_s3_exh"
MODEL_ID = sys.argv[2] if len(sys.argv) > 2 else "0"
OUT_NAME = sys.argv[3] if len(sys.argv) > 3 else "brush_data"
MODEL = ROOT / "experiments" / "E-002" / RUN / "sparse" / MODEL_ID
IMGS = ROOT / "experiments" / "E-002" / RUN / "images"
ALPHA = ROOT / "out" / "E001" / "E001_A_720_hintseq" / "clipA_720p_alpha_png16"
OUT = ROOT / "experiments" / "E-003" / OUT_NAME


def log(*a):
    print(*a, flush=True)


def main():
    rec = pycolmap.Reconstruction(str(MODEL))
    log("model images", rec.num_reg_images(), "points", rec.num_points3D())
    cam = next(iter(rec.cameras.values()))
    f, cx, cy, k = cam.params[:4]
    w, h = cam.width, cam.height
    K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]], dtype=np.float64)
    dist = np.array([k, 0, 0, 0], dtype=np.float64)
    map1, map2 = cv2.initUndistortRectifyMap(K, dist, None, K, (w, h), cv2.CV_32FC1)
    log(f"camera f={f:.1f} cx={cx} cy={cy} k={k:.4f} size {w}x{h}")

    if OUT.exists():
        shutil.rmtree(OUT, ignore_errors=True)
    for arm in ("rgb", "alpha"):
        (OUT / arm / "images").mkdir(parents=True)
        (OUT / arm / "sparse" / "0").mkdir(parents=True)
        rec.write_text(str(OUT / arm / "sparse" / "0"))
        cams = OUT / arm / "sparse" / "0" / "cameras.txt"
        lines = [l for l in cams.read_text().splitlines() if l.startswith("#")]
        lines.append(f"{cam.camera_id} PINHOLE {w} {h} {f} {f} {cx} {cy}")
        cams.write_text("\n".join(lines) + "\n")

    n_rgb = n_alpha = 0
    mean_alpha = []
    for im in rec.images.values():
        name = im.name
        m = re.match(r"\d+_f(\d+)\.jpg", name)
        frame = int(m.group(1))
        src = cv2.imread(str(IMGS / name), cv2.IMREAD_COLOR)
        und = cv2.remap(src, map1, map2, cv2.INTER_LINEAR)
        cv2.imwrite(str(OUT / "rgb" / "images" / name), und, [cv2.IMWRITE_JPEG_QUALITY, 95])
        n_rgb += 1
        a = cv2.imread(str(ALPHA / f"alpha_{frame:06d}.png"), cv2.IMREAD_UNCHANGED)
        if a is None:
            raise SystemExit(f"cannot read alpha PNG for frame {frame}")
        if a.ndim == 3:
            a = a[..., 0]
        a = a.astype(np.float32) / 65535.0
        a = cv2.resize(a.astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR) if a.shape[:2] != (h, w) else a.astype(np.float32)
        a = cv2.remap(a, map1, map2, cv2.INTER_LINEAR)
        a8 = np.clip(a * 255.0 + 0.5, 0, 255).astype(np.uint8)
        mean_alpha.append(float(a.mean()))
        rgba = np.dstack([und, a8])
        cv2.imwrite(str(OUT / "alpha" / "images" / name.replace(".jpg", ".png")), rgba)
        n_alpha += 1
    # alpha arm: image names in images.txt must match the PNG file names
    ip = OUT / "alpha" / "sparse" / "0" / "images.txt"
    ip.write_text(ip.read_text().replace(".jpg", ".png"))
    log(f"wrote {n_rgb} rgb and {n_alpha} rgba images; mean alpha over them {np.mean(mean_alpha):.3f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
