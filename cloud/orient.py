"""Stand a scan upright (numpy only).

COLMAP's axes are arbitrary: "up" in the model is roughly whichever way the first cameras were held, so a scan filmed while
looking down at a table comes out tilted by that much. Here the real up direction is worked out from the whole camera path and
the PLY is turned so that up is exactly -Y, the axis convention of 3DGS files (COLMAP's: x right, y down, z forward), which is
what the site's viewer and tools such as SuperSplat expect.

How up is found, in order of trust (measured on 23 real jobs, 12 of them against the phone's own gravity, see docs/DECISIONS.md):
  1. The ground: the largest flat surface in the 3D points, when every camera is on one side of it looking onto it and the camera path
     agrees that it is level (a wall is flat too).
  2. A phone's picture is normally kept level, so every camera's "right" axis lies in the horizontal plane. When the right axes
     really do lie in one plane, its normal is the vertical.
  3. If they do not (the phone was rolled while circling a small object) but the camera positions lie in a plane (a ring around
     the subject), that plane's normal is the vertical.
  4. Otherwise nothing is trustworthy and the file is left as it is.
Which end of that line is up: the ground's camera side; or, when the cameras clearly look along the line (filming down at something), the
end they came from. Both hold even if the phone saved the video upside down or sideways, which happens when filming starts with the
phone pointing at the floor. Only when they look level (a person, a room) do the cameras' own "up" axes decide.

Usage: python orient.py <colmap images.txt> <in.ply> [<in.ply> ...]     (each PLY is rewritten in place)"""
import json, sys
from pathlib import Path
import numpy as np

C0, C1 = 0.28209479177387814, 0.4886025119029199
C2 = (1.0925484305920792, -1.0925484305920792, 0.31539156525252005, -1.0925484305920792, 0.5462742152960396)
C3 = (-0.5900435899266435, 2.890611442640554, -0.4570457994644658, 0.3731763325901154, -0.4570457994644658, 1.445305721320277, -0.5900435899266435)
LOOK = 0.45                                     # mean camera direction against the vertical (sine, about 27 degrees) from which "looking down" decides the sign
TYPES = {"float": "<f4", "float32": "<f4", "double": "<f8", "uchar": "u1", "uint8": "u1", "int": "<i4", "uint": "<u4", "short": "<i2", "ushort": "<u2"}


def qvec2rot(q):
    w, x, y, z = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def read_cameras(images_txt):
    """Every registered image in a COLMAP images.txt -> (world-to-camera rotations [n,3,3], camera positions [n,3])."""
    lines = [l for l in Path(images_txt).read_text().splitlines() if l.strip() and not l.startswith("#")]
    Rs, C = [], []
    for l in lines[::2]:                       # every image takes two lines: pose, then its 2D points
        p = l.split()
        if len(p) >= 10:
            R = qvec2rot([float(v) for v in p[1:5]]); Rs.append(R); C.append(-R.T @ np.array([float(v) for v in p[5:8]]))
    return np.array(Rs), np.array(C)


def plane_of(axes):
    """Normal of the plane a bundle of directions fans out over, or None when it does not lie in one."""
    w, V = np.linalg.eigh(axes.T @ axes / len(axes))           # ascending eigenvalues
    return V[:, 0] if w[0] < 0.05 * w[2] and w[1] > max(8 * w[0], 0.005 * w[2]) else None


