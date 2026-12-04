"""Writes web/schema.json for the hosted app from the laptop app's option list (ui/majja3d/server.py SCHEMA),
leaving out options that mean nothing on a cloud GPU. Run after changing SCHEMA:  python cloud/make_web_schema.py"""
import json, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ui" / "majja3d"))
import server  # noqa: E402  (only reads its constants)

# not offered on the hosted app: laptop-only (COLMAP exe, Brush flags, CPU switch) or run control that would leave a scan without a 3D file
HIDDEN = {"sfm", "no_gpu", "feature_type", "brush_args", "from_stage", "stop_after", "name"}
FORCED = {"rgb_arm": True}   # the hosted app always trains the rgb version (shown as "RGB")
ALLOWED_FLAGS = sorted({f["flag"] for s in server.SCHEMA for f in s["fields"] if f["key"] not in HIDDEN})

def schema():
    secs = []
    for s in server.SCHEMA:
        fields = [dict(f) for f in s["fields"] if f["key"] not in HIDDEN]
        for f in fields:
            if f["key"] in FORCED:
                f["default"] = FORCED[f["key"]]; f["locked"] = True
        if fields:
            secs.append({**s, "fields": fields})
    return {"sections": secs, "stages": [{"id": st, "label": server.STAGE_INFO[st][0], "info": server.STAGE_INFO[st][1]} for st in server.STAGES]}

if __name__ == "__main__":
    out = ROOT / "web" / "schema.json"
    out.write_text(json.dumps(schema(), indent=1), encoding="utf-8"); print("wrote", out)
