"""Pipeline stage (text-prompt engine): per-frame hint masks for ANY nameable object. Run in venv (torch + transformers).
Grounding DINO (tiny) finds the box from a text prompt, SAM2 (tiny, falls back to SAM base) turns the box into a mask.
Box choice is temporally consistent: after the first frame, boxes that overlap the previous chosen box are preferred.
Models download once from the Hugging Face hub (about 0.9 GB total)."""
import argparse, csv, json, sys, time
from pathlib import Path
import cv2, numpy as np, torch
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument("--images", required=True); ap.add_argument("--out", required=True); ap.add_argument("--report", required=True)
ap.add_argument("--text", required=True); ap.add_argument("--min-detect", type=float, default=0.6)
ap.add_argument("--instances", choices=["best", "all"], default="best", help="best = one box per frame; all = union of every detection (pairs, sets)")
ap.add_argument("--rel-score", type=float, default=0.6, help="instances=all: keep boxes scoring >= this fraction of the best box")
ap.add_argument("--box-thr", type=float, default=0.3); ap.add_argument("--text-thr", type=float, default=0.25)
a = ap.parse_args()
OUT, REP = Path(a.out), Path(a.report); OUT.mkdir(parents=True, exist_ok=True); REP.mkdir(parents=True, exist_ok=True)
def log(*x): print(time.strftime("[%H:%M:%S]"), *x, flush=True)

dev = "cuda" if torch.cuda.is_available() else "cpu"
from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection
GD = "IDEA-Research/grounding-dino-tiny"
log("loading Grounding DINO", GD, "device", dev)
gproc = AutoProcessor.from_pretrained(GD); gmodel = AutoModelForZeroShotObjectDetection.from_pretrained(GD).to(dev).eval()
sam_kind = None
try:
    from transformers import Sam2Processor, Sam2Model
    SM = "facebook/sam2.1-hiera-tiny"; log("loading", SM)
    sproc = Sam2Processor.from_pretrained(SM); smodel = Sam2Model.from_pretrained(SM).to(dev).eval(); sam_kind = "sam2"
except Exception as e:
    log("SAM2 unavailable (", repr(e)[:120], ") -> falling back to SAM base")
    from transformers import SamProcessor, SamModel
    SM = "facebook/sam-vit-base"; log("loading", SM)
    sproc = SamProcessor.from_pretrained(SM); smodel = SamModel.from_pretrained(SM).to(dev).eval(); sam_kind = "sam1"

prompt = a.text.lower().strip().rstrip(".") + "."

def boxes_for(img):
    inp = gproc(images=img, text=prompt, return_tensors="pt").to(dev)
    with torch.no_grad(): out = gmodel(**inp)
    kw = dict(text_threshold=a.text_thr, target_sizes=[img.size[::-1]])
    try: r = gproc.post_process_grounded_object_detection(out, inp.input_ids, threshold=a.box_thr, **kw)[0]
    except TypeError: r = gproc.post_process_grounded_object_detection(out, inp.input_ids, box_threshold=a.box_thr, **kw)[0]
    return [(b.tolist(), float(s)) for b, s in zip(r["boxes"], r["scores"])]

def mask_for(img, box):
    if sam_kind == "sam2":
        inp = sproc(images=img, input_boxes=[[box]], return_tensors="pt").to(dev)
        with torch.no_grad(): o = smodel(**inp, multimask_output=False)
        m = sproc.post_process_masks(o.pred_masks.cpu(), inp["original_sizes"])[0]
    else:
        inp = sproc(img, input_boxes=[[box]], return_tensors="pt").to(dev)
        with torch.no_grad(): o = smodel(**inp, multimask_output=False)
        m = sproc.image_processor.post_process_masks(o.pred_masks.cpu(), inp["original_sizes"].cpu(), inp["reshaped_input_sizes"].cpu())[0]
    m = m.numpy() if hasattr(m, "numpy") else np.asarray(m)
    while m.ndim > 2: m = m[0]
    return m > 0.5

def iou(b1, b2):
    x0, y0 = max(b1[0], b2[0]), max(b1[1], b2[1]); x1, y1 = min(b1[2], b2[2]), min(b1[3], b2[3])
    inter = max(0, x1 - x0) * max(0, y1 - y0); u = (b1[2]-b1[0])*(b1[3]-b1[1]) + (b2[2]-b2[0])*(b2[3]-b2[1]) - inter
    return inter / u if u > 0 else 0.0