def ground(points, centres, ahead):
    """Normal of the largest flat surface among the 3D points when it can be the ground the subject stands on: it holds a good share of the
    points, every camera is on the same side of it, and on average they look onto it. Points towards the cameras; None when there is no such surface."""
    P, C = np.asarray(points, np.float64), np.asarray(centres, np.float64)
    if len(P) < 200: return None
    rng = np.random.default_rng(0); thr = 0.01 * np.linalg.norm(np.percentile(P, 90, 0) - np.percentile(P, 10, 0))
    T = P if len(P) <= 20000 else P[rng.choice(len(P), 20000, replace=False)]; best, m = 0, None
    for _ in range(800):
        s = T[rng.choice(len(T), 3, replace=False)]; n = np.cross(s[1] - s[0], s[2] - s[0]); ln = np.linalg.norm(n)
        if ln < 1e-12: continue
        k = np.abs((T - s[0]) @ (n / ln)) < thr
        if k.sum() > best: best, m = int(k.sum()), k
    if best < 0.2 * len(T): return None
    F = T[m]; mid = F.mean(0); n = np.linalg.svd(F - mid, full_matrices=False)[2][2]; h = (C - mid) @ n
    if np.median(h) < 0: n, h = -n, -h
    return n if (h > 0).mean() > 0.95 and ahead @ n < -0.3 else None


def find_up(Rs, centres=None, points=None):
    """Unit up vector in world axes, and how it was found ("ground", "level", "sideways" or "ring"). Raises ValueError when there is no clear answer."""
    Rs = np.asarray(Rs, np.float64)
    if len(Rs) < 8: raise ValueError("too few cameras to find the up direction")
    right, up, ahead = Rs[:, 0, :], -Rs[:, 1, :], Rs[:, 2, :].mean(0)   # rows of R are the camera's x (right), y (down), z (forward) axes in world axes
    mean_up = up.mean(0); lines = {}
    if (n := plane_of(right)) is not None: lines["level"] = n    # the right axes fan out over the horizontal plane
    if (n := plane_of(up)) is not None: lines["sideways"] = n    # so do the "up" axes of a video saved a quarter turn off
    if centres is not None:
        c = np.asarray(centres, np.float64); wc, Vc = np.linalg.eigh(np.cov((c - c.mean(0)).T))
        if wc[0] < 0.1 * wc[2] and wc[1] > max(4 * wc[0], 0.05 * wc[2]): lines["ring"] = Vc[:, 0]              # the cameras sit on a ring
    # the ground itself is the best level there is, but a wall is flat too: the cameras have to back it up
    g = ground(points, centres, ahead) if points is not None and centres is not None else None
    hints = [*lines.values()] + ([mean_up / np.linalg.norm(mean_up)] if np.linalg.norm(mean_up) > 0.15 else [])
    if g is not None and any(abs(g @ h) > 0.82 for h in hints): return g, "ground"
    how = next((k for k in ("level", "ring") if k in lines), None)
    if how is None and "sideways" in lines and abs(ahead @ lines["sideways"]) > LOOK: how = "sideways"
    if how is None: raise ValueError("the phone was turned too freely to tell which way is up")
    n = lines[how]; look = float(ahead @ n)
    if abs(look) > LOOK: return (-n if look > 0 else n), how     # filmed looking down at the subject: up is behind the camera's gaze, however the phone was held
    if np.linalg.norm(mean_up) < 0.15: raise ValueError("the cameras do not agree on an up direction")
    if n @ mean_up < 0: n = -n
    if n @ mean_up / np.linalg.norm(mean_up) < 0.25: raise ValueError("the camera path and the cameras' own up disagree")
    return n, how


def rot_between(a, b):
    """Smallest rotation matrix taking unit vector a to unit vector b."""
    v, c = np.cross(a, b), float(a @ b)
    if c < -1 + 1e-9:                           # opposite: half a turn about any axis perpendicular to a
        ax = np.cross(a, [1.0, 0, 0]); ax = ax if np.linalg.norm(ax) > 1e-6 else np.cross(a, [0, 1.0, 0]); ax /= np.linalg.norm(ax)
        return 2 * np.outer(ax, ax) - np.eye(3)
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K / (1 + c)


def levelling(Rs, centres=None, points=None):
    """Rotation that puts the scene's up on -Y, with the tilt it removes in degrees."""
    up, how = find_up(Rs, centres, points)
    target = np.array([0.0, -1.0, 0.0])
    return rot_between(up, target), {"up_before": [round(float(x), 4) for x in up], "tilt_deg": round(float(np.degrees(np.arccos(np.clip(up @ target, -1, 1)))), 1), "method": how}


