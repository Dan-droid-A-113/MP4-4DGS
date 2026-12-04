"""Pipeline stage: conservative splat cleanup (numpy only). Removes (1) near-invisible splats, (2) giant splats that make fog,
(3) small disconnected clusters of splats (floaters) far from the main body. Writes <name>_clean.ply beside the input; the original is kept.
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

def clean(arr):
    n0 = len(arr); keep = np.ones(n0, bool); stats = {"input": n0}
    P = np.stack([arr["x"], arr["y"], arr["z"]], 1).astype(np.float64)
    # (1) invisible: opacity is stored as a logit in 3DGS PLYs
    op = arr["opacity"].astype(np.float64); alpha = 1 / (1 + np.exp(-op)) if (op.min() < 0 or op.max() > 1) else op
    k1 = alpha < 0.02; stats["invisible"] = int(k1.sum()); keep &= ~k1
    # (2) giant splats: log-scales -> size
    sc = np.stack([arr[f"scale_{i}"] for i in range(3)], 1).astype(np.float64)
    size = np.exp(sc.max(1)); lim = 12 * np.median(size[keep])
    k2 = size > lim; stats["giant"] = int((k2 & keep).sum()); keep &= ~k2
    # (3) floaters: connected components of occupied voxels (26-neighbourhood); drop clusters that are tiny and not the main body
    lo, hi = np.percentile(P[keep], 1, axis=0), np.percentile(P[keep], 99, axis=0); ext = float(np.linalg.norm(hi - lo))
    vox = ext / 160.0; ijk = np.floor((P - P[keep].min(0)) / vox).astype(np.int64)
    key = (ijk[:, 0] * 100003 + ijk[:, 1]) * 100019 + ijk[:, 2]
    occ = {}
    for idx in np.nonzero(keep)[0]: occ.setdefault(int(key[idx]), []).append(idx)
    cells = {int(k): tuple(ijk[v[0]]) for k, v in occ.items()}; pos2key = {c: k for k, c in cells.items()}
    comp, comps = {}, []
    for k0 in cells:
        if k0 in comp: continue
        cid = len(comps); stack = [k0]; comp[k0] = cid; members = []
        while stack:
            k = stack.pop(); members.append(k); i, j, l = cells[k]
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    for dl in (-1, 0, 1):
                        k2_ = pos2key.get((i + di, j + dj, l + dl))
                        if k2_ is not None and k2_ not in comp: comp[k2_] = cid; stack.append(k2_)
        comps.append(sum(len(occ[m]) for m in members))
    comps = np.array(comps); main = int(comps.max()); small = {c for c, s in enumerate(comps) if s < 0.01 * main}
    drop = np.zeros(n0, bool)
    for k, idxs in occ.items():
        if comp[k] in small: drop[idxs] = True
    stats["floater_clusters"] = len(small); stats["floaters"] = int(drop.sum()); keep &= ~drop
    stats["kept"] = int(keep.sum()); stats["removed_pct"] = round(100 * (1 - keep.sum() / n0), 2); stats["voxel"] = round(vox, 5)
    return keep, stats

if __name__ == "__main__":
    src = Path(sys.argv[1]); dst = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_name(src.stem + "_clean.ply")
    head, arr = read_ply(src); keep, st = clean(arr)
    if keep.sum() < 0.5 * len(arr):   # safety: never delete more than half the splats
        st["warning"] = "would remove more than 50%, output left identical to input"; keep[:] = True; st["kept"] = len(arr)
    write_ply(dst, head, arr[keep]); st["out"] = str(dst); print(json.dumps(st), flush=True)
