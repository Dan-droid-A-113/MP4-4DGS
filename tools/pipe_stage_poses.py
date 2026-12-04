"""Pipeline stage: pick keyframes, then SfM. Run in gs-env.
Keyframes: adaptive (spread evenly in camera motion, see keyframes.py) or uniform (sharpest of every 2).
Backends: COLMAP 4.x CUDA exe in third_party/colmap/bin (GPU features + matching, global or incremental mapper, optional ALIKED + LightGlue)
          or pycolmap on CPU (SIFT, incremental mapper). sfm=auto uses the exe when it is installed.
Matcher ladder: seq10 -> seq30 -> exhaustive; mapper auto: global first, incremental if fewer than 90% of frames register."""
import json, os, shutil, subprocess, sys, time
from pathlib import Path
import cv2
sys.path.insert(0, str(Path(__file__).resolve().parent))
import keyframes

job = Path(sys.argv[1]); cfg = json.load(open(job / "config.json"))
ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / "third_party" / "colmap" / "bin" / "colmap.exe"
SRC, IMG, COL = job / "frames_all", job / "images", job / "colmap"
DB, SPARSE = COL / "database.db", COL / "sparse"
def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)

for d in (IMG, COL):
    if d.exists(): shutil.rmtree(d, ignore_errors=True)
IMG.mkdir(parents=True); SPARSE.mkdir(parents=True); (job / "reports").mkdir(exist_ok=True)
files = sorted(SRC.glob("*.jpg"))
t0 = time.time()
if cfg.get("select", "adaptive") == "adaptive":
    idx, kinfo = keyframes.select(files, cfg["frames"])
    json.dump(kinfo, open(job / "reports" / "keyframes.json", "w"), indent=1)
    log(f"adaptive keyframes: {len(idx)} of {len(files)} candidates; motion gap median {kinfo.get('motion_gap_median')} max {kinfo.get('motion_gap_max')} (fraction of width); "
        f"{kinfo.get('dropped_blurry', 0)} blurry bins dropped ({time.time()-t0:.0f}s)")
