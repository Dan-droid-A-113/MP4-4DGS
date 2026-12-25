"""Video -> poses -> auto hints -> CorridorKey alpha -> alpha-aware Brush splat. Run with gs-env python:
    gs-env\\Scripts\\python.exe tools\\pipeline.py <video> [<video> ...] [options]
Stages (resumable, state in jobs/<name>/state.json): extract, preflight, poses, hints, matte, alpha, dataset, train, clean, report.
Each heavy stage runs as a subprocess in the interpreter that has its dependencies (gs-env: pycolmap/cv2; venv: torch/CorridorKey/transformers).
--scene room: nothing is cut out. The hints and matte stages are skipped, every frame gets a full matte, and one model of the whole picture is trained."""
import argparse, hashlib, json, os, re, shlex, shutil, struct, subprocess, sys, threading, time, zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# On a single-environment machine (Kaggle/Colab) set MAJJA_PY to that interpreter; MAJJA_PY_GS / MAJJA_PY_CK override each one separately.
GS = Path(os.environ.get("MAJJA_PY_GS") or os.environ.get("MAJJA_PY") or ROOT / "gs-env" / "Scripts" / "python.exe")
CK = Path(os.environ.get("MAJJA_PY_CK") or os.environ.get("MAJJA_PY") or ROOT / "venv" / "Scripts" / "python.exe")
BRUSH = ROOT / "third_party" / "brush" / "unz" / "brush_app.exe"
TOOLS = ROOT / "tools"
STAGES = ["extract", "preflight", "poses", "hints", "matte", "alpha", "dataset", "train", "clean", "report"]
WEIGHT = {"extract": .01, "preflight": .01, "poses": .40, "hints": .06, "matte": .17, "alpha": .02, "dataset": .02, "train": .27, "clean": .01, "report": .01}
PRESETS = {"fast": (150, 7000, 300000), "balanced": (400, 15000, 400000), "high": (400, 30000, 600000)}   # frames, steps, max splats
COCO = {"person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light", "fire hydrant", "stop sign",
        "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
        "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard",
        "surfboard", "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
        "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch", "potted plant", "bed", "dining table", "toilet", "tv",
        "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
        "scissors", "teddy bear", "hair drier", "toothbrush"}
LOG = None

# ---- stage cache: a stage is skipped only if its inputs (config subset, script contents, upstream stage runs) are unchanged
STAGE_DEPS = {"extract": [], "preflight": ["extract"], "poses": ["extract"], "hints": ["poses"], "matte": ["hints"], "alpha": ["matte"],
              "dataset": ["alpha", "poses"], "train": ["dataset"], "clean": ["train"], "report": ["train", "dataset"]}
STAGE_CFG = {"extract": ["video_sig", "frames", "short_side"], "preflight": [],
             "poses": ["features", "overlap", "matcher", "select", "frames", "sfm", "mapper", "feature_type", "gpu"],
             "hints": ["target", "min_detect", "hint_engine", "manual_sig", "instances", "scene"], "matte": ["hint_quality", "matte_scale", "despill"], "alpha": [],
             "dataset": ["rgb_arm", "drop_bad", "eval", "eval_gap", "crop"],
             "train": ["steps", "max_splats", "train_res", "rgb_arm", "eval", "eval_gap", "brush_args", "trainer", "alpha_w", "scene"], "clean": ["no_clean"], "report": ["rgb_arm", "steps", "eval"]}
STAGE_FILES = {"extract": [], "preflight": ["pipe_stage_preflight.py"], "poses": ["pipe_stage_poses.py", "keyframes.py"],
               "hints": ["pipe_stage_hints.py", "pipe_stage_hints_text.py"], "matte": [], "alpha": ["pipe_stage_alpha.py"],
               "dataset": ["pipe_stage_dataset.py"], "train": ["../cloud/gsplat_train.py", "../cloud/floaters.py"], "clean": ["pipe_stage_clean.py"], "report": ["pipe_stage_report.py"]}


def fingerprint(stage, cfg, st):
    h = hashlib.md5()
    brush = stage == "train" and cfg.get("trainer", "brush") == "brush"   # keep old Brush jobs cached: the gsplat-only inputs do not count for them
    subject = cfg.get("scene", "subject") == "subject"                    # and old jobs from before --scene existed
    h.update(json.dumps({k: cfg.get(k) for k in STAGE_CFG[stage] if not (brush and k in ("trainer", "alpha_w")) and not (subject and k == "scene")}, sort_keys=True).encode())
    for f in STAGE_FILES[stage]:
        if brush and f.startswith("../cloud/"):
            continue
        fp = TOOLS / f
        h.update(fp.read_bytes() if fp.exists() else b"-")
    for d in STAGE_DEPS[stage]:
        h.update(str(st["stages"].get(d, {}).get("token")).encode())
    return h.hexdigest()


