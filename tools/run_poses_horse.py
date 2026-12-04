"""E-004: poses for horse.mp4 with pycolmap (gs-env). Input: pre-extracted 1280x720 frames (4 fps) in data/derived/horse/f4.
Picks the sharpest of every STEP consecutive frames, exhaustive matching, incremental mapping."""
import json, shutil, sys, time
from pathlib import Path
import cv2, pycolmap

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data" / "derived" / "horse" / "f4"
STEP = int(sys.argv[1]) if len(sys.argv) > 1 else 2
MATCHER = sys.argv[2] if len(sys.argv) > 2 else "exh"
REUSE = len(sys.argv) > 3 and sys.argv[3] == "reuse"
OUT = ROOT / "experiments" / "E-004" / f"horse_s{STEP}_exh"
IMG, DB, SPARSE = OUT / "images", OUT / "database.db", OUT / "sparse"

def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)

def main():
    t0 = time.time()
    if REUSE:
        picked = sorted(IMG.glob("*.jpg"))
        log("reusing database and", len(picked), "images")
        for d in SPARSE.iterdir():
            shutil.rmtree(d, ignore_errors=True)
    else:
        if OUT.exists(): shutil.rmtree(OUT, ignore_errors=True)
        IMG.mkdir(parents=True); SPARSE.mkdir(parents=True)
        files = sorted(SRC.glob("*.jpg"))
        log("source frames", len(files))
        picked = []
        for i in range(0, len(files), STEP):
            win = files[i:i + STEP]
            best = max(win, key=lambda p: cv2.Laplacian(cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())
            picked.append(best)
        for k, p in enumerate(picked):
            shutil.copy(p, IMG / f"{k:04d}_f{int(p.stem):06d}.jpg")
        log("picked", len(picked))
        ro = pycolmap.ImageReaderOptions(); ro.camera_model = "SIMPLE_RADIAL"
        pycolmap.extract_features(str(DB), str(IMG), camera_mode=pycolmap.CameraMode.SINGLE, reader_options=ro)
        log(f"features {time.time()-t0:.0f}s")
    t1 = time.time()
    if MATCHER == "seq":
        try:
            po = pycolmap.SequentialPairingOptions(); po.overlap = 10; po.quadratic_overlap = False
            pycolmap.match_sequential(str(DB), pairing_options=po)
            log("sequential matching with overlap 10")
        except Exception as e:
            log("pairing options failed:", repr(e), "-> default sequential matching")
            pycolmap.match_sequential(str(DB))
    else:
        pycolmap.match_exhaustive(str(DB))
    log(f"matching {time.time()-t1:.0f}s")
    t2 = time.time(); recs = pycolmap.incremental_mapping(str(DB), str(IMG), str(SPARSE)); log(f"mapping {time.time()-t2:.0f}s models {len(recs)}")
    if not recs:
        log("NO MODEL"); return 2
    per = []
    for mid, rec in recs.items():
        fr = sorted(int(im.name.split("_f")[1].split(".")[0]) for im in rec.images.values())
        per.append({"id": int(mid), "registered": rec.num_reg_images(), "points3d": rec.num_points3D(),
                    "mean_reproj_err_px": float(rec.compute_mean_reprojection_error()),
                    "mean_track_len": float(rec.compute_mean_track_length()), "frame_min": fr[0], "frame_max": fr[-1]})
        log("model", per[-1])
    best = max(recs, key=lambda m: recs[m].num_reg_images())
    cam = next(iter(recs[best].cameras.values()))
    (OUT / "stats.json").write_text(json.dumps({"total_images": len(picked), "step": STEP, "matcher": MATCHER, "best_model": int(best), "per_model": per,
        "camera": {"model": str(cam.model), "w": cam.width, "h": cam.height, "params": [float(x) for x in cam.params]},
        "total_time_s": round(time.time() - t0, 1)}, indent=2))
    log("done"); return 0

if __name__ == "__main__":
    sys.exit(main())
