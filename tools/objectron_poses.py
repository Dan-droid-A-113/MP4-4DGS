"""Parse Objectron geometry.pbdata (length-prefixed ARFrame protobufs, schema a_r_capture_metadata.proto) with a tiny wire-format reader (no protobuf package).
Usage: python tools/objectron_poses.py <clip_dir>   -> writes <clip_dir>/ar_poses.json: per frame {t, T (4x4 row-major camera->world), K (3x3 row-major), w, h, tracking}
ARKit convention: camera looks down -Z with +Y up; transform is the camera-to-world pose (stated in the .proto comments; NOT verified against a render here)."""
import json, struct, sys
from pathlib import Path

def varint(b, i):
    r = s = 0
    while True:
        x = b[i]; i += 1; r |= (x & 0x7F) << s; s += 7
        if not x & 0x80: return r, i

def fields(b):
    i = 0; out = []
    while i < len(b):
        k, i = varint(b, i); f, w = k >> 3, k & 7
        if w == 0: v, i = varint(b, i)
        elif w == 1: v = b[i:i + 8]; i += 8
        elif w == 5: v = b[i:i + 4]; i += 4
        elif w == 2: n, i = varint(b, i); v = b[i:i + n]; i += n
        else: raise ValueError(f"wire type {w}")
        out.append((f, w, v))
    return out

def floats(v): return list(struct.unpack(f"<{len(v)//4}f", v))

def parse(path):
    b = open(path, "rb").read(); i = 0; frames = []
    while i + 4 <= len(b):
        L = struct.unpack("<I", b[i:i + 4])[0]; i += 4; msg = b[i:i + L]; i += L
        fr = {}
        for f, w, v in fields(msg):
            if f == 1 and w == 1: fr["t"] = struct.unpack("<d", v)[0]
            elif f == 4 and w == 2:
                for cf, cw, cv in fields(v):
                    if cf == 1: fr["tracking"] = cv
                    elif cf == 3 and cw == 2: fr["T"] = floats(cv)
                    elif cf == 5: fr["w"] = cv
                    elif cf == 6: fr["h"] = cv
                    elif cf == 7 and cw == 2: fr["K"] = floats(cv)
        frames.append(fr)
    return frames

if __name__ == "__main__":
    d = Path(sys.argv[1]); fr = parse(d / "geometry.pbdata")
    json.dump(fr, open(d / "ar_poses.json", "w"))
    ok = [f for f in fr if "T" in f and len(f["T"]) == 16]
    print(d.name, "frames", len(fr), "with pose", len(ok), "tracking states", sorted({f.get("tracking") for f in fr}), "res", fr[0].get("w"), fr[0].get("h"),
          "dt", round((fr[-1]["t"] - fr[0]["t"]) / max(len(fr) - 1, 1), 4), "K", [round(x, 1) for x in fr[0].get("K", [])])
