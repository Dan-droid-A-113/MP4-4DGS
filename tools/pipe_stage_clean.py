"""Pipeline stage: conservative splat cleanup (numpy only). Removes (1) practically transparent splats, (2) huge faint fog splats,
(3) small clusters of splats outside the main body. Never removes more than 4% of what is visible (opacity x area). Writes <name>_clean.ply beside the input; the original is kept.
Usage: pipe_stage_clean.py <in.ply> [out.ply]    Prints a JSON summary. Visual effect is NOT verified automatically: inspect in SuperSplat."""
import json, sys
from pathlib import Path
import numpy as np

TYPES = {"float": "<f4", "double": "<f8", "uchar": "u1", "uint8": "u1", "int": "<i4", "uint": "<u4", "short": "<i2", "ushort": "<u2"}

def read_ply(p):
    raw = Path(p).read_bytes(); end = raw.index(b"end_header\n") + len(b"end_header\n")
    head = raw[:end].decode("latin-1").splitlines(); props, n = [], 0
    for l in head:
        if l.startswith("element vertex"): n = int(l.split()[2])
        elif l.startswith("property"):
            _, t, name = l.split(); props.append((name, TYPES[t]))
    if "binary_little_endian" not in raw[:end].decode("latin-1"): raise SystemExit("only binary_little_endian PLY supported")
    return head, np.frombuffer(raw, dtype=np.dtype(props), count=n, offset=end)

def write_ply(p, head, arr):
    h = [("element vertex %d" % len(arr)) if l.startswith("element vertex") else l for l in head]
    with open(p, "wb") as fh:
        fh.write(("\n".join(h) + "\n").encode("latin-1")); fh.write(np.ascontiguousarray(arr).tobytes())

def clean(arr, max_mass_pct=4.0):
    """Remove only what cannot matter or is clearly detached. "Mass" = opacity x area of a splat (its share of what you see):
    a cleanup that removes more than max_mass_pct of it is backed off, so the object itself is never eaten away."""
    n0 = len(arr); keep = np.ones(n0, bool); stats = {"input": n0}
    P = np.stack([arr["x"], arr["y"], arr["z"]], 1).astype(np.float64)
    op = arr["opacity"].astype(np.float64); alpha = 1 / (1 + np.exp(-op)) if (op.min() < 0 or op.max() > 1) else op
    sc = np.exp(np.stack([arr[f"scale_{i}"] for i in range(3)], 1).astype(np.float64))
    mass = alpha * np.sort(sc, 1)[:, 1:].prod(1); total = mass.sum() or 1.0
    # (1) invisible: practically transparent (their combined share of the image is ~0)
    k1 = alpha < 0.01; stats["invisible"] = int(k1.sum()); keep &= ~k1
    # (2) fog: huge AND faint splats only (big opaque splats are real surface)
    size = sc.max(1); lim = 15 * np.median(size[keep])
    k2 = (size > lim) & (alpha < 0.3) & keep; stats["fog"] = int(k2.sum()); keep &= ~k2
    # (3) floaters: clusters of visible splats that are small AND outside the main body's bounding box
    vis = keep & (alpha > 0.1)
    if vis.sum() > 100:
        lo, hi = np.percentile(P[vis], 2, axis=0), np.percentile(P[vis], 98, axis=0); ext = float(np.linalg.norm(hi - lo)) or 1.0
        vox = ext / 48.0; base = P[keep].min(0); ijk = np.floor((P - base) / vox).astype(np.int64)
        cells = {}
        for idx in np.nonzero(keep)[0]: cells.setdefault(tuple(ijk[idx]), []).append(idx)
        comp, groups = {}, []
        for c0 in cells:
            if c0 in comp: continue
            cid = len(groups); comp[c0] = cid; stack = [c0]; members = []
            while stack:
                c = stack.pop(); members.extend(cells[c])
                for d in ((1,0,0),(-1,0,0),(0,1,0),(0,-1,0),(0,0,1),(0,0,-1),(1,1,0),(-1,-1,0),(1,-1,0),(-1,1,0),(1,0,1),(-1,0,-1),(0,1,1),(0,-1,-1)):
                    nb = (c[0]+d[0], c[1]+d[1], c[2]+d[2])
                    if nb in cells and nb not in comp: comp[nb] = cid; stack.append(nb)
            groups.append(np.array(members))
        gm = np.array([mass[g].sum() for g in groups]); main = int(gm.argmax())
        mlo, mhi = P[groups[main]].min(0), P[groups[main]].max(0); pad = 0.1 * (mhi - mlo)
        drop = np.zeros(n0, bool); nclu = 0
        for i, g in enumerate(groups):
            if i == main or gm[i] > 0.005 * total: continue
            c = P[g].mean(0)
            if np.all(c >= mlo - pad) and np.all(c <= mhi + pad): continue   # inside the body's box: probably part of it
            drop[g] = True; nclu += 1
        stats["floater_clusters"] = nclu; stats["floaters"] = int(drop.sum()); keep &= ~drop
        stats["voxel"] = round(vox, 5)
    removed = 100 * mass[~keep].sum() / total
    if removed > max_mass_pct:   # safety: back off to the invisible-only cleanup
        stats["backed_off"] = f"would remove {removed:.1f}% of visible mass; kept everything except invisible splats"
        keep = ~k1
        removed = 100 * mass[~keep].sum() / total
    stats["kept"] = int(keep.sum()); stats["removed_pct"] = round(100 * (1 - keep.sum() / n0), 2); stats["removed_mass_pct"] = round(float(removed), 2)
    return keep, stats

if __name__ == "__main__":
    src = Path(sys.argv[1]); dst = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_name(src.stem + "_clean.ply")
    head, arr = read_ply(src); keep, st = clean(arr)
    write_ply(dst, head, arr[keep]); st["out"] = str(dst); print(json.dumps(st), flush=True)
