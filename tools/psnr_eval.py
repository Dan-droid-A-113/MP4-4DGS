import cv2, numpy as np, json, sys, os
E = sys.argv[1]; OUT = sys.argv[2]; DATA = sys.argv[3]
W, H = 405, 720
def psnr(mse): return 10*np.log10(255.0**2/max(mse,1e-9))
rows = []
for f in sorted(os.listdir(f"{E}/{OUT}/rgb/eval_15000")):
    stem = f[:-4]
    gt = cv2.imread(f"{E}/{DATA}/rgb/images/{stem}.jpg")
    al = cv2.imread(f"{E}/{DATA}/alpha/images/{stem}.png", cv2.IMREAD_UNCHANGED)
    if gt is None or al is None: continue
    gt = cv2.resize(gt, (W, H), interpolation=cv2.INTER_AREA).astype(np.float64)
    a = cv2.resize(al[:, :, 3], (W, H), interpolation=cv2.INTER_AREA).astype(np.float64)/255.0
    r = {"name": f, "alpha_mean": float(a.mean())}
    for arm in ("rgb", "alpha"):
        im = cv2.imread(f"{E}/{OUT}/{arm}/eval_15000/{f}")
        if im is None: continue
        im = im.astype(np.float64)
        se = ((im-gt)**2).mean(axis=2)
        r[f"{arm}_full"] = float(psnr(se.mean()))
        r[f"{arm}_fg"] = float(psnr((se*a).sum()/max(a.sum(), 1e-9)))
        r[f"{arm}_on_black"] = float(psnr((((im-gt)*a[..., None])**2).mean()))
    rows.append(r)
json.dump(rows, open(f"{E}/{OUT.replace('brush_out','brush_eval_psnr')}.json", "w"), indent=1)
for k in ("rgb_full","rgb_fg","alpha_fg","rgb_on_black","alpha_on_black"):
    v=[r[k] for r in rows if k in r]; print(f"{k}: mean {np.mean(v):.2f} median {np.median(v):.2f} n={len(v)}")
d=[r["rgb_fg"]-r["alpha_fg"] for r in rows if "rgb_fg" in r and "alpha_fg" in r]
print("rgb_fg-alpha_fg mean %.2f; rgb better in %d/%d views"%(np.mean(d),sum(x>0 for x in d),len(d)))
print("mean alpha %.3f"%np.mean([r["alpha_mean"] for r in rows]))