files = sorted(Path(a.images).glob("*.jpg")); N = len(files); log("frames", N, "prompt:", prompt)
masks, rows, prev = [], [], None
for i, p in enumerate(files):
    img = Image.open(p).convert("RGB"); W, H = img.size
    cands = []
    for box, sc in boxes_for(img):
        frac = max(0.0, (box[2] - box[0]) * (box[3] - box[1])) / (W * H)
        if frac < 0.002 or frac > 0.85: continue
        cx, cy = (box[0] + box[2]) / 2 / W, (box[1] + box[3]) / 2 / H; d = min(float(np.hypot(cx - 0.5, cy - 0.5)), 1.0)
        s_ = sc * (frac ** 0.5) * (1.0 - 0.4 * d)
        if prev is not None: s_ *= 0.4 + 0.6 * iou(box, prev)
        cands.append((s_, sc, box))
    cands.sort(key=lambda t: -t[0])
    if a.instances == "all" and cands:
        top_sc = max(c[1] for c in cands); keep = []
        for s_, sc, box in sorted(cands, key=lambda t: -t[1]):
            if sc < a.rel_score * top_sc: continue
            if any(iou(box, k[2]) > 0.7 for k in keep): continue
            keep.append((s_, sc, box))
        chosen = keep
    else:
        chosen = cands[:1]
    if chosen:
        bsc = max(c[1] for c in chosen); prev = chosen[0][2]
        m = np.zeros((H, W), bool)
        for _, _, box in chosen: m |= mask_for(img, box)
        m8 = (m * 255).astype(np.uint8)
        m8 = cv2.morphologyEx(m8, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        cnts, _ = cv2.findContours(m8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        f = np.zeros_like(m8); cv2.drawContours(f, cnts, -1, 255, -1)
        masks.append(f); rows.append([i, p.name, a.text, round(bsc, 3), round(float((f > 0).mean()), 4), 0])
    else:
        masks.append(None); rows.append([i, p.name, "none", 0, 0, 0])
    if i % 25 == 0: log(i, rows[-1])
idx = [i for i, m in enumerate(masks) if m is not None]; frac_det = len(idx) / N
log(f"'{a.text}' detected in {len(idx)}/{N} frames ({frac_det*100:.0f}%) with {sam_kind}")
if frac_det < a.min_detect:
    log(f"TOO FEW DETECTIONS ({frac_det*100:.0f}% < {a.min_detect*100:.0f}%). Try a different/shorter text (e.g. 'statue', 'red mug'), or supply masks in jobs/<name>/hints_manual/.")
    sys.exit(3)
carried = 0
for i, m in enumerate(masks):
    if m is None:
        j = min(idx, key=lambda k: abs(k - i)); masks[i] = masks[j]; rows[i][5] = 1; carried += 1
for i, m in enumerate(masks): cv2.imwrite(str(OUT / f"{i:06d}.png"), m)
with open(REP / "hint_stats.csv", "w", newline="") as fh:
    wr = csv.writer(fh); wr.writerow(["idx", "image", "label", "score", "area_frac", "carried"]); wr.writerows(rows)
json.dump({"target": a.text, "engine": "groundingdino+" + sam_kind, "detect_fraction": frac_det, "carried": carried,
           "mean_area_frac": float(np.mean([r[4] for r in rows]))}, open(REP / "hints_report.json", "w"), indent=1)
sel = np.linspace(0, N - 1, 12).astype(int); tiles = []
for i in sel:
    im = cv2.imread(str(files[i])); m = masks[i] > 0; ov = im.copy()
    ov[m] = (0.5 * ov[m] + 0.5 * np.array([0, 0, 255])).astype(np.uint8)
    h, w_ = ov.shape[:2]; tw = 320; tiles.append(cv2.resize(ov, (tw, int(tw * h / w_)), interpolation=cv2.INTER_AREA))
th = min(t.shape[0] for t in tiles); tiles = [t[:th] for t in tiles]
cv2.imwrite(str(REP / "hint_sheet.jpg"), np.vstack([np.hstack(tiles[r * 4:(r + 1) * 4]) for r in range(3)]), [cv2.IMWRITE_JPEG_QUALITY, 90])
log("done")
