"""E-002: camera poses for clip A with pycolmap (run inside gs-env).

Frames come from the UNMASKED 720p clip (static background gives features).
Picks the sharpest frame in every window of STEP frames, runs SIFT + sequential
matching + incremental mapping, then writes poses, stats and a path plot.
"""
import csv, json, shutil, sys, time
from pathlib import Path

import cv2
import numpy as np
import pycolmap

ROOT = Path(__file__).resolve().parents[1]
VIDEO = ROOT / "data" / "derived" / "clipA_720p.mp4"
STEP = int(sys.argv[1]) if len(sys.argv) > 1 else 3
MATCHER = sys.argv[2] if len(sys.argv) > 2 else "seq"
OUT = ROOT / "experiments" / "E-002" / f"clipA_s{STEP}_{MATCHER}"
IMG = OUT / "images"
DB = OUT / "database.db"
SPARSE = OUT / "sparse"


def log(*a):
    print(time.strftime("[%H:%M:%S]"), *a, flush=True)


def pick_frames():
    cap = cv2.VideoCapture(str(VIDEO))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    best, picked, win = None, [], []
    i = 0
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        g = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
        sharp = cv2.Laplacian(g, cv2.CV_64F).var()
        win.append((sharp, i, fr))
        if len(win) == STEP:
            s, idx, f = max(win, key=lambda t: t[0])
            picked.append((idx, s, f))
            win = []
        i += 1
    if win:
        s, idx, f = max(win, key=lambda t: t[0])
        picked.append((idx, s, f))
    cap.release()
    log(f"video frames read: {i} (header said {n}); picked {len(picked)} with STEP={STEP}")
    return picked


def main():
    if OUT.exists():
        shutil.rmtree(OUT, ignore_errors=True)
    IMG.mkdir(parents=True, exist_ok=True)
    SPARSE.mkdir(parents=True, exist_ok=True)
    log("pycolmap", pycolmap.__version__)
    picked = pick_frames()
    names = []
    for k, (idx, s, f) in enumerate(picked):
        name = f"{k:04d}_f{idx:06d}.jpg"
        cv2.imwrite(str(IMG / name), f, [cv2.IMWRITE_JPEG_QUALITY, 95])
        names.append((name, idx, s))
    h, w = picked[0][2].shape[:2]
    log(f"image size {w}x{h}")

    t0 = time.time()
    log("feature extraction (CPU SIFT, single camera)")
    ro = pycolmap.ImageReaderOptions()
    ro.camera_model = "SIMPLE_RADIAL"
    pycolmap.extract_features(
        str(DB), str(IMG),
        camera_mode=pycolmap.CameraMode.SINGLE,
        reader_options=ro,
    )
    log(f"features done {time.time()-t0:.0f}s")

    t1 = time.time()
    log("sequential matching")
    if MATCHER == "exh":
        pycolmap.match_exhaustive(str(DB))
    else:
        pycolmap.match_sequential(str(DB))
    log(f"matching done {time.time()-t1:.0f}s")

    t2 = time.time()
    log("incremental mapping")
    recs = pycolmap.incremental_mapping(str(DB), str(IMG), str(SPARSE))
    log(f"mapping done {time.time()-t2:.0f}s; models: {len(recs)}")
    if not recs:
        log("NO MODEL")
        (OUT / "stats.json").write_text(json.dumps({"models": 0, "images": len(names)}))
        return 2

    summary = []
    for mid, rec in recs.items():
        summary.append({
            "id": int(mid),
            "registered": rec.num_reg_images(),
            "points3d": rec.num_points3D(),
            "mean_reproj_err_px": float(rec.compute_mean_reprojection_error()),
            "mean_track_len": float(rec.compute_mean_track_length()),
        })
        fr = sorted(int(n.split("_f")[1].split(".")[0]) for n in (im.name for im in rec.images.values()))
        summary[-1]["frame_min"], summary[-1]["frame_max"] = fr[0], fr[-1]
        log("model", summary[-1])
    best_id = max(recs, key=lambda m: recs[m].num_reg_images())
    rec = recs[best_id]
    cam = next(iter(rec.cameras.values()))
    stats = {
        "total_images": len(names), "step": STEP, "matcher": MATCHER, "models": len(recs),
        "best_model": int(best_id), "per_model": summary,
        "camera": {"model": str(cam.model), "w": cam.width, "h": cam.height,
                   "params": [float(p) for p in cam.params]},
        "total_time_s": round(time.time() - t0, 1),
    }
    (OUT / "stats.json").write_text(json.dumps(stats, indent=2))
    (SPARSE / "best").mkdir(parents=True, exist_ok=True)
    rec.write(str(SPARSE / "best"))
    try:
        rec.export_PLY(str(OUT / "points.ply"))
    except Exception as e:
        log("PLY export skipped:", e)

    by_name = {n: (idx, s) for n, idx, s in names}
    rows, centers = [], []
    for im in rec.images.values():
        pose = im.cam_from_world() if callable(im.cam_from_world) else im.cam_from_world
        c = np.asarray(pose.inverse().translation).reshape(3)
        q = np.asarray(pose.rotation.quat).reshape(4)  # x y z w
        t = np.asarray(pose.translation).reshape(3)
        idx, s = by_name.get(im.name, (-1, 0))
        rows.append([im.name, idx, *q.tolist(), *t.tolist(), *c.tolist()])
        centers.append((idx, c))
    rows.sort(key=lambda r: r[1])
    with open(OUT / "poses.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["name", "frame", "qx", "qy", "qz", "qw", "tx", "ty", "tz", "cx", "cy", "cz"])
        wr.writerows(rows)

    reg = sorted(r[1] for r in rows)
    log(f"registered {len(reg)}/{len(names)} frames; first {reg[0]}, last {reg[-1]}")
    gaps = [(a, b) for a, b in zip(reg, reg[1:]) if b - a > 4 * STEP]
    log("gaps (frame pairs):", gaps[:20])

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    centers.sort(key=lambda t: t[0])
    P = np.array([c for _, c in centers])
    F = np.array([i for i, _ in centers])
    fig, ax = plt.subplots(1, 2, figsize=(10, 4.5))
    ax[0].scatter(P[:, 0], P[:, 2], c=F, s=8); ax[0].set_title("camera centres (x,z)"); ax[0].axis("equal")
    ax[1].plot(F, np.ones_like(F), "|", ms=14)
    ax[1].set_title(f"registered frames ({len(reg)}/{len(names)})"); ax[1].set_xlabel("source frame")
    fig.tight_layout(); fig.savefig(OUT / "camera_path.png", dpi=110)
    log("done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