else:
    idx = []
    for i in range(0, len(files), 2):
        win = files[i:i + 2]
        sh = [cv2.Laplacian(cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() for p in win]
        idx.append(i + sh.index(max(sh)))
    log("uniform keyframes: sharpest of every 2 ->", len(idx))
for k, i in enumerate(idx):
    shutil.copy(files[i], IMG / f"{k:04d}_f{int(files[i].stem):06d}.jpg")
N = len(idx)
F = cfg.get("features")
use_exe = cfg.get("sfm", "auto") == "exe" or (cfg.get("sfm", "auto") == "auto" and EXE.exists())
if use_exe and not EXE.exists():
    log("COLMAP exe not installed (third_party/colmap/bin/colmap.exe); run tools/setup_colmap_exe.bat or use --sfm pycolmap"); sys.exit(2)
gpu = "1" if cfg.get("gpu", True) else "0"
ftype = cfg.get("feature_type", "sift")
mapper_cfg = cfg.get("mapper", "auto")
ladder = {"auto": ["seq10", "seq30", "exh"], "seq": ["seq10"], "exh": ["exh"]}[cfg["matcher"]]
exh_max = int(os.environ.get("MAJJA_EXH_MAX") or (400 if (use_exe and gpu == "1") else 200))   # cloud CPUs can afford exhaustive on ~400 frames
if cfg["matcher"] == "auto" and N > exh_max: ladder = ["seq10", "seq30"]
elif cfg["matcher"] == "auto" and os.environ.get("MAJJA_EXH_FIRST") == "1": ladder = ["exh"]   # GPU matching makes exhaustive cheap; skips two sequential tries that rarely suffice on fast orbits
overlap = int(cfg.get("overlap", 10))
attempts, best, best_desc = [], None, None
T = {"extract": 0.0, "match": 0.0, "map": 0.0}

def cm(*args):
    """Run the COLMAP exe, stream its output (the pipeline filters glog noise), raise on failure."""
    cmd = [str(EXE)] + [str(a) for a in args]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", cwd=str(COL))
    last = ""
    for line in p.stdout:
        line = line.rstrip()
        if line: print("   " + line[:200], flush=True); last = line
    if p.wait() != 0: raise RuntimeError(f"colmap {args[0]} failed (exit {p.returncode}): {last[:200]}")

def read_best(out):
    import pycolmap
    dirs = [out] if (out / "cameras.bin").exists() or (out / "cameras.txt").exists() else sorted(d for d in out.iterdir() if d.is_dir())
    recs = []
    for d in dirs:
        try: recs.append(pycolmap.Reconstruction(str(d)))
        except Exception: pass
    return max(recs, key=lambda r: r.num_reg_images()) if recs else None

def consider(rec, desc):
    global best, best_desc
    reg = rec.num_reg_images() if rec else 0
    if rec and (best is None or reg > best.num_reg_images()):
        best, best_desc = rec, desc
        shutil.rmtree(COL / "best", ignore_errors=True); (COL / "best").mkdir(); rec.write_text(str(COL / "best"))
    return reg

if use_exe:
    ext_type = "SIFT" if ftype == "sift" else "ALIKED_N32"
    match_type = "SIFT_BRUTEFORCE" if ftype == "sift" else "ALIKED_LIGHTGLUE"
    log(f"backend: COLMAP exe, features {ext_type} on {'GPU' if gpu == '1' else 'CPU'}, matching {match_type}, mapper {mapper_cfg}")
    t = time.time()
    a = ["feature_extractor", "--database_path", DB, "--image_path", IMG, "--ImageReader.single_camera", 1, "--ImageReader.camera_model", "SIMPLE_RADIAL",
         "--FeatureExtraction.type", ext_type, "--FeatureExtraction.use_gpu", gpu]
    if F: a += ["--SiftExtraction.max_num_features" if ftype == "sift" else "--AlikedExtraction.max_num_features", int(F)]
    cm(*a); T["extract"] = time.time() - t; log(f"features {T['extract']:.0f}s")
    for kind in ladder:
        t = time.time(); log("matching:", kind)
        if kind == "exh":
            cm("exhaustive_matcher", "--database_path", DB, "--FeatureMatching.type", match_type, "--FeatureMatching.use_gpu", gpu)
        else:
            cm("sequential_matcher", "--database_path", DB, "--SequentialMatching.overlap", overlap if kind == "seq10" else 30,
               "--SequentialMatching.quadratic_overlap", 0, "--FeatureMatching.type", match_type, "--FeatureMatching.use_gpu", gpu)
        tm = time.time() - t; T["match"] += tm
        order = {"auto": ["global", "incremental"], "global": ["global"], "incremental": ["incremental"]}[mapper_cfg]
        reg = 0
        for mp in order:
            t = time.time(); out = SPARSE / f"{kind}_{mp}"; shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
            try:
                if mp == "global":
                    dbg = COL / "database_global.db"; shutil.copy(DB, dbg)
                    cm("view_graph_calibrator", "--database_path", dbg)      # estimates focal lengths from the view graph; recommended before the global mapper
                    cm("global_mapper", "--database_path", dbg, "--image_path", IMG, "--output_path", out)
                else:
                    cm("mapper", "--database_path", DB, "--image_path", IMG, "--output_path", out)
                rec = read_best(out)
            except Exception as e:  # noqa
                log(f"{mp} mapper failed: {e}"); rec = None
            tp = time.time() - t; T["map"] += tp
            reg = consider(rec, f"{kind}+{mp}")
            attempts.append({"matcher": kind, "mapper": mp, "registered": reg, "match_s": round(tm), "map_s": round(tp)})
            log(f"{kind} + {mp}: registered {reg}/{N} (match {tm:.0f}s, map {tp:.0f}s)")
            if reg >= 0.9 * N: break
        if reg >= 0.9 * N: break
else:
    import pycolmap
    pmappers = ["global", "incremental"] if mapper_cfg == "auto" else [mapper_cfg]
    pmappers = [m for m in pmappers if m != "global" or hasattr(pycolmap, "global_mapping")]
    log("backend: pycolmap on " + ("GPU" if getattr(pycolmap, "has_cuda", False) else "CPU") + " (SIFT; mappers " + "+".join(pmappers) + ")")
    t = time.time()
    ro = pycolmap.ImageReaderOptions(); ro.camera_model = "SIMPLE_RADIAL"
    eo = pycolmap.FeatureExtractionOptions()
    if F:
        for tgt in (getattr(eo, "sift", None), eo):
            if tgt is not None and hasattr(tgt, "max_num_features"): tgt.max_num_features = int(F); break
        log("max SIFT features per image:", F)
    pycolmap.extract_features(str(DB), str(IMG), camera_mode=pycolmap.CameraMode.SINGLE, reader_options=ro, extraction_options=eo)
    T["extract"] = time.time() - t; log(f"features {T['extract']:.0f}s")
    for kind in ladder:
        t = time.time(); log("matching:", kind)
        if kind in ("seq10", "seq30"):
            po = pycolmap.SequentialPairingOptions(); po.overlap = overlap if kind == "seq10" else 30; po.quadratic_overlap = False
            pycolmap.match_sequential(str(DB), pairing_options=po)
        else:
            pycolmap.match_exhaustive(str(DB))
        tm = time.time() - t; T["match"] += tm
        for mp in pmappers:   # same order as the exe path: global (GLOMAP) first, incremental if it falls short
            t = time.time()
            for d in SPARSE.iterdir(): shutil.rmtree(d, ignore_errors=True)
            try:
                if mp == "global":
                    dbg = COL / "database_global.db"; shutil.copy(DB, dbg)
                    pycolmap.calibrate_view_graph(str(dbg))
                    recs = pycolmap.global_mapping(str(dbg), str(IMG), str(SPARSE))
                else:
                    recs = pycolmap.incremental_mapping(str(DB), str(IMG), str(SPARSE))
                rec = recs[max(recs, key=lambda i: recs[i].num_reg_images())] if recs else None
            except Exception as e:  # noqa
                log(f"{mp} mapper failed: {e}"); rec = None
            tp = time.time() - t; T["map"] += tp
            reg = consider(rec, f"{kind}+{mp}")
            attempts.append({"matcher": kind, "mapper": mp, "registered": reg, "match_s": round(tm), "map_s": round(tp)})
            log(f"{kind} + {mp}: registered {reg}/{N} (match {tm:.0f}s, map {tp:.0f}s)")
            if reg >= 0.9 * N: break
        if reg >= 0.9 * N: break
if best is None:
    log("NO MODEL: COLMAP could not reconstruct poses. Typical causes: too little overlap/parallax, motion blur, textureless or reflective object.")
    sys.exit(2)
reg = best.num_reg_images()
if reg < max(30, 0.5 * N):
    log(f"ONLY {reg}/{N} frames registered. Re-shoot with a slower, smoother orbit and more overlap, or try --matcher exh on a shorter clip.")
    sys.exit(2)
json.dump({"n_images": N, "registered": reg, "points3d": best.num_points3D(), "reproj_err_px": float(best.compute_mean_reprojection_error()),
           "mean_track_len": float(best.compute_mean_track_length()), "matcher_used": best_desc, "features": F, "overlap": overlap,
           "backend": "colmap_exe" if use_exe else ("pycolmap_gpu" if getattr(__import__("pycolmap"), "has_cuda", False) else "pycolmap_cpu"), "gpu": bool(use_exe and gpu == "1"), "feature_type": ftype if use_exe else "sift",
           "select": cfg.get("select", "adaptive"), "phase_seconds": {k: round(v) for k, v in T.items()}, "attempts": attempts},
          open(job / "poses.json", "w"), indent=1)
log("done")
