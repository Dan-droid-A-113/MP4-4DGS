"""Benchmark the pose-stage options on the 120-frame Horse set (run with gs-env python): CPU baseline vs GPU exe, incremental vs global mapper,
uniform vs adaptive keyframes, SIFT vs ALIKED. Each config is a separate job (jobs/pb_<tag>), only extract/preflight/poses run.
Accuracy: camera trajectory of each model vs the CPU baseline on the frames both selected (similarity-aligned RMSE / spread).
Usage: python tools/bench_poses2.py [tag ...]      results: jobs/_bench/poses2.json and poses2.md"""
import json, re, shutil, subprocess, sys, time
from pathlib import Path
import numpy as np, pycolmap

ROOT = Path(__file__).resolve().parents[1]; PIPE = ROOT / "tools" / "pipeline.py"; OUT = ROOT / "jobs" / "_bench"
VIDEO = r"C:\Users\maild\Downloads\Horse.mp4"
CONFIGS = [("cpu_uniform", ["--sfm", "pycolmap", "--select", "uniform", "--mapper", "incremental"]),
           ("gpu_inc_uniform", ["--sfm", "exe", "--select", "uniform", "--mapper", "incremental"]),
           ("gpu_inc_adaptive", ["--sfm", "exe", "--select", "adaptive", "--mapper", "incremental"]),
           ("gpu_glob_adaptive", ["--sfm", "exe", "--select", "adaptive", "--mapper", "global"]),
           ("gpu_aliked_glob_adaptive", ["--sfm", "exe", "--select", "adaptive", "--mapper", "global", "--feature-type", "aliked"])]
def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)

def centers(rec):
    out = {}
    for im in rec.images.values():
        try: c = im.projection_center()
        except Exception:
            T = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
            c = -(T.rotation.matrix().T @ T.translation)
        out[int(re.search(r"_f(\d+)\.jpg", im.name).group(1))] = np.asarray(c, dtype=float)
    return out

def compare(base, other):
    names = sorted(set(base) & set(other))
    if len(names) < 10: return None
    A = np.array([base[n] for n in names]); B = np.array([other[n] for n in names])
    ma, mb = A.mean(0), B.mean(0); A0, B0 = A - ma, B - mb
    U, S, Vt = np.linalg.svd(B0.T @ A0 / len(names)); d = np.sign(np.linalg.det(U @ Vt)); D = np.diag([1, 1, d])
    R = U @ D @ Vt; s = (S * np.diag(D)).sum() / (B0 ** 2).sum() * len(names)
    err = np.linalg.norm(s * (B0 @ R) - A0, axis=1)
    return {"n_common": len(names), "rmse_over_spread": round(float(np.sqrt((err ** 2).mean()) / np.sqrt((A0 ** 2).sum(1).mean())), 4)}

OUT.mkdir(parents=True, exist_ok=True)
want = [a for a in sys.argv[1:] if a != "child"]
res_path = OUT / "poses2.json"
results = json.load(open(res_path)) if res_path.exists() else {}
first_job = None
for tag, flags in CONFIGS:
    if want and tag not in want: continue
    job = ROOT / "jobs" / f"pb_{tag}"
    if first_job is None and (ROOT / "jobs" / "pb_cpu_uniform" / "frames_all").exists():
        first_job = ROOT / "jobs" / "pb_cpu_uniform"
    if first_job is not None and job != first_job and not (job / "frames_all").exists():
        job.mkdir(parents=True, exist_ok=True)           # reuse the same extracted frames so every config sees identical candidates
        shutil.copytree(first_job / "frames_all", job / "frames_all")
        sj = json.load(open(first_job / "state.json")); sj["stages"] = {k: v for k, v in sj["stages"].items() if k in ("extract", "preflight")}
        json.dump(sj, open(job / "state.json", "w"))
        if (first_job / "reports" / "preflight.json").exists():
            (job / "reports").mkdir(exist_ok=True); shutil.copy(first_job / "reports" / "preflight.json", job / "reports" / "preflight.json")
    if first_job is None: first_job = job
    log("=== config", tag, flags)
    t = time.time()
    rc = subprocess.call([sys.executable, str(PIPE), VIDEO, "--name", f"pb_{tag}", "--frames", "120", "--stop-after", "poses", "--no-open", "--force"] + flags)
    wall = time.time() - t
    ps = json.load(open(job / "poses.json")) if (job / "poses.json").exists() else None
    r = {"exit": rc, "wall_s": round(wall), "flags": flags}
    if ps:
        r.update({k: ps.get(k) for k in ("n_images", "registered", "points3d", "reproj_err_px", "mean_track_len", "matcher_used", "backend", "gpu", "phase_seconds", "attempts")})
        kj = job / "reports" / "keyframes.json"
        if kj.exists(): r["keyframes"] = {k: v for k, v in json.load(open(kj)).items() if k.startswith("motion_gap") or k in ("n_selected", "dropped_blurry")}
        r["centers"] = None
        try: r["_c"] = centers(pycolmap.Reconstruction(str(job / "colmap" / "best")))
        except Exception as e: r["_c"] = None; r["err"] = str(e)[:200]
    results[tag] = r
    # compare to the CPU baseline when both exist
    base = results.get("cpu_uniform", {}).get("_c")
    for k, v in results.items():
        if base and v.get("_c") and k != "cpu_uniform": v["vs_cpu_baseline"] = compare(base, v["_c"])
    json.dump({k: {a: b for a, b in v.items() if a not in ("_c", "centers")} for k, v in results.items()}, open(res_path, "w"), indent=1, default=str)
    log(tag, "->", {a: r.get(a) for a in ("registered", "n_images", "phase_seconds", "wall_s")})
lines = ["| config | frames | registered | reproj px | points | extract s | match s | map s | wall s | traj vs CPU baseline |", "|---|---|---|---|---|---|---|---|---|---|"]
for k, v in json.load(open(res_path)).items():
    ph = v.get("phase_seconds") or {}; cmp_ = v.get("vs_cpu_baseline") or {}
    lines.append(f"| {k} | {v.get('n_images')} | {v.get('registered')} | {round(v['reproj_err_px'], 2) if v.get('reproj_err_px') is not None else '-'} | {v.get('points3d')} | "
                 f"{ph.get('extract')} | {ph.get('match')} | {ph.get('map')} | {v.get('wall_s')} | {cmp_.get('rmse_over_spread', '-')} (n={cmp_.get('n_common', '-')}) |")
(OUT / "poses2.md").write_text("\n".join(lines) + "\n")
log("done; see", OUT / "poses2.md")
