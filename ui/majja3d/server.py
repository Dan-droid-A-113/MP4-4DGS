#!/usr/bin/env python3
"""majja3d: a local web UI for the 3DGS pipeline (tools/pipeline.py).

Start it with MAJJA3D.bat, or:  gs-env\\Scripts\\python.exe ui\\majja3d\\server.py
It only listens on 127.0.0.1, uses the Python standard library only, and builds the pipeline command from a fixed
whitelist of options (SCHEMA below), so the page can never run arbitrary commands.
"""
import argparse, hmac, json, os, re, secrets, socket, subprocess, sys, threading, time, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]                      # ck-3dgs-work
IS_WIN = os.name == "nt"
GS_PY = ROOT / "gs-env" / "Scripts" / "python.exe"
PY = str(GS_PY) if GS_PY.exists() else sys.executable
PIPELINE = ROOT / "tools" / "pipeline.py"
UPLOADS = ROOT / "data" / "uploads"
LOGS = ROOT / "jobs" / "_ui"
VIDEO_EXT = {".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm"}
FILE_EXT = {".jpg", ".jpeg", ".png", ".md", ".json", ".txt", ".csv"}
MAX_UPLOAD = 8 * 1024 ** 3
LOCK = threading.Lock()
RUN = None                                    # the one active or last run
LAN = {"on": False, "pin": None, "token": None, "url": None, "fails": 0, "locked_until": 0.0}
PIN_PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>majja3d</title>
<style>body{margin:0;background:#000;color:#ededed;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;display:grid;place-items:center;min-height:100vh}
main{width:min(340px,86vw)}h1{font-size:22px;letter-spacing:-.03em;margin:0 0 6px}p{color:#a1a1a1;margin:0 0 18px}
input{width:100%;height:44px;border-radius:6px;border:1px solid #333;background:#000;color:#ededed;font:20px ui-monospace,monospace;letter-spacing:.3em;text-align:center;outline:none}
input:focus{border-color:#888}button{margin-top:12px;width:100%;height:44px;border-radius:6px;border:0;background:#ededed;color:#0a0a0a;font:500 15px system-ui;cursor:pointer}
#e{color:#ff6166;font-size:13px;margin-top:10px;min-height:18px}</style>
<main><h1>majja3d</h1><p>Enter the PIN shown on the laptop.</p>
<input id=p inputmode=numeric autocomplete=off maxlength=6 placeholder="------" autofocus><button id=b>Continue</button><div id=e></div></main>
<script>async function go(){const r=await fetch('/auth',{method:'POST',headers:{'X-Majja':'1','Content-Type':'application/json'},body:JSON.stringify({pin:document.getElementById('p').value})});
const j=await r.json().catch(()=>({}));if(j.ok)location.reload();else document.getElementById('e').textContent=j.error||'Wrong PIN';}
document.getElementById('b').onclick=go;document.getElementById('p').addEventListener('keydown',e=>{if(e.key==='Enter')go()});</script>"""


def lan_ip():
    """The address other devices on this network would use (no traffic is sent)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.connect(("10.255.255.255", 1))
            return sk.getsockname()[0]
    except OSError:
        return None

STAGES = ["extract", "preflight", "poses", "hints", "matte", "alpha", "dataset", "train", "clean", "report"]
STAGE_INFO = {
    "extract": ("Extract frames", "Decodes the video and keeps the sharpest frames (about 1% of run time)."),
    "preflight": ("Pre-flight check", "Scores blur, overlap, parallax, texture and exposure and warns before the slow stages (about 1%)."),
    "poses": ("Camera poses", "COLMAP finds where the camera was for every frame. Usually the slowest stage (about 40% of run time)."),
    "hints": ("Subject hints", "Finds the object in each frame (Mask R-CNN or Grounding DINO + SAM2) so the matte knows what to keep (about 6%)."),
    "matte": ("Video matting", "CorridorKey turns the hints into a soft alpha matte for every frame (about 17%)."),
    "alpha": ("Alpha frames", "Converts the matte to 16-bit PNG and checks it (about 2%)."),
    "dataset": ("Build dataset", "Packs frames, mattes and poses into the Brush training set and picks held-out views (about 2%)."),
    "train": ("Train splats", "Brush trains the alpha-aware 3D Gaussian splat, and an rgb baseline if enabled (about 27%)."),
    "clean": ("Clean splats", "Conservative removal of floaters; the original file is kept (about 1%)."),
    "report": ("Report", "Renders held-out views, computes PSNR/SSIM and writes montage + summary (about 1%)."),
}


def F(key, label, typ, flag, default, what, effect="", evidence="", **kw):
    d = {"key": key, "label": label, "type": typ, "flag": flag, "default": default,
         "help": {"what": what, "effect": effect, "evidence": evidence}}
    d.update(kw)
    return d


SCHEMA = [
    {"id": "quality", "title": "Quality", "desc": "How much work to do: frames, training length and splat budget.", "open": True, "fields": [
        F("quality", "Preset", "select", "--quality", "balanced",
          "Bundles three numbers: frames kept, Brush training steps and the splat cap. fast = 150 frames, 7,000 steps, 300k splats. balanced = 400, 15,000, 400k. high = 400, 30,000, 600k.",
          "Higher presets look sharper but take much longer and use more disk.",
          "Our 150-frame, 7,000-step runs took about 12-15 min each on the RTX 3050 (E-012); the balanced Horse run took 64.7 min (E-006).",
          options=["fast", "balanced", "high"]),
        F("frames", "Frames", "number", "--frames", None, "Overrides how many frames are kept from the video. Leave empty to use the preset.",
          "More frames give COLMAP more overlap to work with, but matching and training cost grow with the count.",
          "On the hard clip A, 250 frames registered 239 poses but 150 frames only 64 (E-009), so more frames can rescue weak overlap.",
          int=True, min=20, max=1000, placeholder="preset"),
        F("steps", "Training steps", "number", "--steps", None, "Overrides how many Brush optimisation steps to run. Leave empty to use the preset.",
          "More steps refine detail until the gains flatten; time grows linearly.",
          "7,000 steps were used for the Objectron clips (E-011) and 15,000 for Horse (E-006).",
          int=True, min=500, max=100000, placeholder="preset"),
        F("max_splats", "Max splats", "number", "--max-splats", None, "Asks Brush to cap the number of Gaussians. Leave empty to use the preset.",
          "A lower cap would save memory and file size.",
          "Brush v0.3.0 did not enforce this cap in our tests (E-007), so splat counts came from its own growth rules.",
          int=True, min=10000, max=5000000, placeholder="preset"),
        F("train_res", "Training resolution", "number", "--train-res", 720, "Short side, in pixels, of the images Brush trains on.",
          "Higher is sharper but uses more GPU memory and time.",
          "The 4 GB laptop peaked at 3.6-3.8 GB of VRAM at 720 (E-011), so going higher risks running out of memory.",
          int=True, min=256, max=2160),
        F("quick", "Smoke test", "toggle", "--quick", False, "Runs 120 frames and 3,000 steps to check that everything works.",
          "Fast, but the result is not meant to look good."),
    ]},
    {"id": "subject", "title": "Subject", "desc": "What to cut out of the video.", "open": True, "fields": [
        F("target", "Target", "text", "--target", "auto", "What to cut out: auto (the most prominent non-person COCO object), a COCO class such as cup or laptop, or any text like red mug.",
          "Text outside the 80 COCO classes (for example shoe) switches to the Grounding DINO + SAM2 engine, which downloads about 0.9 GB once.",
          "shoe, bottle, book and laptop were all cut out this way in E-011.", placeholder="auto"),
        F("hint_engine", "Hint engine", "select", "--hint-engine", "auto", "Which detector finds the object: Mask R-CNN (COCO classes only) or Grounding DINO + SAM2 (any text).",
          "auto picks Mask R-CNN for auto/COCO and Grounding DINO for other text. Mask R-CNN is faster; Grounding DINO handles any word.",
          options=["auto", "rcnn", "dino"]),
        F("instances", "Instances", "select", "--instances", "best", "Text hints only. best keeps one detection per frame. all merges every detection in the frame.",
          "Use all when the subject is a pair or a set (two shoes, three cups). With best the mask can flip between objects from frame to frame.",
          "On a pair of sandals, best gave -5.3 dB (alpha minus rgb core PSNR) and all gave -1.4 dB (E-011, E-012).",
          options=["best", "all"]),
        F("min_detect", "Minimum detection rate", "number", "--min-detect", 0.6, "Stops the run if the target is found in fewer than this fraction of frames.",
          "Raise it to be strict about bad hints; lower it to push through a hard clip.",
          "The book clip detected 83% of frames and still had 18 bad mattes (E-011), so a high rate does not guarantee clean masks.",
          min=0.05, max=1, step=0.05),
    ]},
    {"id": "poses", "title": "Camera poses", "desc": "COLMAP settings. The defaults worked on every clip we tried.", "open": False, "fields": [
        F("select", "Keyframe selection", "select", "--select", "uniform", "How frames are chosen. uniform takes the sharpest of every 2 frames. adaptive spreads frames evenly in measured camera motion.",
          "adaptive can help long clips with uneven speed, but it registered worse on the hard clip.",
          "Hard clip A at 250 frames: uniform registered 239/250, adaptive 141/226 (E-009).", options=["uniform", "adaptive"]),
        F("sfm", "Backend", "select", "--sfm", "auto", "Which COLMAP to use: the 4.x CUDA exe (GPU) or pycolmap (CPU). auto uses the exe if it is installed.",
          "The GPU exe is much faster; pycolmap is the fallback.",
          "On 120 frames the pose stage went from 684 s (CPU) to about 275 s (GPU) end to end (E-008).", options=["auto", "exe", "pycolmap"]),
        F("mapper", "Mapper", "select", "--mapper", "auto", "How COLMAP builds the model. global is fast; incremental is slower but more forgiving.",
          "auto tries global first and falls back to incremental if fewer than 90% of frames register.",
          "Hard clip A: the global mapper got 71-111 frames where incremental got 239 (E-009).", options=["auto", "global", "incremental"]),
        F("matcher", "Matcher", "select", "--matcher", "auto", "Which image pairs to match. seq matches neighbours in the video; exh matches every pair.",
          "auto tries seq with a window of 10, then 30, then exhaustive (up to 200 frames).",
          "GPU exhaustive matching of 250 frames took 17 s (E-009).", options=["auto", "seq", "exh"]),
        F("feature_type", "Features", "select", "--feature-type", "sift", "Keypoint type. sift is the classic detector; aliked is a learned one.",
          "aliked needs an ONNX CUDA library that is missing on this laptop.",
          "ALIKED failed to run here (E-008); keep sift.", options=["sift", "aliked"]),
        F("features", "Max features per image", "number", "--features", None, "Upper limit on SIFT keypoints per frame. Leave empty for the COLMAP default.",
          "Fewer features speed up matching but can lose weak textures.", int=True, min=500, max=32000, placeholder="default"),
        F("overlap", "Sequential window", "number", "--overlap", 10, "How many neighbouring frames each frame is matched against in seq mode.",
          "A wider window helps if the camera moves back and forth, at a higher cost.", int=True, min=2, max=60),
        F("no_gpu", "Force CPU", "toggle", "--no-gpu", False, "Runs COLMAP feature extraction and matching on the CPU.",
          "Slower. Only useful if the GPU is busy or misbehaving."),
    ]},
    {"id": "matte", "title": "Matte and despill", "desc": "How CorridorKey builds the alpha matte from the hints.", "open": True, "fields": [
        F("hint_quality", "Hint trust", "number", "--hint-quality", 0.75, "How much CorridorKey trusts the subject hints: 0 ignores them, 1 copies them.",
          "Lower values let CorridorKey draw its own edges; higher values stick to the hint shape. If the hints are good, higher is safer.",
          "0.75 has been fixed since pipeline v1. No experiment of ours compares other values yet.", min=0, max=1, step=0.05),
        F("matte_scale", "Matte scale", "number", "--matte-scale", 1.0, "Scales frames before CorridorKey runs. 1.0 is native resolution.",
          "Below 1.0 would be faster and use less memory but gives softer mattes.",
          "Not tested below 1.0 in our runs; the matte stage peaked at 15.5 of 16 GB of machine RAM at 1.0 (E-008).", min=0.25, max=1, step=0.05),
        F("despill", "Despill strength", "number", "--despill", 0.5, "Removes colour bleed from the background on the edges of CorridorKey's foreground colour output (0 none, 1 full).",
          "No effect on the splat today. This pipeline asks CorridorKey for alpha only and trains on the original photo times the matte, so despill never touches what Brush sees. It is passed through to CorridorKey and is part of the matte cache key, ready for when the pipeline trains on CorridorKey's foreground colours (not built yet).",
          "Never compared in our runs.", min=0, max=1, step=0.05, badge="no effect yet"),
        F("keep_bad", "Keep bad mattes", "toggle", "--keep-bad", False, "By default, frames whose matte fails the check are left out of training. This keeps them.",
          "Keeping them gives more views but can teach the splat wrong silhouettes.",
          "Book and laptop clips had 18 and 15 flagged frames (E-011)."),
    ]},
    {"id": "training", "title": "Splat training", "desc": "Brush options and the comparison baseline.", "open": False, "fields": [
        F("rgb_arm", "Train rgb baseline", "toggle", "--rgb-arm", False, "Also trains an unmasked rgb model at the same splat budget and reports the PSNR difference.",
          "Adds about as much training time again, but it is the only way to know whether the alpha model is actually better.",
          "Alpha minus rgb core PSNR was within about 0.6 dB rerun noise on 3 of 5 clips (E-011, E-012)."),
        F("crop", "Crop to subject", "select", "--crop", "off", "auto crops all frames to the matte bounding box (with corrected intrinsics) so the object gets more pixels.",
          "Only applied when it gives at least 1.25x more pixels on the subject.",
          "Never triggered on Horse or the Objectron clips (gain 1.0x), so the crop path is untested where it applies.", options=["off", "auto"]),
        F("brush_args", "Extra Brush flags", "text", "--brush-args", "", "Passed straight to brush_app.exe for both arms, for example --growth-grad-threshold 5e-4.",
          "See brush_app.exe --help. A typo here makes training fail.",
          "--growth-grad-threshold 2e-4 to 1e-3 gave about 11% fewer splats with no measurable loss; --match-alpha-weight 0.1 (default) beat 0.5/1/2 (E-007).",
          placeholder="--match-alpha-weight 0.1"),
        F("no_clean", "Skip cleanup", "toggle", "--no-clean", False, "Skips the floater cleanup stage.", "The raw model is always kept either way."),
    ]},
    {"id": "eval", "title": "Evaluation", "desc": "How held-out views are chosen for the report.", "open": False, "fields": [
        F("eval", "Mode", "select", "--eval", "standard", "standard holds out every Nth frame. strict also leaves a gap of frames around each held-out view so it is not a neighbour of a training view.",
          "Strict scores are lower and more honest.",
          "Standard is about 2.3-2.5 dB more optimistic in core PSNR than strict (E-008).", options=["standard", "strict"]),
        F("eval_gap", "Strict gap", "number", "--eval-gap", 2, "Frames excluded on each side of a held-out view in strict mode.",
          "Larger gaps are stricter but leave fewer training views.", int=True, min=1, max=10),
    ]},
    {"id": "run", "title": "Run control", "desc": "Name the job, or run only part of the pipeline.", "open": False, "fields": [
        F("from_stage", "Start from stage", "select", "--from", "", "Rerun starting at this stage and redo everything after it. Empty means each stage is skipped if its inputs have not changed.",
          "Use it after changing a setting or fixing masks by hand.", options=[""] + STAGES),
        F("stop_after", "Stop after stage", "select", "--stop-after", "", "Stops once this stage finishes. You can also click a stage in the track above.",
          "Stopping after hints lets you check the masks (jobs/<name>/reports/hint_sheet.jpg) before the slow stages.", options=[""] + STAGES),
        F("force", "Continue past a failed pre-flight", "toggle", "--force", False, "Runs even if the pre-flight check says the video is unlikely to reconstruct.",
          "Expect poor or failed poses on a flagged clip."),
        F("name", "Job name", "text", "--name", "", "Folder name for jobs/ and results/. Empty uses the video file name.",
          "Lets you run the same video twice with different settings side by side.", placeholder="video name"),
    ]},
]
FIELDS = {f["key"]: f for s in SCHEMA for f in s["fields"]}


class BadRequest(Exception):
    pass


def build_flags(values):
    flags = []
    for sec in SCHEMA:
        for f in sec["fields"]:
            k = f["key"]
            if k not in values:
                continue
            v = values[k]
            if f["type"] == "toggle":
                if v is True:
                    flags.append(f["flag"])
                elif v not in (False, None):
                    raise BadRequest(f"{f['label']}: expected on/off")
                continue
            if v is None or v == "":
                continue
            if f["type"] == "select":
                if str(v) not in f["options"]:
                    raise BadRequest(f"{f['label']}: '{v}' is not one of {f['options']}")
                if str(v) == str(f["default"]):
                    continue
                flags.append(f"{f['flag']}={v}")
            elif f["type"] == "number":
                try:
                    n = int(v) if f.get("int") else float(v)
                except (TypeError, ValueError):
                    raise BadRequest(f"{f['label']}: '{v}' is not a number")
                if "min" in f and n < f["min"] or "max" in f and n > f["max"]:
                    raise BadRequest(f"{f['label']}: must be between {f.get('min')} and {f.get('max')}")
                if f["default"] is not None and n == f["default"]:
                    continue
                flags.append(f"{f['flag']}={n}")
            elif f["type"] == "text":
                v = str(v).strip()
                if not v or v == str(f["default"]):
                    continue
                if "\n" in v or "\r" in v or len(v) > 300:
                    raise BadRequest(f"{f['label']}: one line, at most 300 characters")
                flags.append(f"{f['flag']}={v}")
    if "from_stage" in values and "stop_after" in values and values["from_stage"] and values["stop_after"]:
        if STAGES.index(values["from_stage"]) > STAGES.index(values["stop_after"]):
            raise BadRequest("Start from stage comes after Stop after stage")
    return flags


def resolve_video(p):
    """A video must be an uploaded file (by name) or an existing video file on this computer."""
    s = str(p).strip().strip('"')
    if not s:
        raise BadRequest("empty video path")
    c = Path(s)
    if not c.is_absolute():
        c = UPLOADS / c.name
    c = c.resolve()
    if c.suffix.lower() not in VIDEO_EXT:
        raise BadRequest(f"{c.name}: not a video file ({', '.join(sorted(VIDEO_EXT))})")
    if not c.is_file():
        raise BadRequest(f"{c}: file not found")
    return c


def build_command(values, videos):
    vids = [resolve_video(v) for v in videos]
    flags = build_flags(values or {})
    argv = [PY, str(PIPELINE), *map(str, vids), *flags, "--no-open"]
    show = [("python" if i == 0 else a) for i, a in enumerate(argv)]
    show[1] = "tools\\pipeline.py" if IS_WIN else "tools/pipeline.py"
    if not vids:
        show.insert(2, "<video>")
    cmd = subprocess.list2cmdline(show) if IS_WIN else " ".join(f'"{a}"' if " " in a else a for a in show)
    return argv, cmd, vids


# ---------------------------------------------------------------- runs
def _kill_tree(proc):
    if IS_WIN:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
    else:
        proc.terminate()


def start_run(argv, cmd, vids, ignore_flag=False):
    global RUN
    with LOCK:
        if RUN and RUN["proc"].poll() is None:
            raise BadRequest("busy: a run is already in progress")
        flag = ROOT / "out" / "_run.flag"
        if flag.exists() and not ignore_flag:
            age = time.time() - flag.stat().st_mtime
            raise BadRequest(f"flag: another pipeline run seems active (out\\_run.flag, {int(age // 60)} min old). Wait for it, or run anyway if it is stale.")
        LOGS.mkdir(parents=True, exist_ok=True)
        rid = time.strftime("%Y%m%d-%H%M%S")
        logp = LOGS / f"run-{rid}.log"
        lf = open(logp, "ab")
        lf.write((time.strftime("[%H:%M:%S] ") + "majja3d: " + cmd + "\n").encode("utf-8", "replace")); lf.flush()
        env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1")
        kw = {}
        if IS_WIN:
            kw["creationflags"] = 0x00000200 | 0x08000000      # new process group + no console window
        proc = subprocess.Popen(argv, cwd=str(ROOT), stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT, env=env, **kw)
        (ROOT / "out").mkdir(exist_ok=True)
        flag.write_text("running", encoding="ascii")
        ka = ROOT / "tools" / "keep_awake.ps1"
        if IS_WIN and ka.exists():
            try:
                subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ka), "-Flag", str(flag)],
                                 creationflags=0x08000000)
            except OSError:
                pass
        RUN = rr = {"id": rid, "proc": proc, "log": logp, "cmd": cmd, "videos": [v.name for v in vids], "started": time.time(), "stopped": False}

        def watch():
            proc.wait()
            rr["ended"] = time.time()
            lf.close()
            try:
                flag.unlink()
            except OSError:
                pass
        threading.Thread(target=watch, daemon=True).start()
        return rid


def run_info():
    r = RUN
    if not r:
        return None
    rc = r["proc"].poll()
    return {"id": r["id"], "cmd": r["cmd"], "videos": r["videos"], "running": rc is None, "exit_code": rc, "stopped": r["stopped"],
            "elapsed_s": round((time.time() if rc is None else r.get("ended", time.time())) - r["started"])}


def read_json(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def job_summary(d, active_slug):
    slug = d.name
    cfg = read_json(d / "config.json") or {}
    stt = read_json(d / "status.json") or {}
    rep = read_json(d / "report.json")
    res = ROOT / "results" / slug
    plys = sorted(p.name for p in res.glob("*.ply")) if res.is_dir() else []
    ps = (rep or {}).get("psnr", {})
    status = "running" if slug == active_slug else ("done" if rep else ("partial" if stt else "new"))
    return {"slug": slug, "status": status, "stage": stt.get("stage"), "index": stt.get("index"), "of": stt.get("of"),
            "elapsed_s": stt.get("elapsed_s"), "eta_s": stt.get("eta_s"), "target": cfg.get("target"), "quality": cfg.get("quality"),
            "frames": cfg.get("frames"), "steps": cfg.get("steps"), "eval": cfg.get("eval"),
            "core_alpha": ps.get("alpha_core_dB"), "core_rgb": ps.get("rgb_core_dB"), "ssim_alpha": (rep or {}).get("ssim", {}).get("alpha_on_black"),
            "has_montage": (res / "montage.jpg").is_file(), "has_hints": (d / "reports" / "hint_sheet.jpg").is_file(), "plys": plys,
            "mtime": max([p.stat().st_mtime for p in (d / "status.json", d / "state.json", d / "config.json") if p.exists()] or [0]),
            "result_dir": str(res)}


def active_job():
    """Slug of the job being processed, read from the last '=== job <slug>:' line in the run log."""
    r = RUN
    if not r or r["proc"].poll() is not None:
        return None
    try:
        txt = r["log"].read_bytes()[-200000:].decode("utf-8", "replace")
    except OSError:
        return None
    m = re.findall(r"=== job (\S+?):", txt)
    return m[-1] if m else None


def list_jobs():
    jd = ROOT / "jobs"
    out = []
    if jd.is_dir():
        act = active_job()
        for d in jd.iterdir():
            if d.is_dir() and not d.name.startswith("_") and (d / "config.json").exists():
                out.append(job_summary(d, act))
    out.sort(key=lambda j: -j["mtime"])
    return out[:60]


def safe_file(rel):
    p = (ROOT / unquote(rel)).resolve()
    ok = False
    for base in (ROOT / "results", ROOT / "jobs"):
        try:
            p.relative_to(base.resolve()); ok = True
        except ValueError:
            pass
    if not ok or p.suffix.lower() not in FILE_EXT or not p.is_file():
        return None
    if p.parts and "_ui" in p.parts:
        return None
    return p


def safe_ply(slug, name):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", slug or "") or not re.fullmatch(r"[A-Za-z0-9_.-]+\.ply", name or ""):
        return None
    p = ROOT / "results" / slug / name
    return p if p.is_file() else None


# ---------------------------------------------------------------- cloud runs (Kaggle)
KR = ROOT / "cloud" / "kaggle_run.py"
CLOUD = {"runs": {}}
CLOUD_FILE = LOGS / "cloud.json"
CLOUD_DROP = ("--brush-args", "--sfm", "--no-gpu", "--feature-type", "--from", "--redo", "--stop-after")   # mean nothing on Kaggle
ACTIVE_PHASES = ("uploading", "queued", "running", "fetching")
NOWIN = {"creationflags": 0x08000000} if IS_WIN else {}
MODAL_PROCS = {}                                      # name -> Popen of a running `modal run`


def _cloud_save():
    try:
        LOGS.mkdir(parents=True, exist_ok=True)
        tmp = CLOUD_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(CLOUD["runs"], indent=1), encoding="utf-8"); tmp.replace(CLOUD_FILE)
    except OSError:
        pass


def _cloud_load():
    d = read_json(CLOUD_FILE) or {}
    for name, r in d.items():
        if r.get("phase") == "uploading" or (r.get("provider") == "modal" and r.get("phase") == "running"):   # these run as children of the server
            r["phase"] = "failed"; r["error"] = "majja3d was closed while this was in progress. Send it again."
        if r.get("phase") == "fetching":
            r["phase"] = "complete"
    CLOUD["runs"] = d


def _last_json(text):
    for line in reversed(text.strip().splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                return json.loads(line)
            except ValueError:
                pass
    return None


def kr(args, timeout=180):
    try:
        r = subprocess.run([PY, str(KR), *map(str, args)], cwd=str(ROOT), capture_output=True, text=True, timeout=timeout, **NOWIN)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "timed out talking to Kaggle"}
    return _last_json(r.stdout) or {"ok": False, "error": ((r.stderr or "") + (r.stdout or "")).strip()[-400:] or "no answer from kaggle_run.py"}


def cloud_submit(values, video, provider="kaggle"):
    flags = [f for f in build_flags(values or {}) if not f.startswith(CLOUD_DROP)]
    name = re.sub(r"[^a-z0-9]+", "-", video.stem.lower()).strip("-")[:40] or "run"
    with LOCK:
        old = CLOUD["runs"].get(name)
        if old and old.get("phase") in ACTIVE_PHASES:
            raise BadRequest(f"busy: '{name}' is already on Kaggle ({old['phase']})")
        LOGS.mkdir(parents=True, exist_ok=True)
        rec = {"name": name, "video": video.name, "provider": provider, "phase": "running" if provider == "modal" else "uploading", "kaggle_status": None, "started": time.time(), "ended": None, "flags": flags,
               "log": str(LOGS / f"cloud-{name}.log"), "url": None, "results": None, "plys": [], "error": None}
        CLOUD["runs"][name] = rec; _cloud_save()

    def work_modal():
        try:
            with open(rec["log"], "wb") as lf:
                proc = subprocess.Popen([PY, "-m", "modal", "run", str(ROOT / "cloud" / "modal_app.py"), "--video", str(video), "--name", name,
                                         "--args-json", json.dumps(flags)], cwd=str(ROOT), stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT,
                                        env=dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8"), **NOWIN)
                MODAL_PROCS[name] = proc
                rc = proc.wait()
            MODAL_PROCS.pop(name, None)
            d = ROOT / "results" / f"{name}_modal"      # cloud results get their own folder, next to the laptop run
            plys = sorted(p.name for p in d.glob("*.ply")) if d.is_dir() else []
            if rec.get("stopped"):
                rec.update(phase="failed", error="Stopped by you.", ended=time.time())
            elif rc == 0 and plys:
                rec.update(phase="done", results=str(d), plys=plys, ended=time.time())
            else:
                txt = Path(rec["log"]).read_bytes()[-1500:].decode("utf-8", "replace").strip().splitlines()
                hint = ""
                if any("No module named" in l and "modal" in l for l in txt):
                    hint = "The modal package is not installed: run SETUP_MODAL.bat. "
                rec.update(phase="failed", ended=time.time(), error=hint + ("modal run exited with code %s. " % rc) + (txt[-1][:200] if txt else ""))
        except Exception as e:                           # noqa
            rec.update(phase="failed", error=repr(e)[:300], ended=time.time())
        _cloud_save()

    def work():
        try:
            with open(rec["log"], "wb") as lf:
                proc = subprocess.Popen([PY, str(KR), "submit", str(video), "--name", name, "--args-json", json.dumps(flags)], cwd=str(ROOT),
                                        stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT, env=dict(os.environ, PYTHONUNBUFFERED="1"), **NOWIN)
                proc.wait()
            res = _last_json(Path(rec["log"]).read_bytes().decode("utf-8", "replace"))
            if res and res.get("ok"):
                rec.update(phase="queued", url=res.get("url"), kernel=res.get("kernel"))
            else:
                rec.update(phase="failed", error=(res or {}).get("error") or "upload to Kaggle failed (see the log)", ended=time.time())
        except Exception as e:                           # noqa
            rec.update(phase="failed", error=repr(e)[:300], ended=time.time())
        _cloud_save()
    threading.Thread(target=work_modal if provider == "modal" else work, daemon=True).start()
    return name


def cloud_pull(name, force=False):
    rec = CLOUD["runs"].get(name)
    if not rec:
        raise BadRequest("unknown cloud run")
    rec["phase"] = "fetching"; _cloud_save()
    res = kr(["pull", name] + (["--force"] if force else []), timeout=900)
    if res.get("ok"):
        d = ROOT / "results" / f"{name}_kaggle"
        ec = res.get("exit_code")
        rec.update(results=str(d), plys=sorted(p.name for p in d.glob("*.ply")), ended=time.time(),
                   phase="done" if (ec in (None, "0") and any(d.glob("*.ply"))) else "failed",
                   error=None if (ec in (None, "0") and any(d.glob("*.ply"))) else f"the pipeline on Kaggle exited with code {ec}. Read results\\{name}_kaggle\\cloud_run\\pipeline_stdout.log")
    else:
        rec.update(phase="failed", error=res.get("error"), ended=time.time())
    _cloud_save()


def cloud_poller():
    while True:
        time.sleep(45)
        for name, rec in list(CLOUD["runs"].items()):
            if rec.get("provider") == "modal" or rec.get("phase") not in ("queued", "running", "complete"):
                continue
            try:
                if rec["phase"] != "complete":
                    st = kr(["status", name], timeout=90)
                    if not st.get("ok"):
                        rec["note"] = st.get("error"); continue
                    rec["note"] = None; rec["kaggle_status"] = st.get("status")
                    if st.get("status") == "running":
                        rec["phase"] = "running"
                    if not st.get("done"):
                        _cloud_save(); continue
                    rec["phase"] = "complete"
                    if st.get("failed"):
                        cloud_pull(name, force=True)
                        rec["error"] = rec.get("error") or f"Kaggle ended the run with status '{st.get('status')}'"
                        _cloud_save(); continue
                cloud_pull(name)
            except Exception as e:                       # noqa
                rec["note"] = repr(e)[:200]


MIME = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".json": "application/json", ".md": "text/plain; charset=utf-8",
        ".txt": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8"}


class H(BaseHTTPRequestHandler):
    server_version = "majja3d"
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _host_ok(self):
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0] if not (self.headers.get("Host") or "").startswith("[") else "[::1]"
        if host in ("127.0.0.1", "localhost", "[::1]"):
            return True
        return LAN["on"] and re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", host or "") is not None

    def _local(self):
        return self.client_address[0] in ("127.0.0.1", "::1")

    def _authed(self):
        if self._local() or not LAN["on"]:
            return self._local()
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "majja_auth" and hmac.compare_digest(v, LAN["token"] or "-"):
                return True
        return False

    def _send(self, code, body=b"", ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _err(self, code, msg):
        self._send(code, {"ok": False, "error": msg})

    def _json_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1_000_000:
            raise BadRequest("request too large")
        raw = self.rfile.read(n) if n else b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            raise BadRequest("invalid JSON")

    def do_GET(self):
        if not self._host_ok():
            return self._err(403, "bad host")
        u = urlparse(self.path); q = parse_qs(u.query)
        if not self._authed():
            if u.path in ("/", "/index.html"):
                return self._send(200, PIN_PAGE, "text/html; charset=utf-8")
            return self._err(401, "PIN required")
        try:
            if u.path in ("/", "/index.html"):
                return self._send(200, (HERE / "index.html").read_bytes(), "text/html; charset=utf-8")
            if u.path == "/api/schema":
                return self._send(200, {"sections": SCHEMA, "stages": [{"id": s, "label": STAGE_INFO[s][0], "info": STAGE_INFO[s][1]} for s in STAGES],
                                        "root": str(ROOT), "python": PY, "windows": IS_WIN})
            if u.path == "/api/state":
                ups = []
                if UPLOADS.is_dir():
                    ups = sorted(({"name": p.name, "path": str(p), "size": p.stat().st_size, "mtime": p.stat().st_mtime}
                                  for p in UPLOADS.iterdir() if p.suffix.lower() in VIDEO_EXT), key=lambda x: -x["mtime"])[:30]
                run = run_info(); act = active_job()
                cur = None
                if act:
                    cur = read_json(ROOT / "jobs" / act / "status.json") or {}
                    cur["slug"] = act
                lan = {"on": LAN["on"], "url": LAN["url"], "pin": LAN["pin"] if (LAN["on"] and self._local()) else None}
                cloud = []
                for r in sorted(CLOUD["runs"].values(), key=lambda x: -x["started"]):
                    try:
                        tail = Path(r["log"]).read_bytes()[-500:].decode("utf-8", "replace").strip().splitlines()[-1:] if r["phase"] == "uploading" or (r.get("provider") == "modal" and r["phase"] == "running") else []
                    except OSError:
                        tail = []
                    cloud.append({k: r.get(k) for k in ("name", "video", "provider", "phase", "kaggle_status", "started", "ended", "url", "plys", "error", "note")} |
                                 {"tail": tail[0][:200] if tail else "", "elapsed_s": round((r.get("ended") or time.time()) - r["started"])})
                return self._send(200, {"run": run, "current": cur, "jobs": list_jobs(), "uploads": ups, "lan": lan, "cloud": cloud})
            if u.path == "/api/log":
                r = RUN
                if not r:
                    return self._send(200, {"text": "", "offset": 0})
                off = int((q.get("offset") or ["0"])[0])
                data = r["log"].read_bytes() if r["log"].exists() else b""
                if off > len(data):
                    off = 0
                chunk = data[off:off + 65536]
                return self._send(200, {"id": r["id"], "text": chunk.decode("utf-8", "replace"), "offset": off + len(chunk)})
            if u.path == "/viewer":
                return self._send(200, (HERE / "viewer.html").read_bytes(), "text/html; charset=utf-8")
            if u.path.startswith("/ply/"):
                parts = unquote(u.path[len("/ply/"):]).split("/")
                p = safe_ply(parts[0], parts[1]) if len(parts) == 2 else None
                if not p:
                    return self._err(404, "not found")
                size = p.stat().st_size
                self.send_response(200); self.send_header("Content-Type", "application/octet-stream"); self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-store"); self.end_headers()
                with open(p, "rb") as fh:
                    while True:
                        b = fh.read(1 << 20)
                        if not b:
                            break
                        self.wfile.write(b)
                return
            if u.path.startswith("/files/"):
                p = safe_file(u.path[len("/files/"):])
                if not p:
                    return self._err(404, "not found")
                return self._send(200, p.read_bytes(), MIME.get(p.suffix.lower(), "application/octet-stream"))
            return self._err(404, "not found")
        except BadRequest as e:
            return self._err(400, str(e))

    def do_POST(self):
        if not self._host_ok():
            return self._err(403, "bad host")
        if self.headers.get("X-Majja") != "1":
            return self._err(403, "missing X-Majja header")
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == "/auth":
            if not LAN["on"]:
                return self._err(404, "not found")
            if time.time() < LAN["locked_until"]:
                return self._err(429, "Too many wrong PINs. Wait a minute.")
            try:
                pin = str(self._json_body().get("pin", ""))
            except BadRequest as e:
                return self._err(400, str(e))
            if hmac.compare_digest(pin, LAN["pin"]):
                LAN["fails"] = 0
                return self._send(200, {"ok": True}, extra={"Set-Cookie": f"majja_auth={LAN['token']}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000"})
            LAN["fails"] += 1
            if LAN["fails"] >= 5:
                LAN["fails"] = 0; LAN["locked_until"] = time.time() + 60
            return self._err(403, "Wrong PIN")
        if not self._authed():
            return self._err(401, "PIN required")
        try:
            if u.path == "/api/upload":
                name = re.sub(r"[^A-Za-z0-9._ -]+", "_", Path(unquote((q.get("name") or [""])[0])).name).strip(" .")
                if Path(name).suffix.lower() not in VIDEO_EXT:
                    raise BadRequest("not a video file (" + ", ".join(sorted(VIDEO_EXT)) + ")")
                n = int(self.headers.get("Content-Length") or 0)
                if n <= 0 or n > MAX_UPLOAD:
                    raise BadRequest("bad upload size")
                UPLOADS.mkdir(parents=True, exist_ok=True)
                dest = UPLOADS / name
                if dest.exists():
                    dest = UPLOADS / f"{dest.stem}-{time.strftime('%H%M%S')}{dest.suffix}"
                part = dest.with_name(dest.name + ".part")
                left = n
                with open(part, "wb") as fh:
                    while left > 0:
                        b = self.rfile.read(min(1 << 20, left))
                        if not b:
                            break
                        fh.write(b); left -= len(b)
                if left:
                    part.unlink(missing_ok=True)
                    raise BadRequest("upload interrupted")
                part.replace(dest)
                return self._send(200, {"ok": True, "name": dest.name, "path": str(dest), "size": n})
            body = self._json_body()
            if u.path == "/api/command":
                try:
                    _, cmd, vids = build_command(body.get("values"), body.get("videos") or [])
                except BadRequest as e:
                    return self._send(200, {"ok": False, "error": str(e)})
                return self._send(200, {"ok": True, "cmd": cmd})
            if u.path == "/api/run":
                argv, cmd, vids = build_command(body.get("values"), body.get("videos") or [])
                if not vids:
                    raise BadRequest("add at least one video")
                rid = start_run(argv, cmd, vids, bool(body.get("ignore_flag")))
                return self._send(200, {"ok": True, "id": rid, "cmd": cmd})
            if u.path == "/api/stop":
                r = RUN
                if r and r["proc"].poll() is None:
                    r["stopped"] = True; r["ended"] = time.time()
                    _kill_tree(r["proc"])
                return self._send(200, {"ok": True})
            if u.path == "/api/cloud/check":
                if body.get("provider") == "modal":
                    try:
                        r = subprocess.run([PY, "-c", "from modal.config import config; print('MODAL_TOKEN_SET' if config.get('token_id') else 'MODAL_TOKEN_MISSING')"],
                                           cwd=str(ROOT), capture_output=True, text=True, timeout=60, **NOWIN)
                    except subprocess.TimeoutExpired:
                        return self._send(200, {"ok": False, "error": "timed out"})
                    txt = ((r.stdout or "") + (r.stderr or "")).strip()
                    if r.returncode == 0 and "MODAL_TOKEN_SET" in txt:
                        return self._send(200, {"ok": True, "user": "logged in"})
                    return self._send(200, {"ok": False, "error": "No module named" in txt and "the modal package is not installed (run SETUP_MODAL.bat)" or "not logged in to Modal (run SETUP_MODAL.bat)"})
                return self._send(200, kr(["check"], timeout=90))
            if u.path == "/api/cloud/submit":
                vids = [resolve_video(v) for v in (body.get("videos") or [])]
                if len(vids) != 1:
                    raise BadRequest("Kaggle runs take one video at a time")
                return self._send(200, {"ok": True, "name": cloud_submit(body.get("values"), vids[0], "modal" if body.get("provider") == "modal" else "kaggle")})
            if u.path == "/api/cloud/pull":
                name = re.sub(r"[^a-z0-9-]+", "", str(body.get("name") or ""))
                threading.Thread(target=cloud_pull, args=(name, True), daemon=True).start()
                return self._send(200, {"ok": True})
            if u.path == "/api/cloud/stop":
                name = re.sub(r"[^a-z0-9-]+", "", str(body.get("name") or ""))
                pr, r = MODAL_PROCS.get(name), CLOUD["runs"].get(name)
                if pr and pr.poll() is None and r:
                    r["stopped"] = True; _kill_tree(pr)
                return self._send(200, {"ok": True})
            if u.path == "/api/cloud/forget":
                name = re.sub(r"[^a-z0-9-]+", "", str(body.get("name") or ""))
                r = CLOUD["runs"].get(name)
                if r and r.get("phase") not in ACTIVE_PHASES:
                    CLOUD["runs"].pop(name, None); _cloud_save()
                return self._send(200, {"ok": True})
            if u.path == "/api/open":
                slug = re.sub(r"[^A-Za-z0-9_-]+", "", str(body.get("job") or ""))
                d = ROOT / "results" / slug
                if not slug or not d.is_dir():
                    raise BadRequest("no results folder yet")
                if IS_WIN:
                    os.startfile(str(d))                  # noqa
                return self._send(200, {"ok": True, "path": str(d)})
            return self._err(404, "not found")
        except BadRequest as e:
            return self._err(409 if str(e).startswith(("busy", "flag")) else 400, str(e))
        except Exception as e:                            # noqa
            return self._err(500, repr(e)[:300])


def main():
    ap = argparse.ArgumentParser(description="majja3d local UI for the 3DGS pipeline")
    ap.add_argument("--port", type=int, default=7433)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--lan", action="store_true", help="also accept other devices on this network (phone), protected by a PIN")
    a = ap.parse_args()
    _cloud_load()
    threading.Thread(target=cloud_poller, daemon=True).start()
    srv = None
    for port in range(a.port, a.port + 10):
        try:
            srv = ThreadingHTTPServer(("0.0.0.0" if a.lan else "127.0.0.1", port), H); break
        except OSError:
            continue
    if not srv:
        print("no free port near", a.port); return 1
    url = f"http://127.0.0.1:{srv.server_address[1]}/"
    print(f"majja3d running at {url}  (workspace {ROOT})\nClose this window to stop it. A running pipeline job keeps going only while this window is open.", flush=True)
    if a.lan:
        ip = lan_ip()
        LAN.update(on=True, pin=f"{secrets.randbelow(10**6):06d}", token=secrets.token_hex(24), url=f"http://{ip}:{srv.server_address[1]}/" if ip else None)
        msg = f"PHONE: open {LAN['url'] or 'http://<this-laptop-ip>:%d/' % srv.server_address[1]}   PIN: {LAN['pin']}   (same Wi-Fi only)"
        print("\n" + msg + "\nIf Windows asks about the firewall, allow Python on Private networks.", flush=True)
        try:
            (HERE / "lan.txt").write_text(msg + "\n", encoding="utf-8")
        except OSError:
            pass
    if not a.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
