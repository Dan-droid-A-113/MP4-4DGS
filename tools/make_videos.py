#!/usr/bin/env python3
"""Make one playable review MP4 per E-001 run: input | fg over a new background.

Reads the EXR sequences the probe wrote (scene-linear straight fg + linear alpha), composites in
linear light over a plain gradient, converts to sRGB, and encodes H.264 with ffmpeg.
This is a viewing aid only. It changes nothing in the outputs and is not a quality metric.

Run from the ck-3dgs-work folder with the venv python (needs cv2, numpy, ffmpeg on PATH):
    python tools/make_videos.py [--only C_720,C_1080] [--height 540]
Output: out/E001/<run>/<run>_review.mp4
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import probe_e001 as P  # reuse ROOT, LOGS, OUT_ROOT, load_config, select_runs


def srgb_to_linear(x, np):
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def to_srgb(x, np):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def make_bg(h, w, np):
    """Vertical gradient, defined in sRGB (BGR order), returned as scene-linear."""
    t = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    top = np.array([0.38, 0.22, 0.16], np.float32)   # dark blue-grey
    bot = np.array([0.48, 0.52, 0.62], np.float32)   # warm light grey
    bg = srgb_to_linear(top * (1 - t) + bot * t, np).astype(np.float32)
    return np.broadcast_to(bg, (h, w, 3)).copy()


def composite(f_lin, a, bg, np):
    a = np.clip(a, 0, 1)[..., None]
    return f_lin * a + bg * (1 - a)


def label(img, text, cv2):
    cv2.putText(img, text, (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 3, cv2.LINE_AA)
    cv2.putText(img, text, (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1, cv2.LINE_AA)


def make_video(run_id: str, height: int) -> str:
    os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
    import cv2
    import numpy as np

    rec_path = P.LOGS / f"{run_id}.json"
    if not rec_path.exists():
        return "skip (no run record)"
    rec = json.loads(rec_path.read_text(encoding="utf-8"))
    out_dir = P.OUT_ROOT / run_id
    alpha = sorted(out_dir.glob("*_alpha_exr/alpha_*.exr"))
    fg = sorted(out_dir.glob("*_fg_exr/fg_*.exr"))
    if not alpha or len(alpha) != len(fg):
        return "skip (no complete alpha/fg sequence)"
    cap = cv2.VideoCapture(str(P.ROOT / rec["input"]["path"]))
    fps = float(rec["input"].get("fps") or 30)
    ok, first = cap.read()
    if not ok:
        return "skip (cannot read the input clip)"
    h, w = first.shape[:2]
    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
    sc = height / h
    pw = int(round(w * sc))
    pw -= pw % 2
    W, H = 2 * pw, height - height % 2
    bg = make_bg(h, w, np)
    dst = out_dir / f"{run_id}_review.mp4"
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
           "-s", f"{W}x{H}", "-r", f"{fps:g}", "-i", "-", "-c:v", "libx264", "-preset", "veryfast",
           "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(dst)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = len(alpha)
    written = 0
    for i in range(n):
        ok, rgb = cap.read()
        if not ok:
            print(f"  warning: input clip ended at frame {i} of {n}", flush=True)
            break
        a = cv2.imread(str(alpha[i]), cv2.IMREAD_UNCHANGED).astype(np.float32)
        if a.ndim == 3:
            a = a[..., 0]
        f_lin = cv2.imread(str(fg[i]), cv2.IMREAD_UNCHANGED).astype(np.float32)[..., :3]
        comp = (to_srgb(composite(f_lin, a, bg, np), np) * 255 + 0.5).astype(np.uint8)
        left = cv2.resize(rgb, (pw, H), interpolation=cv2.INTER_AREA)
        right = cv2.resize(comp, (pw, H), interpolation=cv2.INTER_AREA)
        label(left, f"input  frame {i}", cv2)
        label(right, "fg over new background", cv2)
        proc.stdin.write(np.hstack([left, right]).tobytes())
        written += 1
        if written % 50 == 0:
            print(f"  {run_id}: {written}/{n} frames", flush=True)
    cap.release()
    proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        return f"FAILED (ffmpeg exit {rc})"
    return f"ok, {written} frames, {W}x{H} @ {fps:g} fps -> {dst.relative_to(P.ROOT)}"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="comma list of substrings of run ids, e.g. C_720,C_1080")
    ap.add_argument("--height", type=int, default=540, help="panel height in pixels (default 540)")
    args = ap.parse_args()
    bad = 0
    for run in P.select_runs(P.load_config(), args.only):
        print(f"[video] {run['id']} ...", flush=True)
        res = make_video(run["id"], args.height)
        print(f"[video] {run['id']}: {res}", flush=True)
        if res.startswith("FAILED"):
            bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
