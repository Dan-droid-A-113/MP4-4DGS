"""Benchmark cheaper COLMAP settings on an existing job's images (run in gs-env). Compares time, registration, reprojection error and
camera-trajectory agreement (similarity-aligned) against the job's existing full-setting model (jobs/<job>/colmap/best).
Usage: python tools/bench_colmap.py <job name>"""
import json, shutil, sys, time
from pathlib import Path
import numpy as np, pycolmap

ROOT = Path(__file__).resolve().parents[1]
job = ROOT / "jobs" / sys.argv[1]
IMG = job / "images"; OUT = ROOT / "jobs" / "_bench"
CONFIGS = [("f4096_o10", 4096, 10), ("f2048_o10", 2048, 10), ("f4096_o5", 4096, 5)]
def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)

def centers(rec):
    out = {}
    for im in rec.images.values():
        try: c = im.projection_center()
        except Exception:
            T = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
            c = -(T.rotation.matrix().T @ T.translation)
        out[im.name] = np.asarray(c, dtype=float)
    return out

def compare(base, other):
    names = sorted(set(base) & set(other))
    if len(names) < 10: return None
    A = np.array([base[n] for n in names]); B = np.array([other[n] for n in names])
    ma, mb = A.mean(0), B.mean(0); A0, B0 = A - ma, B - mb
    U, S, Vt = np.linalg.svd(B0.T @ A0 / len(names)); d = np.sign(np.linalg.det(U @ Vt)); D = np.diag([1, 1, d])
    R = U @ D @ Vt; s = (S * np.diag(D)).sum() / (B0 ** 2).sum() * len(names)
    err = np.linalg.norm(s * (B0 @ R) - A0, axis=1)
    return {"n_common": len(names), "rmse_over_spread": float(np.sqrt((err ** 2).mean()) / np.sqrt((A0 ** 2).sum(1).mean()))}

log("pycolmap", pycolmap.__version__, "has_cuda", getattr(pycolmap, "has_cuda", "?"))
base = pycolmap.Reconstruction(str(job / "colmap" / "best")); bc = centers(base)
log("baseline", base.num_reg_images(), "images", base.compute_mean_reprojection_error(), "px")
if OUT.exists(): shutil.rmtree(OUT, ignore_errors=True)
res = []
for name, F, ov in CONFIGS:
    try:
        d = OUT / name; (d / "sparse").mkdir(parents=True); db = d / "database.db"
        t0 = time.time()
        ro = pycolmap.ImageReaderOptions(); ro.camera_model = "SIMPLE_RADIAL"
        eo = pycolmap.FeatureExtractionOptions()
        for tgt in (getattr(eo, "sift", None), eo):
            if tgt is not None and hasattr(tgt, "max_num_features"): tgt.max_num_features = F; break
        pycolmap.extract_features(str(db), str(IMG), camera_mode=pycolmap.CameraMode.SINGLE, reader_options=ro, extraction_options=eo)
        t1 = time.time()
        po = pycolmap.SequentialPairingOptions(); po.overlap = ov; po.quadratic_overlap = False
        pycolmap.match_sequential(str(db), pairing_options=po)
        t2 = time.time()
        recs = pycolmap.incremental_mapping(str(db), str(IMG), str(d / "sparse"))
        t3 = time.time()
        if not recs: res.append({"name": name, "error": "no model"}); log(name, "no model"); continue
        bid = max(recs, key=lambda i: recs[i].num_reg_images()); r = recs[bid]
        row = {"name": name, "features": F, "overlap": ov, "extract_s": round(t1 - t0), "match_s": round(t2 - t1), "map_s": round(t3 - t2),
               "total_s": round(t3 - t0), "registered": r.num_reg_images(), "points3d": r.num_points3D(),
               "reproj_px": round(float(r.compute_mean_reprojection_error()), 3), "vs_baseline": compare(bc, centers(r))}
        res.append(row); log(json.dumps(row))
    except Exception as e:
        res.append({"name": name, "error": repr(e)[:300]}); log(name, "FAILED", repr(e)[:300])
    json.dump(res, open(ROOT / "jobs" / "_probe" / "bench_colmap.json", "w"), indent=1)
log("done")
