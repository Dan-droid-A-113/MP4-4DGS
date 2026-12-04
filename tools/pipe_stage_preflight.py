"""Pipeline stage: pre-flight check of the extracted frames BEFORE the slow stages (cv2 + numpy only; runs in gs-env or anywhere).
Measures blur, frame-to-frame overlap (ORB + RANSAC), parallax, texture and exposure flicker, and writes reports/preflight.json
with verdict PASS / WARN / FAIL and plain-English reasons. Usage: pipe_stage_preflight.py <job dir>"""
import json, sys, time
from pathlib import Path
import cv2, numpy as np

job = Path(sys.argv[1]); files = sorted((job / "frames_all").glob("*.jpg"))
rep = job / "reports"; rep.mkdir(exist_ok=True)
def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)
W = 640
def load(p):
    g = cv2.imread(str(p), cv2.IMREAD_GRAYSCALE); h = int(g.shape[0] * W / g.shape[1]); return cv2.resize(g, (W, h), interpolation=cv2.INTER_AREA)

grays = [load(p) for p in files]
sharp = np.array([cv2.Laplacian(g, cv2.CV_64F).var() for g in grays]); med = float(np.median(sharp))
blur_frac = float((sharp < 0.3 * med).mean())
bright = np.array([g.mean() for g in grays]); exp_cv = float(bright.std() / max(bright.mean(), 1e-6))
orb = cv2.ORB_create(1500); bf = cv2.BFMatcher(cv2.NORM_HAMMING)
feats = [orb.detectAndCompute(g, None) for g in grays]
kp_med = float(np.median([len(f[0]) for f in feats]))
inl, disp = [], []
for i in range(0, len(files) - 2, 4):          # candidates 2 apart = neighbouring pose frames
    k1, d1 = feats[i]; k2, d2 = feats[i + 2]
    if d1 is None or d2 is None or len(k1) < 8 or len(k2) < 8: inl.append(0); disp.append(0.0); continue
    good = []
    for m in bf.knnMatch(d1, d2, k=2):
        if len(m) == 2 and m[0].distance < 0.75 * m[1].distance: good.append(m[0])
    if len(good) < 8: inl.append(len(good)); disp.append(0.0); continue
    p1 = np.float32([k1[m.queryIdx].pt for m in good]); p2 = np.float32([k2[m.trainIdx].pt for m in good])
    F, mask = cv2.findFundamentalMat(p1, p2, cv2.FM_RANSAC, 1.5, 0.99)
    n = int(mask.sum()) if mask is not None else 0
    inl.append(n); disp.append(float(np.median(np.linalg.norm(p2 - p1, axis=1))) if n else 0.0)
inl = np.array(inl); disp = np.array(disp)
low_match = float((inl < 25).mean()); static = float((disp < 1.0).mean()); jump = float((disp > 0.25 * W).mean())
m = {"frames": len(files), "sharp_median": round(med, 1), "blur_frac": round(blur_frac, 3), "exposure_cv": round(exp_cv, 3),
     "orb_keypoints_median": kp_med, "pairs_checked": int(len(inl)), "median_inliers": float(np.median(inl)),
     "low_overlap_frac": round(low_match, 3), "static_frac": round(static, 3), "too_fast_frac": round(jump, 3),
     "median_shift_px_at_640": round(float(np.median(disp)), 1)}
fails, warns = [], []
if low_match > 0.35: fails.append(f"{low_match*100:.0f}% of neighbouring frames share almost no visible features: the camera moves too fast, jumps, or the object is textureless/reflective. COLMAP will break. Re-shoot slower and smoother.")
elif low_match > 0.12: warns.append(f"{low_match*100:.0f}% of neighbouring frames overlap weakly: some poses may fail to register; a slower orbit would help.")
if static > 0.8: fails.append("the camera barely moves between frames (no parallax): 3D cannot be recovered. Move around the object.")
elif static > 0.4: warns.append(f"{static*100:.0f}% of frame pairs show almost no camera motion: lots of redundant frames, weak baseline.")
if jump > 0.15: warns.append(f"{jump*100:.0f}% of frame pairs move a lot between frames: very fast motion; expect blur and registration gaps.")
if blur_frac > 0.25: warns.append(f"{blur_frac*100:.0f}% of frames are much blurrier than the median: motion blur or focus hunting lowers quality.")
if exp_cv > 0.15: warns.append(f"brightness varies a lot between frames (cv {exp_cv:.2f}): auto-exposure flicker adds floaters; lock exposure if you can.")
if kp_med < 200: warns.append(f"few visible features per frame ({kp_med:.0f}): low-texture scene; COLMAP may struggle.")
if len(files) < 60: warns.append(f"only {len(files)} candidate frames: use a longer clip for a full orbit.")
verdict = "FAIL" if fails else ("WARN" if warns else "PASS")
out = {"verdict": verdict, "fails": fails, "warnings": warns, "metrics": m}
json.dump(out, open(rep / "preflight.json", "w"), indent=1)
log("preflight", verdict, json.dumps(m))
for s in fails: log("FAIL:", s)
for s in warns: log("WARN:", s)
sys.exit(2 if fails else 0)
