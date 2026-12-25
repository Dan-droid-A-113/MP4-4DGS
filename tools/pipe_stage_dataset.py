"""Pipeline stage: undistorted COLMAP datasets for Brush (run in gs-env). alpha arm = RGBA PNG (alpha from CorridorKey), optional rgb arm = JPG.
SIMPLE_RADIAL -> PINHOLE with new K = old K; the alpha is remapped identically.
Options from config.json:
  eval = strict   : Brush holds out every 8th image of the sorted list. Here the list is built so that each held-out image has `eval_gap`
                    frames removed on both sides, so held-out views are NOT neighbours of training views (honest novel-view test).
  crop = auto     : crop every frame to the union bounding box of the matte (+margin) and shift the principal point; skipped if it gains < 1.25x pixels."""
import json, re, shutil, sys
from pathlib import Path
import cv2, numpy as np, pycolmap
job = Path(sys.argv[1]); cfg = json.load(open(job / "config.json"))
rec = pycolmap.Reconstruction(str(job / "colmap" / "best"))
cam = next(iter(rec.cameras.values())); f, cx, cy, k = cam.params[:4]; w, h = cam.width, cam.height
K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]], dtype=np.float64)
m1, m2 = cv2.initUndistortRectifyMap(K, np.array([k, 0, 0, 0], dtype=np.float64), None, K, (w, h), cv2.CV_32FC1)
arms = ["alpha"] + (["rgb"] if cfg["rgb_arm"] else [])
base = job / "brush_data"
rep = job / "reports"; rep.mkdir(exist_ok=True)

def kk_of(name): return int(re.match(r"(\d+)_f\d+\.jpg", name).group(1))
def load_alpha(kk):
    a = cv2.imread(str(job / "alpha_png16" / f"alpha_{kk:06d}.png"), cv2.IMREAD_UNCHANGED)
    if a is None: raise SystemExit(f"no alpha for frame {kk}")
    if a.ndim == 3: a = a[..., 0]
    a = a.astype(np.float32) / 65535.0
    if a.shape[:2] != (h, w): a = cv2.resize(a, (w, h), interpolation=cv2.INTER_LINEAR)
    return cv2.remap(a, m1, m2, cv2.INTER_LINEAR)

bad = set()
mc = job / "reports" / "matte_check.json"
if mc.exists() and cfg.get("drop_bad", True): bad = set(json.load(open(mc)).get("bad_frames", []))
if bad: print(f"excluding {len(bad)} frames with a failed matte from training:", sorted(bad)[:20], flush=True)
all_names = sorted(im.name for im in rec.images.values())
ok_names = [n for n in all_names if kk_of(n) not in bad]

# ---- which images go into the dataset (strict eval builds the gap pattern: [held-out][gap][7 train][gap] ...)
held = []
if cfg.get("eval") == "strict":
    g = int(cfg.get("eval_gap", 2)); keep, pos = [], 0
    while pos < len(ok_names):
        keep.append(ok_names[pos]); held.append(ok_names[pos]); pos += 1 + g
        tr = ok_names[pos:pos + 7]; keep += tr; pos += len(tr) + g
    print(f"strict eval: {len(held)} held-out views, gap {g} frames each side; {len(keep) - len(held)} training frames kept of {len(ok_names)}", flush=True)
else:
    keep = ok_names
dropped = set(all_names) - set(keep)

