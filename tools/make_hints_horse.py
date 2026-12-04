"""E-005: per-frame hint masks for the horse statue from torchvision Mask R-CNN (COCO animal classes). Run in venv (ck-env).
Input: experiments/E-004/horse_s2_exh/images (402 frames, sorted). Output: data/hints/horse402_720p_hintframes/NNNNNN.png (white = statue),
experiments/E-005/hint_stats.csv, experiments/E-005/hint_sheet.jpg (16 evenly spaced overlays). Downloads the COCO weights once (about 170 MB)."""
import csv, sys, time
from pathlib import Path
import cv2, numpy as np, torch
from torchvision.models.detection import maskrcnn_resnet50_fpn, MaskRCNN_ResNet50_FPN_Weights

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "experiments" / "E-004" / "horse_s2_exh" / "images"
OUT = ROOT / "data" / "hints" / "horse402_720p_hintframes"
EXP = ROOT / "experiments" / "E-005"
OUT.mkdir(parents=True, exist_ok=True); EXP.mkdir(parents=True, exist_ok=True)
ANIMALS = {"bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe"}

def log(*a): print(time.strftime("[%H:%M:%S]"), *a, flush=True)

dev = "cuda" if torch.cuda.is_available() else "cpu"
log("device", dev)
w = MaskRCNN_ResNet50_FPN_Weights.DEFAULT
cats = w.meta["categories"]
model = maskrcnn_resnet50_fpn(weights=w).eval().to(dev)
files = sorted(SRC.glob("*.jpg")); log("frames", len(files))
masks, rows = [], []
for i, p in enumerate(files):
    bgr = cv2.imread(str(p)); H, W = bgr.shape[:2]
    t = torch.from_numpy(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)).permute(2, 0, 1).float().div(255).to(dev)
    with torch.no_grad():
        o = model([t])[0]
    best, bs, label = None, 0.0, "none"
    for k in range(len(o["scores"])):
        name = cats[int(o["labels"][k])]; sc = float(o["scores"][k])
        if name not in ANIMALS or sc < 0.15: continue
        m = (o["masks"][k, 0] > 0.5).cpu().numpy()
        frac = m.mean()
        if frac < 0.002: continue
        s = sc * (frac ** 0.5) * (1.5 if name == "horse" else 1.0)
        if s > bs: best, bs, label, bsc = m, s, name, sc
    if best is not None:
        m8 = (best * 255).astype(np.uint8)
        m8 = cv2.morphologyEx(m8, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        cnts, _ = cv2.findContours(m8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        filled = np.zeros_like(m8); cv2.drawContours(filled, cnts, -1, 255, -1)
        masks.append(filled); rows.append([i, p.name, label, round(bsc, 3), round(float((filled > 0).mean()), 4), 0])
    else:
        masks.append(None); rows.append([i, p.name, "none", 0, 0, 0])
    if i % 25 == 0: log(i, rows[-1])
# fill missing frames from the nearest detected frame (flagged)
idx = [i for i, m in enumerate(masks) if m is not None]
missing = 0
for i, m in enumerate(masks):
    if m is None and idx:
        j = min(idx, key=lambda k: abs(k - i)); masks[i] = masks[j]; rows[i][5] = 1; missing += 1
for i, m in enumerate(masks):
    cv2.imwrite(str(OUT / f"{i:06d}.png"), m if m is not None else np.zeros((720, 1280), np.uint8))
with open(EXP / "hint_stats.csv", "w", newline="") as fh:
    wr = csv.writer(fh); wr.writerow(["idx", "image", "label", "score", "area_frac", "carried_from_neighbour"]); wr.writerows(rows)
from collections import Counter
log("labels", dict(Counter(r[2] for r in rows)), "missing carried", missing)
sel = np.linspace(0, len(files) - 1, 16).astype(int); tiles = []
for i in sel:
    im = cv2.imread(str(files[i])); m = masks[i] > 0
    ov = im.copy(); ov[m] = (0.5 * ov[m] + 0.5 * np.array([0, 0, 255])).astype(np.uint8)
    cv2.putText(ov, f"{i} {rows[i][2]} {rows[i][3]}", (10, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (255, 255, 255), 3)
    tiles.append(cv2.resize(ov, (320, 180), interpolation=cv2.INTER_AREA))
sheet = np.vstack([np.hstack(tiles[r * 4:(r + 1) * 4]) for r in range(4)])
cv2.imwrite(str(EXP / "hint_sheet.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 90]); log("done")
