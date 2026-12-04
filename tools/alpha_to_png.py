"""Convert the E001_A_720_hintseq alpha EXRs to 16-bit PNG (run in the CorridorKey venv, whose cv2 reads EXR)."""
import os, sys
from pathlib import Path
os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
import cv2, numpy as np
ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "out" / "E001" / "E001_A_720_hintseq" / "clipA_720p_alpha_exr"
DST = ROOT / "out" / "E001" / "E001_A_720_hintseq" / "clipA_720p_alpha_png16"
DST.mkdir(parents=True, exist_ok=True)
n = 0
for p in sorted(SRC.glob("alpha_*.exr")):
    a = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
    if a is None:
        sys.exit(f"cannot read {p}")
    if a.ndim == 3:
        a = a[..., 0]
    a16 = np.clip(a.astype(np.float32) * 65535.0 + 0.5, 0, 65535).astype(np.uint16)
    cv2.imwrite(str(DST / (p.stem + ".png")), a16)
    n += 1
print("converted", n, "alpha EXRs to", DST, flush=True)
