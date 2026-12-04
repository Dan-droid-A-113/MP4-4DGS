"""Same as objectron_eval.py but reads the COLMAP text model (colmap/best/images.txt) with numpy only. Usage: python tools/objectron_eval_txt.py"""
import json, re
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[1]; OB = ROOT / "data" / "objectron"

def q2R(q):
    w, x, y, z = q
    return np.array([[1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)], [2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)], [2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)]])

def sim3(A, B):
    ma, mb = A.mean(0), B.mean(0); A0, B0 = A - ma, B - mb
    U, S, Vt = np.linalg.svd(B0.T @ A0 / len(A)); d = np.sign(np.linalg.det(U @ Vt)); D = np.diag([1, 1, d]); R = U @ D @ Vt
    return (S * np.diag(D)).sum() / (B0 ** 2).sum() * len(A), R, ma, mb

rows = []
for d in sorted(p for p in OB.iterdir() if p.is_dir()):
    job = ROOT / "jobs" / f"ob_{d.name}"; r = {"clip": d.name}; ar = json.load(open(d / "ar_poses.json")); r["ar_frames"] = len(ar)
    try:
        ps = json.load(open(job / "poses.json"))
        r.update({"n_images": ps.get("n_images"), "registered": ps.get("registered"), "reproj_px": ps.get("reproj_err_px")})
        fps = float(re.search(r"fps=([0-9.]+)", open(job / "pipeline.log", errors="ignore").read()).group(1))
        A, B = [], []
        lines = [l for l in open(job / "colmap" / "best" / "images.txt") if not l.startswith("#")]
        for i in range(0, len(lines) - 1, 2):
            p = lines[i].split(); q = np.array(p[1:5], float); t = np.array(p[5:8], float)
            k = int(re.search(r"_f(\d+)\.jpg", p[9]).group(1)); idx = min(int(round(k * 30.0 / fps)), len(ar) - 1)
            B.append(-q2R(q).T @ t); A.append(np.array(ar[idx]["T"]).reshape(4, 4)[:3, 3])
        A, B = np.array(A), np.array(B); s, R, ma, mb = sim3(A, B)
        err = np.linalg.norm(s * (B - mb) @ R + ma - A, axis=1); spread = np.sqrt(((A - ma) ** 2).sum(1).mean())
        r.update({"n_aligned": len(A), "rmse_over_spread": round(float(np.sqrt((err**2).mean()) / spread), 4), "median_err_over_spread": round(float(np.median(err) / spread), 4), "spread_m": round(float(spread), 3)})
    except Exception as e: r["error"] = repr(e)[:150]
    rows.append(r)
json.dump(rows, open(OB / "eval.json", "w"), indent=1)
L = ["| clip | AR frames | images | registered | reproj px | rmse/spread | median/spread | ARKit spread (m) |", "|---|---|---|---|---|---|---|---|"]
for r in rows: L.append(f"| {r['clip']} | {r['ar_frames']} | {r.get('n_images','-')} | {r.get('registered','-')} | {round(r['reproj_px'],2) if r.get('reproj_px') else '-'} | {r.get('rmse_over_spread','-')} | {r.get('median_err_over_spread','-')} | {r.get('spread_m', r.get('error',''))} |")
open(OB / "eval.md", "w").write("\n".join(L) + "\n"); print("\n".join(L))