# ---- optional object-centric crop
x0, y0, cw, ch, gain = 0, 0, w, h, 1.0
if cfg.get("crop") == "auto":
    ux0, uy0, ux1, uy1 = w, h, 0, 0
    for n in keep[::2]:                                   # every 2nd kept frame is enough for the union box
        a = load_alpha(kk_of(n)) > 0.05
        ys, xs = np.where(a)
        if len(xs): ux0, uy0, ux1, uy1 = min(ux0, xs.min()), min(uy0, ys.min()), max(ux1, xs.max()), max(uy1, ys.max())
    if ux1 > ux0 and uy1 > uy0:
        mx, my = max(16, int(0.12 * (ux1 - ux0))), max(16, int(0.12 * (uy1 - uy0)))
        x0, y0 = max(0, int(ux0) - mx), max(0, int(uy0) - my); x1, y1 = min(w, int(ux1) + mx), min(h, int(uy1) + my)
        cw, ch = (x1 - x0) // 2 * 2, (y1 - y0) // 2 * 2
        gain = (w * h) / float(cw * ch)
    if gain < 1.25:
        print(f"crop: matte box covers most of the frame (pixel gain {gain:.2f}x < 1.25x), no crop applied", flush=True)
        x0, y0, cw, ch, gain = 0, 0, w, h, 1.0
    else:
        print(f"crop: box x {x0}..{x0 + cw}, y {y0}..{y0 + ch} -> {cw}x{ch}, {gain:.2f}x more pixels on the object at the same training resolution", flush=True)
ncx, ncy = cx - x0, cy - y0

if base.exists(): shutil.rmtree(base, ignore_errors=True)
for arm in arms:
    (base / arm / "images").mkdir(parents=True); (base / arm / "sparse" / "0").mkdir(parents=True)
    rec.write_text(str(base / arm / "sparse" / "0"))
    cams = base / arm / "sparse" / "0" / "cameras.txt"
    lines = [l for l in cams.read_text().splitlines() if l.startswith("#")] + [f"{cam.camera_id} PINHOLE {cw} {ch} {f} {f} {ncx} {ncy}"]
    cams.write_text("\n".join(lines) + "\n")
ma = []
for name in keep:
    kk = kk_of(name)
    und = cv2.remap(cv2.imread(str(job / "images" / name), cv2.IMREAD_COLOR), m1, m2, cv2.INTER_LINEAR)[y0:y0 + ch, x0:x0 + cw]
    a = load_alpha(kk)[y0:y0 + ch, x0:x0 + cw]; ma.append(float(a.mean()))
    cv2.imwrite(str(base / "alpha" / "images" / name.replace(".jpg", ".png")), np.dstack([und, np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)]))
    if "rgb" in arms: cv2.imwrite(str(base / "rgb" / "images" / name), und, [cv2.IMWRITE_JPEG_QUALITY, 95])
def filter_images_txt(path):
    lines = path.read_text().splitlines(); head = [l for l in lines if l.startswith("#")]; body = [l for l in lines if not l.startswith("#")]
    out = []
    for i in range(0, len(body) - 1, 2):
        if body[i].split()[-1] not in dropped: out += [body[i], body[i + 1]]
    path.write_text("\n".join(head + out) + "\n")
for arm in arms:
    ipx = base / arm / "sparse" / "0" / "images.txt"
    if dropped: filter_images_txt(ipx)
ip = base / "alpha" / "sparse" / "0" / "images.txt"; ip.write_text(ip.read_text().replace(".jpg", ".png"))
json.dump({"n_images": len(keep), "bad_dropped": len(bad), "eval": cfg.get("eval", "standard"), "eval_gap": cfg.get("eval_gap") if cfg.get("eval") == "strict" else None,
           "n_heldout_expected": len(range(0, len(keep), 8)), "crop": {"x0": x0, "y0": y0, "w": cw, "h": ch, "full_w": w, "full_h": h, "pixel_gain": round(gain, 2)}},
          open(rep / "dataset.json", "w"), indent=1)
print(f"wrote {len(ma)} images per arm; mean alpha {np.mean(ma):.3f}", flush=True)
if cfg.get("scene") != "room" and (np.mean(ma) < 0.003 or np.mean(ma) > 0.9): print("WARNING: mean alpha looks implausible; check reports/hint_sheet.jpg", flush=True)   # a room keeps the whole picture: its matte is 1 everywhere
