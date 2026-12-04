"""Compare our COLMAP camera trajectory with the ARKit poses shipped with Objectron (similarity-aligned camera-centre error, as a fraction of the trajectory spread).
ARKit poses come from the phone's visual-inertial tracking: a reference, not exact ground truth. Run with gs-env python.
Usage: python tools/objectron_eval.py   (reads data/objectron/manifest.json clip dirs and jobs/ob_<clip>/)   -> data/objectron/eval.json, eval.md"""
import json, re
from pathlib import Path
import numpy as np, pycolmap

ROOT = Path(__file__).resolve().parents[1]; OB = ROOT / "data" / "objectron"

def umeyama(A, B):  # align B -> A (similarity)
    ma, mb = A.mean(0), B.mean(0); A0, B0 = A - ma, B - mb
    U, S, Vt = np.linalg.svd(B0.T @ A0 / len(A)); d = np.sign(np.linalg.det(U @ Vt)); D = np.diag([1, 1, d]); R = U @ D @ Vt
    s = (S * np.diag(D)).sum() / (B0 ** 2).sum() * len(A)
    return s, R, ma, mb

def centre(im):
    try: return np.asarray(im.projection_center(), float)
    except Exception:
        T = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
        return -(T.rotation.matrix().T @ T.translation)

rows = []
for d in sorted(p for p in OB.iterdir() if p.is_dir()):
    job = ROOT / "jobs" / f"ob_{d.name}"; r = {"clip": d.name}
    try:
        ar = json.load(open(d / "ar_poses.json")); r["ar_frames"] = len(ar)
        pj = job / "poses.json"
        if not pj.exists(): r["note"] = "no poses (pipeline failed or not run)"; rows.append(r); continue
        ps = json.load(open(pj)); r.update({"n_images": ps.get("n_images"), "registered": ps.get("registered"), "reproj_px": ps.get("reproj_err_px"), "matcher": ps.get("matcher_used")})
        fps = float(re.search(r"fps=([0-9.]+)", open(job / "pipeline.log", errors="ignore").read()).group(1))
        rec = pycolmap.Reconstruction(str(job / "colmap" / "best"))
        A, B = [], []
        for im in rec.images.values():
            k = int(re.search(r"_f(\d+)\.jpg", im.name).group(1)); idx = min(int(round(k * 30.0 / fps)), len(ar) - 1)
            A.append(np.array(ar[idx]["T"]).reshape(4, 4)[:3, 3]); B.append(centre(im))
        A, B = np.array(A), np.array(B)
        if len(A) >= 10:
            s, R, ma, mb = umeyama(A, B); fit = s * (B - mb) @ R + ma; err = np.linalg.norm(fit - A, axis=1)
            spread = np.sqrt(((A - ma) ** 2).sum(1).mean())
            r.update({"n_aligned": len(A), "rmse_over_spread": round(float(np.sqrt((err ** 2).mean()) / spread), 4), "median_err_over_spread": round(float(np.median(err) / spread), 4),
                      "spread_m": round(float(spread), 3)})
    except Exception as e: r["error"] = str(e)[:200]
    rows.append(r)
json.dump(rows, open(OB / "eval.json", "w"), indent=1)
L = ["| clip | AR frames | images | registered | reproj px | matcher | rmse/spread | median/spread | trajectory spread (m, ARKit) |", "|---|---|---|---|---|---|---|---|---|"]
for r in rows:
    L.append(f"| {r['clip']} | {r.get('ar_frames')} | {r.get('n_images','-')} | {r.get('registered','-')} | {round(r['reproj_px'],2) if r.get('reproj_px') else '-'} | {r.get('matcher','-')} | {r.get('rmse_over_spread','-')} | {r.get('median_err_over_spread','-')} | {r.get('spread_m','-')} {r.get('note','') or r.get('error','')} |")
open(OB / "eval.md", "w").write("\n".join(L) + "\n"); print("\n".join(L))