def sh_basis(d):
    """Real spherical harmonics up to degree 3 at unit directions d [n,3] -> [n,16], in the order and with the signs 3DGS uses."""
    x, y, z = d[:, 0], d[:, 1], d[:, 2]; xx, yy, zz, xy, yz, xz = x * x, y * y, z * z, x * y, y * z, x * z
    return np.stack([np.full_like(x, C0), -C1 * y, C1 * z, -C1 * x,
                     C2[0] * xy, C2[1] * yz, C2[2] * (2 * zz - xx - yy), C2[3] * xz, C2[4] * (xx - yy),
                     C3[0] * y * (3 * xx - yy), C3[1] * xy * z, C3[2] * y * (4 * zz - xx - yy), C3[3] * z * (2 * zz - 3 * xx - 3 * yy),
                     C3[4] * x * (4 * zz - xx - yy), C3[5] * z * (xx - yy), C3[6] * x * (xx - 3 * yy)], 1)


def sh_rotation(R, degree):
    """One matrix per band l = 1..degree that turns a splat's coefficients when the scene is rotated by R.
    A band is closed under rotation, so the matrix is fixed exactly by matching the colour in a set of directions."""
    rng = np.random.default_rng(7); d = rng.normal(size=(200, 3)); d /= np.linalg.norm(d, axis=1, keepdims=True)
    A, B = sh_basis(d), sh_basis(d @ R)         # colour seen from d after the turn = colour seen from R^T d before it
    out = []
    for l in range(1, degree + 1):
        s = slice(l * l, (l + 1) * (l + 1))
        out.append(np.linalg.lstsq(A[:, s], B[:, s], rcond=None)[0])
    return out


def read_ply(p):
    raw = Path(p).read_bytes(); end = raw.index(b"end_header\n") + len(b"end_header\n")
    text = raw[:end].decode("latin-1"); head = text.splitlines(); props, n, in_v = [], 0, False
    if "binary_little_endian" not in text: raise ValueError("only binary little-endian PLY files are supported")
    for l in head:
        w = l.split()
        if w[:1] == ["element"]: in_v = w[1] == "vertex"; n = int(w[2]) if in_v else n
        elif w[:1] == ["property"] and in_v: props.append((w[2], TYPES[w[1]]))
    return raw[:end], np.frombuffer(raw, dtype=np.dtype(props), count=n, offset=end).copy()


def rotate_splats(arr, R):
    """Rotate a 3DGS vertex array in place: positions, normals, splat orientations and view-dependent colour."""
    R = np.asarray(R, np.float64); names = arr.dtype.names
    for keys in (("x", "y", "z"), ("nx", "ny", "nz")):
        if all(k in names for k in keys):
            v = np.stack([arr[k] for k in keys], 1).astype(np.float64) @ R.T
            for i, k in enumerate(keys): arr[k] = v[:, i]
    if all(f"rot_{i}" in names for i in range(4)):               # stored w, x, y, z; the new orientation is R times the old one
        q = np.stack([arr[f"rot_{i}"] for i in range(4)], 1).astype(np.float64)
        t = np.trace(R); w = np.sqrt(max(0.0, 1 + t)) / 2
        if w > 1e-6: r = np.array([w, (R[2, 1] - R[1, 2]) / (4 * w), (R[0, 2] - R[2, 0]) / (4 * w), (R[1, 0] - R[0, 1]) / (4 * w)])
        else:                                                    # half turn: the axis is the eigenvector with eigenvalue 1
            ev, V = np.linalg.eigh((R + R.T) / 2); ax = V[:, -1]; r = np.array([0.0, *ax])
        w1, x1, y1, z1 = r; w2, x2, y2, z2 = q.T
        out = np.stack([w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2], 1)
        for i in range(4): arr[f"rot_{i}"] = out[:, i]
    rest = sorted((k for k in names if k.startswith("f_rest_")), key=lambda k: int(k[7:]))
    if rest:                                                     # stored channel by channel: all red coefficients, then green, then blue
        K = len(rest) // 3; degree = int(round(np.sqrt(K + 1))) - 1
        if (degree + 1) ** 2 - 1 != K or degree > 3: raise ValueError(f"unexpected number of colour coefficients ({len(rest)})")
        f = np.stack([arr[k] for k in rest], 1).astype(np.float64).reshape(len(arr), 3, K)
        for l, D in enumerate(sh_rotation(R, degree), start=1):
            s = slice(l * l - 1, (l + 1) * (l + 1) - 1)
            f[:, :, s] = f[:, :, s] @ D.T
        f = f.reshape(len(arr), -1)
        for i, k in enumerate(rest): arr[k] = f[:, i]
    return arr


