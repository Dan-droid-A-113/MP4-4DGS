"""Motion-uniform keyframe selection for video -> SfM (cv2 + numpy only).

Instead of 'sharpest of every 2 frames' (uniform in time), frames are spread uniformly in camera motion:
  1. measure how far the image content moves between consecutive candidate frames (ORB + ratio test + RANSAC,
     median displacement of the inliers as a fraction of the image width),
  2. accumulate that into an arc length, split it into N equal bins, and keep the sharpest frame of each bin,
  3. drop bins whose best frame is much blurrier than typical (the neighbours cover the gap).
Pauses (no motion) therefore get few frames, fast moves keep more. N is capped so spacing never gets below min_step
(frames closer than that add cost but almost no parallax). Usage: python keyframes.py <frames_dir> <n_target>"""
import json, sys
from pathlib import Path
import cv2
import numpy as np


def _gray(path, width):
    g = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if g is None:
        raise RuntimeError(f"cannot read {path}")
    if g.shape[1] > width:
        g = cv2.resize(g, (width, int(round(g.shape[0] * width / g.shape[1]))), interpolation=cv2.INTER_AREA)
    return g


def analyse(files, width=640, nfeat=1200, jump=0.10):
    """Return (sharpness[n], step[n]) where step[i] = median content shift between files[i-1] and files[i] as a fraction of width.
    A pair that cannot be matched counts as a jump (default 10% of the width) so it is never collapsed."""
    orb = cv2.ORB_create(nfeat)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING)
    sharp, pts, des = [], [], []
    for p in files:
        g = _gray(p, width)
        sharp.append(float(cv2.Laplacian(g, cv2.CV_64F).var()))
        k, d = orb.detectAndCompute(g, None)
        pts.append(np.float32([x.pt for x in k]) if k else np.zeros((0, 2), np.float32))
        des.append(d)
    step = [0.0]
    for i in range(1, len(files)):
        a, b = des[i - 1], des[i]
        if a is None or b is None or len(a) < 20 or len(b) < 20:
            step.append(jump); continue
        good = []
        for m in bf.knnMatch(a, b, k=2):
            if len(m) == 2 and m[0].distance < 0.75 * m[1].distance:
                good.append(m[0])
        if len(good) < 15:
            step.append(jump); continue
        p0 = pts[i - 1][[m.queryIdx for m in good]]
        p1 = pts[i][[m.trainIdx for m in good]]
        keep = np.ones(len(good), bool)
        F, mask = cv2.findFundamentalMat(p0, p1, cv2.FM_RANSAC, 1.5, 0.99)
        if F is not None and mask is not None and int(mask.sum()) >= 12:
            keep = mask.ravel().astype(bool)
        elif F is None:
            step.append(jump); continue
        d = np.linalg.norm(p1[keep] - p0[keep], axis=1)
        step.append(min(float(np.median(d)) / width, jump))
    return np.array(sharp), np.array(step)


def select(files, n_target, min_step=0.01, blur_drop=0.4, width=640):
    """Pick about n_target frames; returns (sorted indices into files, info dict)."""
    n = len(files)
    if n <= n_target:
        return list(range(n)), {"note": "fewer candidates than the target; kept all", "n_candidates": n, "n_selected": n}
    sharp, step = analyse(files, width=width)
    arc = np.cumsum(step)
    total = float(arc[-1])
    n_eff = int(max(30, min(n_target, total / min_step))) if total > 0 else min(n_target, n)
    bins = np.minimum((arc / max(total, 1e-9) * n_eff).astype(int), n_eff - 1)
    chosen = []
    for b in range(n_eff):
        idx = np.where(bins == b)[0]
        if len(idx):
            chosen.append(int(idx[np.argmax(sharp[idx])]))
    med = float(np.median(sharp[chosen])) if chosen else 0.0
    kept = [i for i in chosen if sharp[i] >= blur_drop * med]
    if len(kept) < 0.8 * len(chosen):      # never throw away more than 20%
        kept = chosen
    kept = sorted(set(kept))
    ks = np.diff(arc[kept]) if len(kept) > 1 else np.array([0.0])
    info = {"n_candidates": n, "n_target": n_target, "n_selected": len(kept), "n_bins": n_eff, "dropped_blurry": len(chosen) - len(kept),
            "total_motion_widths": round(total, 3), "unmatched_pairs": int((step >= 0.0999).sum()),
            "motion_gap_median": round(float(np.median(ks)), 4), "motion_gap_max": round(float(ks.max()), 4), "motion_gap_min": round(float(ks.min()), 4),
            "time_gap_max": int(np.diff(kept).max()) if len(kept) > 1 else 0, "median_sharpness": round(med, 1)}
    return kept, info


if __name__ == "__main__":
    d = Path(sys.argv[1]); n = int(sys.argv[2])
    files = sorted(d.glob("*.jpg"))
    kept, info = select(files, n)
    print(json.dumps(info, indent=1))
    print("first 30 kept indices:", kept[:30])