def ram_used_gb():
    if os.name == "nt":
        import ctypes

        class MS(ctypes.Structure):
            _fields_ = [("l", ctypes.c_ulong), ("load", ctypes.c_ulong), ("tp", ctypes.c_ulonglong), ("ap", ctypes.c_ulonglong),
                        ("tpf", ctypes.c_ulonglong), ("apf", ctypes.c_ulonglong), ("tv", ctypes.c_ulonglong), ("av", ctypes.c_ulonglong), ("ae", ctypes.c_ulonglong)]
        m = MS(); m.l = ctypes.sizeof(MS); ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
        return (m.tp - m.ap) / 2**30
    d = {}
    for line in open("/proc/meminfo"):
        k, v = line.split(":"); d[k] = int(v.split()[0])
    return (d["MemTotal"] - d["MemAvailable"]) / 2**20


class Sampler:
    """Polls whole-GPU memory (nvidia-smi) and whole-system RAM every few seconds while a stage runs. These are machine-wide numbers
    (desktop and other apps included), so they are upper bounds for what the stage itself needs."""
    def __init__(self, every=4.0):
        self.vram, self.ram, self.every, self._stop = 0, 0.0, every, threading.Event()
        self.t = threading.Thread(target=self._loop, daemon=True)

    def _loop(self):
        while not self._stop.is_set():
            try:
                r = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5)
                self.vram = max([self.vram] + [int(x) for x in r.stdout.split() if x.isdigit()])
            except Exception:  # noqa
                pass
            try:
                self.ram = max(self.ram, ram_used_gb())
            except Exception:  # noqa
                pass
            self._stop.wait(self.every)

    def __enter__(self):
        self.t.start(); return self

    def __exit__(self, *a):
        self._stop.set(); self.t.join(timeout=6)


def say(*a):
    msg = time.strftime("[%H:%M:%S] ") + " ".join(str(x) for x in a)
    print(msg, flush=True)
    if LOG:
        with open(LOG, "a", encoding="utf-8") as fh:
            fh.write(msg + "\n")