def start_view(images_txt, R):
    """Where a viewer should open the scan: a place the camera really stood, looking at what it filmed, because a scan is only sharp from
    about where it was filmed. -> {"eye": [3], "at": [3]} in the levelled axes, or None. The camera chosen is the one that sees most points."""
    xyz = {}
    for l in open(Path(images_txt).with_name("points3D.txt")):
        p = l.split()
        if len(p) >= 8 and not l.startswith("#"): xyz[p[0]] = [float(v) for v in p[1:4]]
    lines = [l for l in Path(images_txt).read_text().splitlines() if not l.startswith("#")]; best = None
    for i in range(0, len(lines) - 1, 2):
        ids = [j for j in set(lines[i + 1].split()[2::3]) if j in xyz]
        if best is None or len(ids) > len(best[1]): best = (i, ids)
    if best is None or len(best[1]) < 20: return None
    p = [float(v) for v in lines[best[0]].split()[1:8]]; Rc = qvec2rot(p[:4]); eye = -Rc.T @ np.array(p[4:]); fwd = Rc[2]
    far = float(np.median((np.array([xyz[j] for j in best[1]]) - eye) @ fwd))
    if not far > 0: return None
    # the point all cameras look at, when there is one (walking round a subject); else half way to what this camera sees (a room)
    Rs, C = read_cameras(images_txt); F = Rs[:, 2]; P = np.eye(3)[None] - F[:, :, None] * F[:, None, :]
    A, b = P.sum(0), (P @ C[:, :, None]).sum(0)[:, 0]; d = 0.5 * far
    if np.linalg.cond(A) < 1e4:
        q = np.linalg.solve(A, b); t = float((q - eye) @ fwd)
        if (((q - C) * F).sum(1) > 0).mean() > 0.8 and 0.2 * far < t < 1.5 * far: d = t
    R = np.asarray(R); return {"eye": [round(float(v), 4) for v in R @ eye], "at": [round(float(v), 4) for v in R @ (eye + d * fwd)]}


def read_points(images_txt):
    """The 3D points COLMAP found, [n,3], from the points3D.txt next to images.txt. None when there is no such file."""
    p = Path(images_txt).with_name("points3D.txt")
    return np.array([[float(v) for v in l.split(None, 4)[1:4]] for l in p.read_text().splitlines() if l.strip() and not l.startswith("#")]) if p.exists() else None


def level_files(images_txt, plys):
    """Turn every PLY upright with the same rotation. Returns what was done; raises without touching a file if up cannot be found."""
    R, info = levelling(*read_cameras(images_txt), read_points(images_txt))
    done = []
    for p in plys:
        head, arr = read_ply(p); rotate_splats(arr, R)
        tmp = Path(str(p) + ".tmp"); tmp.write_bytes(head + arr.tobytes()); tmp.replace(p); done.append(Path(p).name)
    info.update(files=done, rotation=[[round(float(v), 6) for v in row] for row in R])
    try: info["view"] = start_view(images_txt, R)
    except Exception as e: info["view"] = None; print("no start view:", str(e)[:200], file=sys.stderr)  # noqa  (a nicety: the files are already upright)
    return info


if __name__ == "__main__":
    print(json.dumps(level_files(sys.argv[1], sys.argv[2:])))
