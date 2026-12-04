import json, hashlib, base64, sys
from pathlib import Path
root = Path(__file__).resolve().parents[1] / "data" / "objectron"
man = json.load(open(root / "manifest.json")); ok = 0
for m in man:
    p = root / m["local"]
    if not p.exists(): print("MISSING", m["local"]); continue
    h = hashlib.md5(p.read_bytes()).digest(); good = base64.b64encode(h).decode() == m["md5_b64"] and p.stat().st_size == m["size"]
    print("OK" if good else "BAD", m["local"]); ok += good
print(f"{ok}/{len(man)} verified")