def run(cmd, cwd=None, ok=(0,)):
    """Run a command, stream its output to the console and the job log. Raises unless the exit code is in ok."""
    say("$", " ".join(str(c) for c in cmd)[:300])
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1", HF_HUB_DISABLE_SYMLINKS_WARNING="1")
    p = subprocess.Popen([str(c) for c in cmd], cwd=str(cwd or ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, encoding="utf-8", errors="replace", env=env)
    last = ""
    for line in p.stdout:
        line = line.rstrip()
        if not line or "MB/s]" in line or "Xet Storage" in line or re.match(r"^[IWE]\d{8} ", line.strip()):  # progress bars, hub and COLMAP glog noise
            continue
        print("   " + line[:240], flush=True)
        if LOG:
            with open(LOG, "a", encoding="utf-8") as fh:
                fh.write("   " + line[:400] + "\n")
        last = line
    rc = p.wait()
    if rc not in ok:
        raise RuntimeError(f"command failed with exit code {rc}: {Path(str(cmd[0])).name} ... last line: {last[:200]}")
    return rc


def probe(video: Path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height,avg_frame_rate,duration,nb_frames:format=duration", "-of", "json", str(video)],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("ffprobe could not read the video (is ffmpeg on PATH?): " + r.stderr.strip()[:200])
    j = json.loads(r.stdout)
    s = j["streams"][0]
    dur = None
    for v in (s.get("duration"), j.get("format", {}).get("duration")):
        try:
            dur = float(v); break
        except (TypeError, ValueError):
            pass
    num, den = (s.get("avg_frame_rate") or "0/1").split("/")
    fps = float(num) / float(den) if float(den) else 0.0
    return {"width": s["width"], "height": s["height"], "fps": fps, "duration": dur}


def load_state(job):
    p = job / "state.json"
    return json.loads(p.read_text()) if p.exists() else {"stages": {}}


def save_state(job, st):
    (job / "state.json").write_text(json.dumps(st, indent=1))


def rj(job, rel):
    p = job / rel
    return json.loads(p.read_text()) if p.exists() else None


# ---------------------------------------------------------------- stages
def st_extract(job, cfg):
    src = Path(cfg["video"])
    info = probe(src)
    if not info["duration"]:
        # A video recorded in a browser (the site's camera, or a video the site shrank) carries no length in its header. Without it
        # every single frame would be extracted, several times more than asked for. Copying the streams into a new file writes the length.
        fixed = job / ("source_fixed" + (src.suffix if src.suffix.lower() in (".webm", ".mkv", ".mp4", ".mov") else ".mkv"))
        try:
            run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-map", "0:v:0", "-c", "copy", fixed])
            fi = probe(fixed)
            if fi["duration"]:
                say(f"the video had no length in its header (a browser recording); rewrote it: {fi['duration']:.1f} s"); src, info = fixed, fi
        except Exception as e:  # noqa
            say("could not rewrite the video header:", e)
    want = 2 * cfg["frames"]  # candidates; the poses stage keeps the sharpest of every 2
    dest = job / "frames_all"
    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    dest.mkdir(parents=True)
    s = cfg["short_side"]
    vf = f"scale=w='if(gte(iw,ih),-2,{s})':h='if(gte(iw,ih),{s},-2)':flags=lanczos"
    if info["duration"]:
        vf = f"fps={min(want / info['duration'], info['fps'] or 1e9):.5f}," + vf
    say(f"source {info['width']}x{info['height']} {info['fps']:.2f} fps {info['duration']} s -> about {want} candidate frames, short side {s}")
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vf", vf, "-q:v", "2", "-start_number", "0", dest / "%06d.jpg"])
    n = len(list(dest.glob("*.jpg")))
    say("candidate frames", n)
    (job / "source_fixed.webm").unlink(missing_ok=True); (job / "source_fixed.mkv").unlink(missing_ok=True); (job / "source_fixed.mp4").unlink(missing_ok=True); (job / "source_fixed.mov").unlink(missing_ok=True)
    if n < 30:
        raise RuntimeError(f"only {n} frames extracted; need a clip of at least a few seconds that moves around the object")


def st_preflight(job, cfg):
    run([GS, TOOLS / "pipe_stage_preflight.py", job], ok=(0, 2))
    pf = rj(job, "reports/preflight.json") or {}
    for w in pf.get("warnings", []):
        say("PRE-FLIGHT WARNING:", w)
    if pf.get("verdict") == "FAIL":
        for f in pf.get("fails", []):
            say("PRE-FLIGHT FAIL:", f)
        if not cfg["force"]:
            raise RuntimeError("pre-flight check failed; fix the capture or rerun with --force to try anyway")
        say("--force given: continuing despite the failed pre-flight check")


def st_poses(job, cfg):
    run([GS, TOOLS / "pipe_stage_poses.py", job])
    ps = rj(job, "poses.json")
    say(f"poses: {ps['registered']}/{ps['n_images']} registered, {ps['points3d']} points, {ps['reproj_err_px']:.2f} px, via {ps['matcher_used']} "
        f"({ps.get('backend')}{', GPU' if ps.get('gpu') else ''}; extract {ps.get('phase_seconds', {}).get('extract')} s, match {ps.get('phase_seconds', {}).get('match')} s, map {ps.get('phase_seconds', {}).get('map')} s)")


def hint_engine(cfg):
    tgt = cfg["target"].lower()
    e = cfg["hint_engine"]
    if e == "auto":
        e = "rcnn" if (tgt == "auto" or tgt in COCO) else "dino"
    return e


def is_room(cfg):
    return cfg.get("scene") == "room"


def white_png16(path, side=8):
    """A small all-white 16-bit grey PNG (the dataset stage resizes a matte to the frame size)."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    rows = (b"\x00" + b"\xff" * (2 * side)) * side
    Path(path).write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 16, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def st_hints(job, cfg):
    if is_room(cfg):
        say("room scan: nothing is cut out, so no hint masks are made")
        return
    manual = job / "hints_manual"
    out = job / "matte" / "hints"
    if manual.exists() and any(manual.glob("*.png")):
        say("using your own hint masks from", manual)
        if out.exists():
            shutil.rmtree(out, ignore_errors=True)
        shutil.copytree(manual, out)
    elif hint_engine(cfg) == "rcnn":
        run([CK, TOOLS / "pipe_stage_hints.py", "--images", job / "images", "--out", out, "--report", job / "reports",
             "--target", cfg["target"], "--min-detect", str(cfg["min_detect"])])
    else:
        if cfg["target"].lower() == "auto":
            raise RuntimeError("--hint-engine dino needs --target \"<what to cut out>\", e.g. --target \"red mug\"")
        say("text-prompt engine (Grounding DINO + SAM2); models download once (~0.9 GB)")
        run([CK, TOOLS / "pipe_stage_hints_text.py", "--images", job / "images", "--out", out, "--report", job / "reports",
             "--text", cfg["target"], "--min-detect", str(cfg["min_detect"]), "--instances", cfg.get("instances", "best")])
    if cfg["review"]:
        sheet = job / "reports" / "hint_sheet.jpg"
        say("REVIEW: check the hint masks (red overlay) in", sheet)
        try:
            os.startfile(str(sheet))
        except Exception:  # noqa
            pass
        ans = input("   Press Enter to continue, or type q then Enter to stop here: ").strip().lower()
        if ans.startswith("q"):
            raise RuntimeError("stopped at review. Fix masks (put your own in jobs\\<name>\\hints_manual\\) and rerun")


def st_matte(job, cfg):
    if is_room(cfg):
        say("room scan: matting skipped, the whole picture is kept")
        return
    m = job / "matte"
    frames = m / "frames"
    if frames.exists():
        shutil.rmtree(frames, ignore_errors=True)
    frames.mkdir(parents=True, exist_ok=True)
    imgs = sorted((job / "images").glob("*.jpg"))
    for k, p in enumerate(imgs):
        shutil.copy(p, frames / f"{k:06d}.jpg")
    nh = len(list((m / "hints").glob("*.png")))
    if nh != len(imgs):
        raise RuntimeError(f"hint count {nh} != frame count {len(imgs)}")
    run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-framerate", "10", "-i", frames / "%06d.jpg", "-c:v", "libx264",
         "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p", m / "input.mp4"])
    out = m / "out"
    if out.exists():
        shutil.rmtree(out, ignore_errors=True)
    run([CK, ROOT / "infer.py", "--input", m / "input.mp4", "--output_dir", out, "--temp_dir", m / "tmp", "--low_vram",
         "--hann_chunk", "4", "--hann_stride", "2", "--hint_video", m / "hints", "--hint_quality", str(cfg.get("hint_quality", 0.75)),
         "--model_scale", str(cfg.get("matte_scale", 1.0)), "--despill_strength", str(cfg.get("despill", 0.5)),
         "--outputs", "alpha", "--output_format", "exr", "--exr_dtype", "half", "--seed", "0", "--num_frames", "-1"])
    d = next(out.glob("*_alpha_exr"), None)
    n = len(list(d.glob("alpha_*.exr"))) if d else 0
    if n != len(imgs):
        raise RuntimeError(f"CorridorKey wrote {n} alpha frames, expected {len(imgs)}")
    shutil.rmtree(m / "tmp", ignore_errors=True)
    shutil.rmtree(frames, ignore_errors=True)


def st_alpha(job, cfg):
    if is_room(cfg):
        out = job / "alpha_png16"
        shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
        (job / "reports" / "matte_check.json").unlink(missing_ok=True)
        imgs = sorted((job / "images").glob("*.jpg"))
        for p in imgs:
            white_png16(out / f"alpha_{int(p.name.split('_')[0]):06d}.png")
        say(f"room scan: wrote a full matte for {len(imgs)} frames")
        return
    run([CK, TOOLS / "pipe_stage_alpha.py", job])
    shutil.rmtree(job / "matte" / "out", ignore_errors=True)  # EXRs no longer needed (PNG16 kept)
    mc = rj(job, "reports/matte_check.json") or {}
    if mc.get("n_bad"):
        say(f"MATTE CHECK: {mc['n_bad']} frame(s) look wrong (IoU vs hint < 0.4 or area jump): {mc['bad_frames'][:15]}; "
            + ("they will be left out of training" if cfg["drop_bad"] else "kept because --keep-bad was given"))


def st_dataset(job, cfg):
    run([GS, TOOLS / "pipe_stage_dataset.py", job])


def ply_splats(p: Path):
    with open(p, "rb") as fh:
        head = fh.read(4000).decode("latin-1")
    m = re.search(r"element vertex (\d+)", head)
    return int(m.group(1)) if m else None


def train_arm(job, cfg, arm, max_splats):
    t0 = time.time()
    outd = job / "brush_out" / arm
    if outd.exists():
        shutil.rmtree(outd, ignore_errors=True)
    outd.mkdir(parents=True)
    if cfg.get("trainer") == "gsplat":
        # gsplat (PyTorch) trainer for machines without Brush/Vulkan (Kaggle, Colab). Same dataset, same eval-image layout, same PLY fields.
        # Whole pictures (rgb arm, rooms) have no matte to keep free space empty: --whole does that job (cloud/floaters.py). They are trained with
        # one band of view-dependent colour: two more gave +0.4 dB, brought some haze back and doubled the file (docs/DECISIONS.md D-015).
        whole = arm == "rgb" or is_room(cfg)
        run([GS, ROOT / "cloud" / "gsplat_train.py", job / "brush_data" / arm, outd, "--steps", str(cfg["steps"]), "--max-splats", str(max_splats),
             "--short-side" if whole else "--long-side", str(cfg["train_res"]), "--seed", "42", "--alpha-w", str(cfg.get("alpha_w", 0.1)) if arm == "alpha" else "0",
             "--eval-dir", outd / f"eval_{cfg['steps']}", "--ply-path", outd / f"{cfg['slug']}_{arm}_{cfg['steps']}.ply"]
            + (["--whole", "--sh-degree", "1"] if whole else []) + (["--scene", "room"] if is_room(cfg) else []))
    else:
      run([BRUSH, job / "brush_data" / arm, "--total-steps", str(cfg["steps"]), "--max-splats", str(max_splats),
           "--max-resolution", str(cfg["train_res"]), "--eval-split-every", "8", "--eval-every", str(cfg["steps"]),
           "--eval-save-to-disk", "--export-every", str(cfg["steps"]), "--export-path", outd,
           "--export-name", f"{cfg['slug']}_{arm}_{{iter}}.ply", "--seed", "42"] + shlex.split(cfg.get("brush_args") or ""))
    plys = sorted(outd.glob("*.ply"))
    if not plys:
        raise RuntimeError(f"Brush produced no PLY for the {arm} arm")
    ply = plys[-1]
    info = {"ply": str(ply), "splats": ply_splats(ply), "mb": round(ply.stat().st_size / 1e6, 1), "train_s": round(time.time() - t0), "max_splats": max_splats}
    say(f"{arm} arm: {info['splats']} splats (cap {max_splats}), {info['mb']} MB, {info['train_s']} s")
    return info


def st_train(job, cfg):
    info = {"alpha": train_arm(job, cfg, "alpha", cfg["max_splats"])}
    if cfg["rgb_arm"]:
        # Brush: capacity-matched comparison, the rgb arm may not use more splats than the alpha arm ended up with. gsplat (the site): the rgb
        # version is there to be looked at, and it holds the whole surroundings, so it gets the full budget.
        info["rgb"] = train_arm(job, cfg, "rgb", cfg["max_splats"] if cfg.get("trainer") == "gsplat" else info["alpha"]["splats"] or cfg["max_splats"])
    (job / "train.json").write_text(json.dumps(info, indent=1))


def st_clean(job, cfg):
    if cfg["no_clean"]:
        say("cleanup skipped (--no-clean)")
        return
    tr = rj(job, "train.json")
    src = Path(tr["alpha"]["ply"])
    dst = src.with_name(src.stem + "_clean.ply")
    run([GS, TOOLS / "pipe_stage_clean.py", src, dst])
    tr["alpha"]["clean_ply"] = str(dst)
    (job / "train.json").write_text(json.dumps(tr, indent=1))


def st_report(job, cfg):
    run([GS, TOOLS / "pipe_stage_report.py", job])


FUNCS = {"extract": st_extract, "preflight": st_preflight, "poses": st_poses, "hints": st_hints, "matte": st_matte, "alpha": st_alpha,
         "dataset": st_dataset, "train": st_train, "clean": st_clean, "report": st_report}


def write_status(job, name, i, st, t_start):
    done = sum(WEIGHT[s] for s in STAGES if st["stages"].get(s, {}).get("status") == "done")
    el = time.time() - t_start
    eta = el * (1 - done) / done if done > 0.02 else None
    (job / "status.json").write_text(json.dumps({"stage": name, "index": i + 1, "of": len(STAGES), "elapsed_s": round(el),
                                                 "eta_s": round(eta) if eta else None, "updated": time.strftime("%H:%M:%S")}))
    say(f"progress: stage {i+1}/{len(STAGES)} ({name}); elapsed {el/60:.1f} min" + (f"; about {eta/60:.0f} min left" if eta else ""))


def summary_lines(job, cfg, st):
    ps = rj(job, "poses.json")
    lines = [f"# {cfg['slug']}", "", f"- source: {cfg['video']}",
             f"- settings: {cfg['frames']} frames, {cfg['steps']} steps, max {cfg['max_splats']} splats, features {cfg.get('features') or 'default'}, overlap {cfg.get('overlap')}",
             f"- poses: {ps['registered']}/{ps['n_images']} registered, {ps['points3d']} points, {ps['reproj_err_px']:.2f} px ({ps['matcher_used']})"]
    pf = rj(job, "reports/preflight.json")
    if pf:
        lines.append(f"- pre-flight: {pf['verdict']}" + ("; " + " | ".join(pf["warnings"] + pf["fails"]) if pf["warnings"] or pf["fails"] else ""))
    h = rj(job, "reports/hints_report.json")
    if h:
        lines.append(f"- hints ({h.get('engine', 'maskrcnn')}) target '{h['target']}': detected in {h['detect_fraction']*100:.0f}% of frames, {h['carried']} carried")
    mc = rj(job, "reports/matte_check.json")
    if mc:
        lines.append(f"- matte check: IoU vs hint mean {mc['iou_vs_hint_mean']}, min {mc['iou_vs_hint_min']}; frames flagged bad: {mc['n_bad']}")
    tr = rj(job, "train.json") or {}
    for arm, i in tr.items():
        lines.append(f"- {arm} arm: {i['splats']} splats, {i['mb']} MB, trained in {i['train_s']} s")
    cs = tr.get("alpha", {}).get("clean_ply")
    if cs:
        lines.append(f"- cleanup: wrote {Path(cs).name} (original kept)")
    rep = rj(job, "report.json") or {}
    if rep:
        lines.append(f"- held-out PSNR ({rep.get('n_views')} views, every 8th image; eval mode {rep.get('eval_mode', 'standard')}): " + ", ".join(f"{k} {v}" for k, v in rep.get("psnr", {}).items()))
        if rep.get("delta_rgb_minus_alpha_dB"):
            lines.append("- rgb minus alpha (same splat budget), dB: " + ", ".join(f"{k} {v}" for k, v in rep["delta_rgb_minus_alpha_dB"].items()))
    kf = rj(job, "reports/keyframes.json")
    if kf:
        lines.append(f"- keyframes: {kf.get('n_selected')} of {kf.get('n_candidates')} candidates, spread evenly in camera motion (gap median {kf.get('motion_gap_median')}, max {kf.get('motion_gap_max')} of image width)")
    dsj = rj(job, "reports/dataset.json")
    if dsj:
        lines.append(f"- dataset: {dsj['n_images']} images; eval {dsj['eval']}" + (f" (gap {dsj['eval_gap']} frames)" if dsj.get("eval_gap") else "")
                     + (f"; crop {dsj['crop']['w']}x{dsj['crop']['h']} (x{dsj['crop']['pixel_gain']} pixels on the object)" if dsj["crop"]["pixel_gain"] > 1 else ""))
    if rep.get("ssim"):
        lines.append("- held-out SSIM (on black): " + ", ".join(f"{k} {v}" for k, v in rep["ssim"].items()))
    peaks = [f"{k} {v.get('peak_vram_mib')} MiB / {v.get('peak_ram_gb')} GB" for k, v in st["stages"].items() if v.get("peak_vram_mib") or v.get("peak_ram_gb")]
    if peaks:
        lines.append("- peak whole-GPU VRAM / whole-system RAM while each stage ran (machine-wide, upper bounds): " + "; ".join(peaks))
    lines += ["", "stage times (s): " + ", ".join(f"{k} {v.get('seconds')}" for k, v in st["stages"].items()), "",
              "Caveats: one run, one seed; held-out views are neighbours of training views, so PSNR is optimistic; the matte-based metrics use the same "
              "matte that trained the model; cleanup is conservative but its visual effect is not verified automatically (inspect in SuperSplat)."]
    return lines


def finalize(job, cfg, st):
    res = ROOT / "results" / cfg["slug"]
    res.mkdir(parents=True, exist_ok=True)
    tr = rj(job, "train.json")
    for arm, i in tr.items():
        shutil.copy(i["ply"], res / f"{cfg['slug']}_{arm}.ply")
        if i.get("clean_ply"):
            shutil.copy(i["clean_ply"], res / f"{cfg['slug']}_{arm}_clean.ply")
    for f in ("montage.jpg", "hint_sheet.jpg"):
        if (job / "reports" / f).exists():
            shutil.copy(job / "reports" / f, res / f)
    (res / "summary.md").write_text("\n".join(summary_lines(job, cfg, st)) + "\n", encoding="utf-8")
    say("results:", res)
    return res


def process(video: Path, a):
    global LOG
    slug = re.sub(r"[^A-Za-z0-9_-]+", "_", (a.name or video.stem)).strip("_") or "clip"
    job = ROOT / "jobs" / slug
    if job.exists() and not a.name:
        old = rj(job, "config.json") or {}
        if old.get("video") and Path(old["video"]) != video:
            slug += "_" + hashlib.md5(str(video).encode()).hexdigest()[:6]
            job = ROOT / "jobs" / slug
    job.mkdir(parents=True, exist_ok=True)
    LOG = job / "pipeline.log"
    frames, steps, cap = PRESETS[a.quality]
    if a.quick:
        frames, steps = 120, 3000
    frames, steps, cap = a.frames or frames, a.steps or steps, a.max_splats or cap
    cfg = {"video": str(video), "slug": slug, "frames": frames, "steps": steps, "max_splats": cap, "train_res": a.train_res,
           "short_side": 720, "target": a.target, "min_detect": a.min_detect, "rgb_arm": a.rgb_arm, "matcher": a.matcher,
           "features": a.features, "overlap": a.overlap, "hint_engine": a.hint_engine, "instances": a.instances, "review": a.review, "force": a.force,
           "drop_bad": not a.keep_bad, "no_clean": a.no_clean, "quality": a.quality,
           "select": a.select, "sfm": a.sfm, "mapper": a.mapper, "feature_type": a.feature_type, "gpu": not a.no_gpu,
           "eval": a.eval, "eval_gap": a.eval_gap, "crop": a.crop, "brush_args": a.brush_args, "trainer": a.trainer, "alpha_w": a.alpha_w,
           "hint_quality": a.hint_quality, "matte_scale": a.matte_scale, "despill": a.despill, "scene": a.scene,
           "video_sig": f"{video.stat().st_size}-{int(video.stat().st_mtime)}"}
    if a.scene == "room":      # one model of everything: there is no cut-out version to compare with, and no object box to crop to
        cfg["rgb_arm"], cfg["crop"] = False, "off"
    hm = job / "hints_manual"
    cfg["manual_sig"] = hashlib.md5(" ".join(f"{q.name}:{q.stat().st_size}" for q in sorted(hm.glob("*.png"))).encode()).hexdigest() if hm.exists() else None
    (job / "config.json").write_text(json.dumps(cfg, indent=1))
    st = load_state(job)
    say(f"=== job {slug}: {video.name} ({frames} frames, {steps} steps, quality {a.quality}{', quick' if a.quick else ''}{', room scan' if a.scene == 'room' else ''}) ===")
    start = STAGES.index(a.from_stage) if a.from_stage else 0
    stop = STAGES.index(a.stop_after) if a.stop_after else len(STAGES) - 1
    redo = set(a.redo or [])
    t_start = time.time()
    for i, name in enumerate(STAGES):
        if i < start or i > stop:
            continue
        rec = st["stages"].get(name, {})
        fp = fingerprint(name, cfg, st)
        if rec.get("status") == "done" and name not in redo and not (a.from_stage and i == start):
            if rec.get("fp") in (None, fp):
                if rec.get("fp") is None:   # job from before the stage cache existed: trust it once and record
                    rec["fp"], rec["token"] = fp, fp[:8] + "-legacy"; save_state(job, st)
                say(f"[{name}] already done with the same inputs, skipping (use --redo {name} to rerun)")
                continue
            say(f"[{name}] settings or upstream results changed since the last run -> rerunning")
        say(f"--- stage {i+1}/{len(STAGES)}: {name} ---")
        t0 = time.time()
        try:
            with Sampler() as smp:
                FUNCS[name](job, cfg)
        except Exception as e:  # noqa
            st["stages"][name] = {"status": "failed", "error": str(e)[:500]}
            save_state(job, st)
            say(f"FAILED at {name}: {e}")
            say(f"Fix the cause, then rerun the same command; finished stages are skipped. Log: {LOG}")
            return {"slug": slug, "ok": False, "error": f"{name}: {str(e)[:200]}"}
        st["stages"][name] = {"status": "done", "seconds": round(time.time() - t0), "fp": fp, "token": fp[:8] + "-" + str(int(time.time())),
                              "peak_vram_mib": smp.vram or None, "peak_ram_gb": round(smp.ram, 1) or None}
        save_state(job, st)
        say(f"[{name}] done in {round(time.time()-t0)} s")
        write_status(job, name, i, st, t_start)
    res = None
    if stop == len(STAGES) - 1 and st["stages"].get("report", {}).get("status") == "done":
        res = finalize(job, cfg, st)
        if not a.no_open and not a.no_open_each:
            try:
                os.startfile(str(res))
            except Exception:  # noqa
                pass
    else:
        say("stopped early as requested; inspect", job)
    return {"slug": slug, "ok": True, "results": str(res) if res else None, "minutes": round((time.time() - t_start) / 60, 1)}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("videos", nargs="+")
    ap.add_argument("--quality", choices=tuple(PRESETS), default="balanced", help="fast (150 fr, 7k steps) | balanced (400 fr, 15k) | high (400 fr, 30k, 600k splats)")
    ap.add_argument("--frames", type=int, help="override frames kept"); ap.add_argument("--steps", type=int, help="override Brush steps")
    ap.add_argument("--max-splats", type=int, help="override splat cap")
    ap.add_argument("--quick", action="store_true", help="smoke test: 120 frames, 3000 steps")
    ap.add_argument("--scene", choices=("subject", "room"), default="subject", help="subject: cut one thing out of the video (default). room: keep the whole picture, no matting; film the room from many places, not from one spot")
    ap.add_argument("--target", default="auto", help='what to cut out: auto (most prominent non-person COCO class), a COCO class, or any text like "red mug"')
    ap.add_argument("--hint-engine", choices=("auto", "rcnn", "dino"), default="auto", help="auto: Mask R-CNN for COCO/auto, Grounding DINO + SAM2 for other text")
    ap.add_argument("--instances", choices=["best", "all"], default="best", help="text hints: one box per frame (best) or union of all detections (all), e.g. a pair of shoes")
    ap.add_argument("--min-detect", type=float, default=0.6, help="fail if the target is found in fewer frames than this fraction")
    ap.add_argument("--hint-quality", type=float, default=0.75, help="CorridorKey: how much to trust the hint masks, 0 (ignore) to 1 (copy)")
    ap.add_argument("--matte-scale", type=float, default=1.0, help="CorridorKey: scale frames before matting; <1 is faster and needs less memory")
    ap.add_argument("--despill", type=float, default=0.5, help="CorridorKey despill strength 0-1; only changes its foreground colour outputs, which this pipeline does not use yet")
    ap.add_argument("--train-res", type=int, default=720)
    ap.add_argument("--features", type=int, default=None, help="max SIFT features per image (fewer = faster COLMAP)")
    ap.add_argument("--overlap", type=int, default=10, help="sequential matching window")
    ap.add_argument("--rgb-arm", action="store_true", help="also train an unmasked rgb arm at the SAME splat budget and report the PSNR difference")
    ap.add_argument("--matcher", choices=("auto", "seq", "exh"), default="auto")
    ap.add_argument("--select", choices=("adaptive", "uniform"), default="uniform", help="frame picking: uniform = sharpest of every 2 (default; registered better on the hard clip A), adaptive = spread evenly in camera motion (E-009: worse on clip A)")
    ap.add_argument("--sfm", choices=("auto", "exe", "pycolmap"), default="auto", help="auto: COLMAP 4.x CUDA exe if installed (third_party\\colmap), else pycolmap on CPU")
    ap.add_argument("--mapper", choices=("auto", "global", "incremental"), default="auto", help="auto: try the fast global mapper first, fall back to incremental if too few frames register")
    ap.add_argument("--feature-type", choices=("sift", "aliked"), default="sift", help="aliked = learned features (exe backend only)")
    ap.add_argument("--no-gpu", action="store_true", help="exe backend: force CPU for features and matching")
    ap.add_argument("--eval", choices=("standard", "strict"), default="standard", help="strict: leave a gap of frames around every held-out view so it is not a neighbour of a training view")
    ap.add_argument("--eval-gap", type=int, default=2, help="frames excluded on each side of a held-out view in --eval strict")
    ap.add_argument("--crop", choices=("off", "auto"), default="off", help="auto: crop all frames to the matte bounding box (adjusted intrinsics) so the object gets more pixels")
    ap.add_argument("--review", action="store_true", help="pause after hints so you can inspect the masks")
    ap.add_argument("--force", action="store_true", help="continue even if the pre-flight check fails")
    ap.add_argument("--keep-bad", action="store_true", help="do not drop frames whose matte looks wrong")
    ap.add_argument("--no-clean", action="store_true", help="skip the splat cleanup stage")
    ap.add_argument("--from", dest="from_stage", choices=STAGES, help="rerun starting at this stage")
    ap.add_argument("--stop-after", choices=STAGES, help="stop after this stage (e.g. hints)")
    ap.add_argument("--redo", nargs="*", choices=STAGES)
    ap.add_argument("--brush-args", default="", help='extra Brush flags for both arms, e.g. "--match-alpha-weight 1.0" (see brush_app.exe --help)')
    ap.add_argument("--trainer", choices=("brush", "gsplat"), default="brush", help="brush: Brush (Windows/Vulkan, default). gsplat: PyTorch trainer in cloud/gsplat_train.py (Linux + CUDA; used by the Kaggle notebook)")
    ap.add_argument("--alpha-w", type=float, default=0.1, help="gsplat trainer only: weight of the L1 loss between rendered alpha and the matte (0 = plain masked baseline)")
    ap.add_argument("--no-open", action="store_true")
    ap.add_argument("--name", help="job/result folder name (default: the video file name); lets you run the same video with different settings side by side")
    a = ap.parse_args()
    a.no_open_each = len(a.videos) > 1
    results = []
    for v in a.videos:
        p = Path(v.strip('"')).resolve()
        if not p.exists():
            print("not found:", p)
            results.append({"slug": p.name, "ok": False, "error": "file not found"}); continue
        results.append(process(p, a))
    if len(results) > 1:
        lines = ["# batch summary", ""] + [f"- {r['slug']}: " + (f"OK in {r['minutes']} min -> {r['results']}" if r["ok"] else f"FAILED ({r['error']})") for r in results]
        (ROOT / "results").mkdir(exist_ok=True)
        (ROOT / "results" / "batch_summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
        print("\n".join(lines))
    return 0 if all(r["ok"] for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
