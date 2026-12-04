"""Per-frame hint masks for clip A (E-001): flow-warp the previous mask, then GrabCut-refine inside a band.
Manual re-seeds (rough polygons or ellipses in 720x1280 coordinates) come from tools/hint_seeds_A.json: {"frame": [[x,y],...]} or {"frame": {"ellipse": [cx,cy,a,b,deg]}}.
Output: data/hints/clipA_720p_hintframes/NNNNNN.png (grayscale, 720x1280, white = mouse).
Usage (Linux/Mac/Windows with cv2): python3 track_hint.py [--out DIR] [--sheet-every 30]
The masks are semi-manual: seeds are drawn by eye, tracking is automatic. Check the sheets before using them.
"""
import argparse, json, os, sys
import cv2, numpy as np

ROOT = os.getcwd()
ap = argparse.ArgumentParser()
ap.add_argument("--video", default="data/derived/clipA_720p.mp4")
ap.add_argument("--first", default="data/hints/clipA_720p_frame1_matte.png")
ap.add_argument("--seeds", default="tools/hint_seeds_A.json")
ap.add_argument("--out", default="data/hints/clipA_720p_hintframes")
ap.add_argument("--scale", type=float, default=0.5)
ap.add_argument("--sheet-dir", default="out/_scratch")
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
seeds = {}
if os.path.exists(a.seeds):
    seeds = {int(k): v for k, v in json.load(open(a.seeds)).items()}

cap = cv2.VideoCapture(a.video)
ok, f0 = cap.read()
H, W = f0.shape[:2]
h, w = int(H * a.scale), int(W * a.scale)
dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))

def small(im): return cv2.resize(im, (w, h), interpolation=cv2.INTER_AREA)
def grab(img, sure_fg, prob_fg, prob_bg_band, iters=3):
    m = np.full((h, w), cv2.GC_BGD, np.uint8)
    m[prob_bg_band > 0] = cv2.GC_PR_BGD
    m[prob_fg > 0] = cv2.GC_PR_FGD
    m[sure_fg > 0] = cv2.GC_FGD
    bg = np.zeros((1, 65)); fg = np.zeros((1, 65))
    try:
        cv2.grabCut(img, m, None, bg, fg, iters, cv2.GC_INIT_WITH_MASK)
    except cv2.error:
        return prob_fg.copy()
    return ((m == cv2.GC_FGD) | (m == cv2.GC_PR_FGD)).astype(np.uint8)
def largest(mk):
    n, lab, st, _ = cv2.connectedComponentsWithStats(mk)
    if n <= 1: return mk
    i = 1 + int(np.argmax(st[1:, 4]))
    return (lab == i).astype(np.uint8)
def fill(mk):
    cnt, _ = cv2.findContours(mk, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    o = np.zeros_like(mk); cv2.drawContours(o, cnt, -1, 1, -1); return o
def k(r): return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
def refine(img, base, er=10, di=18):
    sure = cv2.erode(base, k(er)); band = cv2.dilate(base, k(di))
    r = grab(img, sure, base, band)
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    hue = hsv[..., 0]
    shadow = (hsv[..., 1] >= 150) & ((hue <= 30) | (hue >= 170)) & (hsv[..., 2] >= 60)  # orange desk shadow only
    keep = (~shadow).astype(np.uint8)
    r = cv2.morphologyEx(r & keep, cv2.MORPH_OPEN, k(2))
    r = cv2.morphologyEx(r, cv2.MORPH_CLOSE, k(5))
    return fill(largest(r))
def save(t, mk):
    full = cv2.resize(mk.astype(np.float32), (W, H), interpolation=cv2.INTER_LINEAR)
    full = cv2.GaussianBlur(full, (0, 0), 2.0)
    cv2.imwrite(os.path.join(a.out, "%06d.png" % t), (full * 255).clip(0, 255).astype(np.uint8))

prev_g = cv2.cvtColor(small(f0), cv2.COLOR_BGR2GRAY)
first = cv2.imread(a.first, 0)
mk = (cv2.resize(first, (w, h), interpolation=cv2.INTER_AREA) > 127).astype(np.uint8)
masks = {0: mk}
save(0, mk)
frames = {0: small(f0)}
t = 0
while True:
    ok, f = cap.read()
    if not ok: break
    t += 1
    img = small(f); g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    if t in seeds:
        sd = seeds[t]; base = np.zeros((h, w), np.uint8)
        if isinstance(sd, dict) and "ellipse" in sd:
            cx, cy, ea, eb, ang = sd["ellipse"]
            cv2.ellipse(base, (int(cx * a.scale), int(cy * a.scale)), (int(ea * a.scale), int(eb * a.scale)), ang, 0, 360, 1, -1)
        else:
            poly = np.array(sd, np.float32) * a.scale
            cv2.fillPoly(base, [poly.astype(np.int32)], 1)
        mk = refine(img, base, er=8, di=14)
    else:
        flow = dis.calc(g, prev_g, None)
        wm = cv2.remap(mk.astype(np.float32), gx + flow[..., 0], gy + flow[..., 1], cv2.INTER_LINEAR, borderValue=0)
        base = (wm > 0.5).astype(np.uint8)
        if base.sum() < 200:
            mk = base
        else:
            new = refine(img, base)
            # guard: refinement may not grow or shrink the warped mask by more than 40 percent
            r = new.sum() / max(1, base.sum())
            mk = new if 0.6 < r < 1.4 else base
    prev_g = g
    save(t, mk)
    masks[t] = mk
    frames[t] = img if t % 30 == 0 else None
    if t % 100 == 0: print("tracked", t, flush=True)

# contact sheets with overlays every 30 frames
keys = [i for i in sorted(frames) if frames[i] is not None]
tiles = []
for i in keys:
    im = frames[i].copy(); m = masks[i] > 0
    im[m] = (0.5 * im[m] + 0.5 * np.array([0, 0, 255])).astype(np.uint8)
    im = cv2.resize(im, (216, 384)); cv2.putText(im, str(i), (5, 25), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)
    tiles.append(im)
while len(tiles) % 7: tiles.append(np.zeros_like(tiles[0]))
rows = [np.hstack(tiles[j:j + 7]) for j in range(0, len(tiles), 7)]
os.makedirs(a.sheet_dir, exist_ok=True)
cv2.imwrite(os.path.join(a.sheet_dir, "track_sheet0.png"), np.vstack(rows[:2]))
cv2.imwrite(os.path.join(a.sheet_dir, "track_sheet1.png"), np.vstack(rows[2:]))
print("done", t + 1)
