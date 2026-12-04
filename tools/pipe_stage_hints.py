"""Pipeline stage: per-frame hint masks from torchvision Mask R-CNN (COCO). Run in venv (torch + torchvision + cv2).
Auto mode samples ~50 frames, picks the non-person class with the most prominent detections, then masks that class in every frame."""
import argparse, csv, json, sys, time
from collections import defaultdict, Counter
from pathlib import Path
import cv2, numpy as np, torch
from torchvision.models.detection import maskrcnn_resnet50_fpn, MaskRCNN_ResNet50_FPN_Weights

ap = argparse.ArgumentParser()
ap.add_argument("--images", required=True); ap.add_argument("--out", required=True); ap.add_argument("--report", required=True)
ap.add_argument("--target", default="auto"); ap.add_argument("--min-detect", type=float, default=0.6)
ap.add_argument("--min-score", type=float, default=0.15)
a = ap.parse_args()
OUT, REP = Path(a.out), Path(a.report); OUT.mkdir(parents=True, exist_ok=True); REP.mkdir(parents=True, exist_ok=True)
def log(*x): print(time.strftime("[%H:%M:%S]"), *x, flush=True)

dev = "cuda" if torch.cuda.is_available() else "cpu"
w = MaskRCNN_ResNet50_FPN_Weights.DEFAULT; cats = w.meta["categories"]
model = maskrcnn_resnet50_fpn(weights=w).eval().to(dev)
files = sorted(Path(a.images).glob("*.jpg")); N = len(files); log("device", dev, "frames", N)

def detect(p):
    bgr = cv2.imread(str(p))
    t = torch.from_numpy(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)).permute(2, 0, 1).float().div(255).to(dev)
    with torch.no_grad(): o = model([t])[0]
    return bgr, o

target = a.target.lower()
if target == "auto":
    weight = defaultdict(float); person_w = 0.0
    for p in files[::max(1, N // 50)]:
        _, o = detect(p)
        for k in range(len(o["scores"])):
            name = cats[int(o["labels"][k])]; sc = float(o["scores"][k])
            if name == "N/A" or sc < 0.5: continue
            w = sc * float((o["masks"][k, 0] > 0.5).float().mean()) ** 0.5
            if name == "person": person_w += w; continue
            weight[name] += w
    # people are skipped (they are usually bystanders in object scans) unless a person clearly IS the subject
    if person_w > 4 * max(weight.values(), default=0.0):
        weight = {"person": person_w}
    if not weight:
        log("NO TARGET: no non-person COCO object found. Pass --target <coco class> or put your own masks in jobs/<name>/hints_manual/ (000000.png ...).")
        sys.exit(3)
    target = max(weight, key=weight.get)
    log("auto target:", target, {k: round(v, 2) for k, v in sorted(weight.items(), key=lambda x: -x[1])[:4]})
elif target not in cats:
    log(f"unknown class '{target}'. COCO classes include:", ", ".join(c for c in cats if c != "N/A" and c != "__background__")[:400]); sys.exit(3)

masks, rows, shape = [], [], None
for i, p in enumerate(files):
    bgr, o = detect(p); H, W = bgr.shape[:2]; shape = (H, W)
    best, bs, bsc = None, 0.0, 0.0
    for k in range(len(o["scores"])):
        if cats[int(o["labels"][k])] != target: continue
        sc = float(o["scores"][k])
        if sc < a.min_score: continue
        m = (o["masks"][k, 0] > 0.5).cpu().numpy(); frac = float(m.mean())
        if frac < 0.002: continue
        ys, xs = np.nonzero(m); d = np.hypot(xs.mean() / W - 0.5, ys.mean() / H - 0.5)
        s = sc * frac ** 0.5 * (1.0 - 0.4 * min(d, 1.0))
        if s > bs: best, bs, bsc = m, s, sc
    if best is not None:
        m8 = (best * 255).astype(np.uint8)
        m8 = cv2.morphologyEx(m8, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        cnts, _ = cv2.findContours(m8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        f = np.zeros_like(m8); cv2.drawContours(f, cnts, -1, 255, -1)
        masks.append(f); rows.append([i, p.name, target, round(bsc, 3), round(float((f > 0).mean()), 4), 0])
    else:
        masks.append(None); rows.append([i, p.name, "none", 0, 0, 0])
    if i % 50 == 0: log(i, rows[-1])
idx = [i for i, m in enumerate(masks) if m is not None]
frac_det = len(idx) / N
log(f"target '{target}' detected in {len(idx)}/{N} frames ({frac_det*100:.0f}%)")
if frac_det < a.min_detect:
    log(f"TOO FEW DETECTIONS ({frac_det*100:.0f}% < {a.min_detect*100:.0f}%). Bad hints make bad mattes, so stopping. "
        "Try --target <coco class>, a clip where the object is larger/clearer, or supply masks in jobs/<name>/hints_manual/.")
    sys.exit(3)
carried = 0
for i, m in enumerate(masks):
    if m is None:
        j = min(idx, key=lambda k: abs(k - i)); masks[i] = masks[j]; rows[i][5] = 1; carried += 1
for i, m in enumerate(masks): cv2.imwrite(str(OUT / f"{i:06d}.png"), m)
with open(REP / "hint_stats.csv", "w", newline="") as fh:
    wr = csv.writer(fh); wr.writerow(["idx", "image", "label", "score", "area_frac", "carried"]); wr.writerows(rows)
json.dump({"target": target, "detect_fraction": frac_det, "carried": carried, "mean_area_frac": float(np.mean([r[4] for r in rows]))},
          open(REP / "hints_report.json", "w"), indent=1)
sel = np.linspace(0, N - 1, 12).astype(int); tiles = []
for i in sel:
    im = cv2.imread(str(files[i])); m = masks[i] > 0; ov = im.copy()
    ov[m] = (0.5 * ov[m] + 0.5 * np.array([0, 0, 255])).astype(np.uint8)
    h, w_ = ov.shape[:2]; tw = 320; th = int(tw * h / w_)
    tiles.append(cv2.resize(ov, (tw, th), interpolation=cv2.INTER_AREA))
th = min(t.shape[0] for t in tiles); tiles = [t[:th] for t in tiles]
cv2.imwrite(str(REP / "hint_sheet.jpg"), np.vstack([np.hstack(tiles[r * 4:(r + 1) * 4]) for r in range(3)]), [cv2.IMWRITE_JPEG_QUALITY, 90])
log("done")
