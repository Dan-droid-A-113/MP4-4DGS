"""E-005: held-out PSNR, rgb arm (E-004) vs alpha arm (E-005), horse. Metrics as psnr_eval.py: full frame, matte-weighted fg, and on-black."""
import cv2, numpy as np, json, os
R = "experiments"; RGB = f"{R}/E-004/brush_out/rgb/eval_15000"; ALP = f"{R}/E-005/brush_out/alpha/eval_15000"
GT = f"{R}/E-004/brush_data/rgb/images"; AL = f"{R}/E-005/brush_data/alpha/images"
def psnr(mse): return 10*np.log10(255.0**2/max(mse,1e-9))
rows = []
for f in sorted(os.listdir(ALP)):
    stem = f[:-4]
    gt = cv2.imread(f"{GT}/{stem}.jpg"); al = cv2.imread(f"{AL}/{stem}.png", cv2.IMREAD_UNCHANGED)
    ra = cv2.imread(f"{RGB}/{f}"); aa = cv2.imread(f"{ALP}/{f}")
    if gt is None or al is None or ra is None or aa is None: continue
    H, W = aa.shape[:2]
    gt = cv2.resize(gt, (W, H), interpolation=cv2.INTER_AREA).astype(np.float64)
    a = cv2.resize(al[:, :, 3], (W, H), interpolation=cv2.INTER_AREA).astype(np.float64)/255.0
    r = {"name": f, "alpha_mean": float(a.mean())}
    for arm, im in (("rgb", ra), ("alpha", aa)):
        im = im.astype(np.float64); se = ((im-gt)**2).mean(axis=2)
        r[f"{arm}_full"] = float(psnr(se.mean()))
        r[f"{arm}_fg"] = float(psnr((se*a).sum()/max(a.sum(), 1e-9)))
        r[f"{arm}_on_black"] = float(psnr((((im-gt)*a[..., None])**2).mean()))
    rows.append(r)
json.dump(rows, open(f"{R}/E-005/brush_eval_psnr.json", "w"), indent=1)
for k in ("rgb_full","alpha_full","rgb_fg","alpha_fg","rgb_on_black","alpha_on_black"):
    v=[r[k] for r in rows]; print(f"{k}: mean {np.mean(v):.2f} median {np.median(v):.2f} n={len(v)}")
d=[r["rgb_fg"]-r["alpha_fg"] for r in rows]
print("rgb_fg-alpha_fg mean %.2f; rgb better in %d/%d views"%(np.mean(d),sum(x>0 for x in d),len(d)))
print("mean alpha %.3f"%np.mean([r["alpha_mean"] for r in rows]))
