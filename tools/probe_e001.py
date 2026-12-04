#!/usr/bin/env python3
"""E-001 matte probe runner.

Runs the planned CorridorKey runs (experiments/E-001/config.json) with explicit
flags and logs wall time, phase times, VRAM, RAM, temp-disk use and frame counts.

Run from the repo root with the ck-env python (venv activated):
    python tools/probe_e001.py check            # preflight + environment capture
    python tools/probe_e001.py prepare          # derive 720p/1080p clips, extract frame 1 for hints
    python tools/probe_e001.py run --dry-run    # print the exact commands, run nothing
    python tools/probe_e001.py run              # run everything that has its inputs
    python tools/probe_e001.py report           # results table from the per-run logs
    python tools/probe_e001.py previews         # input | alpha | fg-over-checker frames to find failures

Standard library only, except `previews` (cv2 + numpy, both already in ck-env).
Measurement limits (also written into every run record):
  - VRAM is whole-GPU nvidia-smi memory.used sampled every ~0.5 s. It includes the
    desktop and other apps (see the idle baseline) and can miss spikes shorter than
    the sampling interval, so the peak is a lower bound.
  - RAM is system-wide used physical memory sampled every 1 s, minus an idle baseline.
  - Phase times come from timestamps on CorridorKey's stdout lines, not from inside it.
"""
from __future__ import annotations

import argparse
import csv
import ctypes
import datetime as dt
import hashlib
import json
import os
import platform
import re
import statistics
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXP = ROOT / "experiments" / "E-001"
CONFIG = EXP / "config.json"
LOGS = EXP / "logs"
OUT_ROOT = ROOT / "out" / "E001"          # 'out*/' is git-ignored upstream
DATA = ROOT / "data"
MIB = 1024 * 1024

MARKERS = {
    "load_weights": r"Loading CorridorKey v2 runtime weights",
    "auto_vram": r"Auto VRAM",
    "rvm_prepass": r"RVM continuous prepass",
    "vfm_prepass": r"frozen VFM prepass",
    "stage1_start": r"Hann stage1:",
    "done": r"wrote \d+ output",
}
OOM_RE = re.compile(r"out of memory|OutOfMemory", re.I)
WINDOW_RE = re.compile(r"window (\d+)/(\d+)")


# ----------------------------------------------------------------- helpers
def now_iso() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def load_config() -> dict:
    with open(CONFIG, encoding="utf-8") as f:
        return json.load(f)


def sh(cmd, timeout=60):
    """Run a command, return (returncode, stdout, stderr). Never raises."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           encoding="utf-8", errors="replace")
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except (OSError, subprocess.TimeoutExpired) as e:
        return -1, "", str(e)


def have(tool: str) -> bool:
    return sh([tool, "-version" if tool.startswith("ff") else "--version"], 15)[0] == 0


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for blk in iter(lambda: f.read(1 << 20), b""):
            h.update(blk)
    return h.hexdigest()


def dir_size_mib(path: Path) -> float:
    total = 0
    try:
        for root, _dirs, files in os.walk(path):
            for name in files:
                try:
                    total += os.path.getsize(os.path.join(root, name))
                except OSError:
                    pass
    except OSError:
        pass
    return total / MIB


def system_ram_mib() -> tuple[float, float]:
    """(used, total) physical memory in MiB, system-wide."""
    if os.name == "nt":
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("sullAvailExtendedVirtual", ctypes.c_ulonglong)]
        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))  # type: ignore[attr-defined]
        return (st.ullTotalPhys - st.ullAvailPhys) / MIB, st.ullTotalPhys / MIB
    info = {}
    with open("/proc/meminfo") as f:
        for line in f:
            k, v = line.split(":")
            info[k] = int(v.split()[0])
    return (info["MemTotal"] - info["MemAvailable"]) / 1024, info["MemTotal"] / 1024


def probe_video(path: Path) -> dict:
    rc, out, err = sh(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
                       "-show_streams", "-of", "json", str(path)], 900)
    if rc != 0:
        raise RuntimeError(f"ffprobe failed on {path}: {err}")
    s = json.loads(out)["streams"][0]
    w, h = int(s["width"]), int(s["height"])
    rot = 0
    if "rotate" in s.get("tags", {}):
        rot = int(float(s["tags"]["rotate"]))
    for sd in s.get("side_data_list", []):
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    if abs(rot) % 180 == 90:
        w, h = h, w
    num, den = s["avg_frame_rate"].split("/")
    fps = float(num) / float(den) if float(den) else 0.0
    return {"width": w, "height": h, "fps": round(fps, 3), "frames": int(s["nb_read_frames"]),
            "codec": s.get("codec_name"), "pix_fmt": s.get("pix_fmt"), "rotation": rot}


def derived_path(clip: dict, short_side: int) -> Path:
    return DATA / "derived" / f"{Path(clip['path']).stem}_{short_side}p.mp4"


def hint_paths(dst: Path) -> tuple[Path, Path]:
    stem = dst.stem
    return DATA / "hints" / f"{stem}_frame1.png", DATA / "hints" / f"{stem}_frame1_matte.png"


def ensure_derived(src: Path, dst: Path, short_side: int) -> dict:
    """Re-encode src so its SHORT side is short_side (all runs use this same path, so
    every arm sees the same kind of re-encode: libx264 CRF 12, yuv420p, rotation baked in)."""
    if not dst.exists():
        s = short_side
        vf = f"scale=w='if(gte(iw,ih),-2,{s})':h='if(gte(iw,ih),{s},-2)':flags=lanczos"
        tmp = dst.with_name(dst.stem + ".part.mp4")
        cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(src), "-vf", vf,
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p",
               "-an", str(tmp)]
        rc, _o, err = sh(cmd, 1800)
        if rc != 0:
            raise RuntimeError(f"ffmpeg failed for {dst.name}: {err}")
        os.replace(tmp, dst)
    return probe_video(dst)


def build_cmd(run: dict, cfg: dict, input_path: Path, out_dir: Path, tmp_dir: Path, hint: Path | None):
    inf = cfg["infer"]
    cmd = [sys.executable, str(ROOT / inf.get("script", "infer.py")),
           "--input", str(input_path), "--output_dir", str(out_dir), "--temp_dir", str(tmp_dir)]
    if inf.get("low_vram", True):
        cmd.append("--low_vram")
    cmd += ["--hann_chunk", str(run["hann_chunk"]), "--hann_stride", str(run["hann_stride"])]
    if hint is not None:
        cmd += ["--hint_first_frame", str(hint), "--hint_quality", str(inf["hint_quality"])]
    if run.get("hint_dir"):
        # per-frame hint (a directory of grayscale PNGs, one per source frame): CorridorKey's --hint_video
        cmd += ["--hint_video", str(ROOT / run["hint_dir"]), "--hint_quality", str(inf["hint_quality"])]
    cmd += ["--outputs", *inf["outputs"], "--output_format", inf["output_format"],
            "--exr_dtype", inf["exr_dtype"], "--seed", str(inf["seed"]),
            "--num_frames", str(inf["num_frames"])]
    cmd += run.get("extra_args", [])
    return cmd


def select_runs(cfg: dict, only: str | None):
    runs = cfg["runs"]
    if only:
        keys = [k.strip() for k in only.split(",") if k.strip()]
        runs = [r for r in runs if any(k in r["id"] for k in keys)]
    return runs


def resolve_inputs(run: dict, cfg: dict):
    """Return (clip_src, derived_dst, hint_matte_or_None, skip_reason_or_None)."""
    clip = cfg["clips"][run["clip"]]
    src = ROOT / clip["path"]
    dst = derived_path(clip, run["short_side"])
    if not src.exists():
        return src, dst, None, f"clip missing: {clip['path']}"
    hint = None
    if run.get("hint"):
        _frame1, hint = hint_paths(dst)
        if not hint.exists():
            return src, dst, hint, f"hint matte missing: {hint.relative_to(ROOT)} (run `prepare`, paint it, save it there)"
    if run.get("hint_dir"):
        hd = ROOT / run["hint_dir"]
        if not hd.is_dir() or not any(hd.glob("*.png")):
            return src, dst, None, f"hint frame directory missing or empty: {run['hint_dir']}"
    return src, dst, hint, None


def hint_dir_sha(rel: str) -> str:
    """Manifest hash of a hint frame directory: sha256 over 'name sha256' lines of all PNGs, sorted."""
    import hashlib
    lines = [f"{f.name} {sha256_file(f)}" for f in sorted((ROOT / rel).glob("*.png"))]
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


# ------------------------------------------------------------- environment
def capture_env(hash_weights: bool) -> dict:
    env = {"captured": now_iso(), "platform": platform.platform(), "machine": platform.machine(),
           "python": sys.version.split()[0], "python_exe": sys.executable,
           "in_venv": sys.prefix != sys.base_prefix}
    used, total = system_ram_mib()
    env["ram_total_mib"] = round(total)
    rc, out, _ = sh(["nvidia-smi", "--query-gpu=name,driver_version,memory.total,power.limit",
                     "--format=csv,noheader"])
    env["gpu"] = out if rc == 0 else None
    rc, out, _ = sh(["nvidia-smi"])
    m = re.search(r"CUDA Version:\s*([\d.]+)", out) if rc == 0 else None
    env["driver_cuda_version"] = m.group(1) if m else None
    code = ("import json,torch;print(json.dumps({'torch':torch.__version__,'cuda_build':torch.version.cuda,"
            "'cuda_available':torch.cuda.is_available(),"
            "'device':torch.cuda.get_device_name(0) if torch.cuda.is_available() else None}))")
    rc, out, err = sh([sys.executable, "-c", code], 120)
    try:
        env["torch"] = json.loads(out.splitlines()[-1]) if rc == 0 else {"error": err[-300:]}
    except (ValueError, IndexError):
        env["torch"] = {"error": (out or err)[-300:]}
    rc, out, _ = sh(["ffmpeg", "-version"])
    env["ffmpeg"] = out.splitlines()[0] if rc == 0 and out else None
    rc, out, _ = sh(["git", "-C", str(ROOT), "rev-parse", "HEAD"])
    if rc == 0:
        env["git_head"] = out
        env["git_dirty"] = bool(sh(["git", "-C", str(ROOT), "status", "--porcelain"])[1])
    else:
        env["git_head"] = None
    env["infer_py_sha256"] = sha256_file(ROOT / "infer.py") if (ROOT / "infer.py").exists() else None
    h = hashlib.sha256()
    for p in sorted((ROOT / "corridorkey").glob("*.py")):
        h.update(p.name.encode())
        h.update(sha256_file(p).encode())
    env["corridorkey_pkg_sha256"] = h.hexdigest()
    env["weights"] = []
    for p in sorted((ROOT / "weights").glob("*.safetensors")):
        item = {"name": p.name, "bytes": p.stat().st_size}
        if hash_weights:
            item["sha256"] = sha256_file(p)
        env["weights"].append(item)
    return env


def cmd_check(args) -> int:
    cfg = load_config()
    ok = True

    def line(good, msg):
        nonlocal ok
        ok = ok and good
        print(("[ ok ] " if good else "[FAIL] ") + msg)

    line(sys.prefix != sys.base_prefix, f"virtual env active ({sys.executable})")
    for tool in ("ffmpeg", "ffprobe", "nvidia-smi", "git"):
        line(have(tool) if tool != "nvidia-smi" else sh(["nvidia-smi", "-L"])[0] == 0, f"{tool} on PATH")
    rc, out, err = sh([sys.executable, "-c", "import torch;print(torch.cuda.is_available())"], 120)
    line(rc == 0 and out.strip().endswith("True"), "torch imports and sees a CUDA GPU")
    line(any((ROOT / "weights").glob("*.safetensors")), "CorridorKey weights in weights/*.safetensors")
    for sub in ("cradio", "moge", "rvm"):
        d = ROOT / "vfms" / sub
        line(d.is_dir() and any(p.name != ".gitkeep" for p in d.rglob("*") if p.is_file()),
             f"foundation model files in vfms/{sub}")
    for cid, clip in cfg["clips"].items():
        present = (ROOT / clip["path"]).exists()
        tag = "required" if clip.get("required") else "optional"
        if present or clip.get("required"):
            line(present, f"clip {cid} ({tag}): {clip['path']}")
        else:
            print(f"[skip] clip {cid} ({tag}): {clip['path']} not present")
    if args.dry_run:
        print("dry run: environment not written")
        return 0 if ok else 1
    LOGS.mkdir(parents=True, exist_ok=True)
    env = capture_env(args.hash_weights)
    (LOGS / "env.json").write_text(json.dumps(env, indent=2), encoding="utf-8")
    rc, out, _ = sh([sys.executable, "-m", "pip", "freeze"], 120)
    (LOGS / "pip_freeze.txt").write_text(out + "\n", encoding="utf-8")
    print(f"wrote {LOGS / 'env.json'} and pip_freeze.txt")
    print(f"GPU: {env['gpu']} | driver CUDA: {env['driver_cuda_version']} | torch: {env['torch']}")
    return 0 if ok else 1


# ----------------------------------------------------------------- prepare
def cmd_prepare(args) -> int:
    cfg = load_config()
    DATA.joinpath("derived").mkdir(parents=True, exist_ok=True)
    DATA.joinpath("hints").mkdir(parents=True, exist_ok=True)
    metas: dict[Path, dict] = {}
    for run in select_runs(cfg, args.only):
        clip = cfg["clips"][run["clip"]]
        src, dst = ROOT / clip["path"], derived_path(clip, run["short_side"])
        if not src.exists():
            print(f"[skip] {run['id']}: {clip['path']} not found")
            continue
        if dst not in metas:
            metas[dst] = ensure_derived(src, dst, run["short_side"])
            m = metas[dst]
            print(f"[ ok ] {dst.relative_to(ROOT)}: {m['width']}x{m['height']} {m['frames']} frames @ {m['fps']} fps")
            if m["frames"] > 400:
                print(f"       warning: {m['frames']} frames is long for a 4 GB GPU; consider a shorter clip")
        meta = metas[dst]
        if run.get("hint"):
            frame1, matte = hint_paths(dst)
            if not frame1.exists():
                sh(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(dst),
                    "-frames:v", "1", str(frame1)], 120)
            state = "present" if matte.exists() else "MISSING"
            print(f"       {run['id']} hint: paint a matte (white = subject, black = background, grayscale PNG, "
                  f"exactly {meta['width']}x{meta['height']}) over {frame1.relative_to(ROOT)}\n"
                  f"             save as {matte.relative_to(ROOT)}  [{state}]")
    return 0


# --------------------------------------------------------------------- run
class Tee(threading.Thread):
    def __init__(self, stream, log_path: Path, t0: float):
        super().__init__(daemon=True)
        self.stream, self.log_path, self.t0 = stream, log_path, t0
        self.markers: dict[str, float] = {}
        self.last_window: tuple[int, int] | None = None
        self.oom = False
        self.tail: deque[str] = deque(maxlen=25)

    def run(self):
        with open(self.log_path, "w", encoding="utf-8", errors="replace") as lf:
            for line in self.stream:
                t = time.time() - self.t0
                lf.write(f"[{t:8.1f}s] {line}")
                lf.flush()
                s = line.rstrip()
                if s:
                    self.tail.append(s)
                for name, rx in MARKERS.items():
                    if name not in self.markers and re.search(rx, line):
                        self.markers[name] = round(t, 1)
                m = WINDOW_RE.search(line)
                if m:
                    self.last_window = (int(m.group(1)), int(m.group(2)))
                if OOM_RE.search(line):
                    self.oom = True


def start_gpu_logger(path: Path):
    try:
        fh = open(path, "w", encoding="utf-8")
        p = subprocess.Popen(
            ["nvidia-smi", "--query-gpu=timestamp,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw",
             "--format=csv,noheader,nounits", "-lms", "500"], stdout=fh, stderr=subprocess.STDOUT)
        return p, fh
    except OSError:
        return None, None


def read_gpu_csv(path: Path):
    rows = []
    if not path.exists():
        return rows
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) >= 3:
            try:
                rows.append((float(parts[1]), float(parts[2])))
            except ValueError:
                pass
    return rows


def archive_previous(rid: str) -> None:
    """Move a previous attempt's outputs and records aside so stale files never leak into this run's counts."""
    ts = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    out_dir = OUT_ROOT / rid
    if out_dir.exists() and any(out_dir.iterdir()):
        dst = OUT_ROOT / "_prev" / f"{rid}_{ts}"
        dst.parent.mkdir(parents=True, exist_ok=True)
        out_dir.rename(dst)
        print(f"       previous output moved to {dst.relative_to(ROOT)}")
    hist = LOGS / "history"
    for suffix in (".json", ".log", "_gpu.csv"):
        f = LOGS / f"{rid}{suffix}"
        if f.exists():
            hist.mkdir(parents=True, exist_ok=True)
            f.rename(hist / f"{rid}_{ts}{suffix}")


def execute(run: dict, cfg: dict, derived: Path, hint: Path | None, timeout_s: float) -> dict:
    rid = run["id"]
    archive_previous(rid)
    out_dir, tmp_dir = OUT_ROOT / rid, OUT_ROOT / "_tmp" / rid
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    cmd = build_cmd(run, cfg, derived, out_dir, tmp_dir, hint)
    meta = probe_video(derived)
    n_cfg = cfg["infer"]["num_frames"]
    expected = meta["frames"] if n_cfg < 0 else min(n_cfg, meta["frames"])

    gpu_csv = LOGS / f"{rid}_gpu.csv"
    gpu_proc, gpu_fh = start_gpu_logger(gpu_csv)
    if gpu_proc is None:
        print("       WARNING: nvidia-smi not found, VRAM will not be logged for this run")
    for _ in range(12):                               # wait for nvidia-smi's first sample (slow to start on Windows)
        if gpu_proc is None or read_gpu_csv(gpu_csv):
            break
        time.sleep(0.5)
    time.sleep(2.5)                                   # idle baseline samples
    n_base = len(read_gpu_csv(gpu_csv))
    ram_base, _ram_total = system_ram_mib()
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")

    t0 = time.time()
    started = now_iso()
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                            encoding="utf-8", errors="replace", env=env, cwd=str(ROOT))
    tee = Tee(proc.stdout, LOGS / f"{rid}.log", t0)
    tee.start()
    ram_peak, tmp_peak, tick, timed_out = ram_base, 0.0, 0, False
    while proc.poll() is None:
        time.sleep(1.0)
        tick += 1
        ram_peak = max(ram_peak, system_ram_mib()[0])
        if tick % 2 == 0:
            tmp_peak = max(tmp_peak, dir_size_mib(tmp_dir))
        if time.time() - t0 > timeout_s:
            timed_out = True
            proc.kill()
    wall = time.time() - t0
    tee.join(timeout=15)
    time.sleep(1.0)
    if gpu_proc is not None:
        gpu_proc.terminate()
        gpu_proc.wait(timeout=10)
        gpu_fh.close()

    samples = read_gpu_csv(gpu_csv)
    base = [m for m, _t in samples[:n_base]]
    during = [m for m, _t in samples[n_base:]]
    vram = {"samples": len(during), "total_mib": samples[0][1] if samples else None}
    if during:
        vram["peak_used_mib"] = max(during)
    if base:
        vram["idle_baseline_mib"] = statistics.median(base)
        if during:
            vram["peak_above_idle_mib"] = max(during) - vram["idle_baseline_mib"]

    alpha = sorted(out_dir.glob("*_alpha_exr/alpha_*.exr"))
    fg = sorted(out_dir.glob("*_fg_exr/fg_*.exr"))
    stage2 = None
    if len(alpha) > 1:
        mt = [p.stat().st_mtime for p in alpha]
        stage2 = {"first_output_s": round(min(mt) - t0, 1),
                  "seconds_per_frame": round((max(mt) - min(mt)) / (len(alpha) - 1), 3)}
    mk = tee.markers
    phases = {}
    if "rvm_prepass" in mk and "stage1_start" in mk:
        phases["prepass_s"] = round(mk["stage1_start"] - mk["rvm_prepass"], 1)
    if "stage1_start" in mk and stage2:
        phases["stage1_s"] = round(stage2["first_output_s"] - mk["stage1_start"], 1)
    if stage2:
        phases["stage2_s"] = round(wall - stage2["first_output_s"], 1)

    rc = proc.returncode
    if timed_out:
        status = "timeout"
    elif rc != 0:
        status = "oom" if tee.oom else "failed"
    elif len(alpha) != expected or len(fg) != expected:
        status = "frame_mismatch"
    else:
        status = "ok"

    rec = {
        "run_id": rid, "experiment": cfg["experiment"], "status": status, "exit_code": rc,
        "started": started, "wall_s": round(wall, 1),
        "seconds_per_frame_total": round(wall / max(1, len(alpha)), 3) if alpha else None,
        "frames": {"input": meta["frames"], "expected": expected, "alpha": len(alpha), "fg": len(fg)},
        "input": {"path": str(derived.relative_to(ROOT)), "sha256": sha256_file(derived),
                  "width": meta["width"], "height": meta["height"], "fps": meta["fps"]},
        "clip": run["clip"], "short_side": run["short_side"],
        "window": {"hann_chunk": run["hann_chunk"], "hann_stride": run["hann_stride"]},
        "hint": str(hint.relative_to(ROOT)) if hint else run.get("hint_dir"),
        "hint_quality": cfg["infer"]["hint_quality"] if (hint or run.get("hint_dir")) else None,
        "hint_sha256": sha256_file(hint) if hint else (hint_dir_sha(run["hint_dir"]) if run.get("hint_dir") else None),
        "cmd": cmd, "markers_s": mk, "phases": phases, "stage2": stage2,
        "last_window": tee.last_window, "vram_mib": vram,
        "ram_mib": {"idle_baseline": round(ram_base), "peak_used": round(ram_peak),
                    "peak_above_idle": round(ram_peak - ram_base)},
        "temp_dir_peak_mib": round(tmp_peak, 1),
        "output_dir_mib": round(dir_size_mib(out_dir), 1),
        "log_tail": list(tee.tail) if status != "ok" else [],
        "measurement_notes": "VRAM: whole-GPU nvidia-smi samples ~0.5 s, lower-bound peak. RAM: system-wide, 1 s. "
                             "Phase times: stdout timestamps. See tools/probe_e001.py docstring.",
    }
    (LOGS / f"{rid}.json").write_text(json.dumps(rec, indent=2), encoding="utf-8")
    return rec


def cmd_run(args) -> int:
    cfg = load_config()
    runs = select_runs(cfg, args.only)
    skipped_required, broken = 0, 0
    for run in runs:
        rid = run["id"]
        src, derived, hint, reason = resolve_inputs(run, cfg)
        prev = LOGS / f"{rid}.json"
        if reason:
            print(f"[skip] {rid}: {reason}")
            skipped_required += bool(run.get("required"))
            continue
        if prev.exists() and not args.force and json.loads(prev.read_text())["status"] == "ok":
            print(f"[done] {rid}: already ok (use --force to repeat)")
            continue
        if args.dry_run:
            cmd = build_cmd(run, cfg, derived, OUT_ROOT / rid, OUT_ROOT / "_tmp" / rid, hint)
            print(f"[plan] {rid}\n       " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
            continue
        print(f"[run ] {rid} ...", flush=True)
        ensure_derived(src, derived, run["short_side"])
        rec = execute(run, cfg, derived, hint, args.timeout_min * 60)
        v = rec["vram_mib"]
        print(f"[{rec['status']:>5}] {rid}: {rec['wall_s']}s, frames in/alpha/fg = "
              f"{rec['frames']['input']}/{rec['frames']['alpha']}/{rec['frames']['fg']}, "
              f"VRAM peak {v.get('peak_used_mib')} MiB (idle {v.get('idle_baseline_mib')})")
        broken += rec["status"] in ("failed", "timeout", "frame_mismatch")
        if rec["status"] != "ok":
            print("       last log lines:\n         " + "\n         ".join(rec["log_tail"][-8:]))
    return 1 if broken else (2 if skipped_required else 0)


# ------------------------------------------------------------------ report
def cmd_report(args) -> int:
    cfg = load_config()
    rows = []
    for run in select_runs(cfg, args.only):
        p = LOGS / f"{run['id']}.json"
        if p.exists():
            rows.append(json.loads(p.read_text(encoding="utf-8")))
    if not rows:
        print("no run records yet")
        return 1
    head = ["run", "res", "window", "hint", "frames in/a/fg", "wall s", "s/frame (total)",
            "prepass s", "stage1 s", "stage2 s", "VRAM idle MiB", "VRAM peak MiB", "RAM +MiB", "temp peak MiB", "status"]
    table = []
    for r in rows:
        v, ph, f = r["vram_mib"], r["phases"], r["frames"]
        table.append([r["run_id"], f"{r['input']['width']}x{r['input']['height']}",
                      f"{r['window']['hann_chunk']}/{r['window']['hann_stride']}", "yes" if r["hint"] else "no",
                      f"{f['input']}/{f['alpha']}/{f['fg']}", r["wall_s"], r["seconds_per_frame_total"],
                      ph.get("prepass_s"), ph.get("stage1_s"), ph.get("stage2_s"),
                      v.get("idle_baseline_mib"), v.get("peak_used_mib"), r["ram_mib"]["peak_above_idle"],
                      r["temp_dir_peak_mib"], r["status"]])
    with open(LOGS / "results.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(head)
        w.writerows(table)
    md = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    md += ["| " + " | ".join("" if c is None else str(c) for c in row) + " |" for row in table]
    text = "\n".join(md)
    (LOGS / "results.md").write_text(text + "\n", encoding="utf-8")
    print(text)
    print(f"\nwrote {LOGS / 'results.md'} and results.csv. Idle VRAM is the desktop/other apps; the peak is whole-GPU.")
    return 0


# ---------------------------------------------------------------- previews
def cmd_previews(args) -> int:
    os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
    import cv2
    import numpy as np

    def to_srgb(x):
        x = np.clip(x, 0, 1)
        return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)

    cfg = load_config()
    for run in select_runs(cfg, args.only):
        p = LOGS / f"{run['id']}.json"
        if not p.exists():
            continue
        rec = json.loads(p.read_text(encoding="utf-8"))
        out_dir = OUT_ROOT / run["id"]
        alpha = sorted(out_dir.glob("*_alpha_exr/alpha_*.exr"))
        fg = sorted(out_dir.glob("*_fg_exr/fg_*.exr"))
        if not alpha or len(alpha) != len(fg):
            print(f"[skip] {run['id']}: no complete alpha/fg sequence")
            continue
        pdir = out_dir / "previews"
        pdir.mkdir(exist_ok=True)
        # diagnostic series per frame (NOT a quality metric): mean alpha and share of semi-transparent pixels
        stats = []
        for i, ap in enumerate(alpha):
            a = cv2.imread(str(ap), cv2.IMREAD_UNCHANGED).astype(np.float32)
            if a.ndim == 3:
                a = a[..., 0]
            stats.append((i, float(a.mean()), float(((a > 0.02) & (a < 0.98)).mean())))
        with open(pdir / "alpha_stats.csv", "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["frame", "mean_alpha", "frac_semi_transparent"])
            w.writerows(stats)
        idx = sorted({int(round(k)) for k in np.linspace(0, len(alpha) - 1, args.count)})
        cap = cv2.VideoCapture(str(ROOT / rec["input"]["path"]))
        for i in idx:
            cap.set(cv2.CAP_PROP_POS_FRAMES, i)
            ok, rgb = cap.read()
            if not ok:
                continue
            h, w_ = rgb.shape[:2]
            a = cv2.imread(str(alpha[i]), cv2.IMREAD_UNCHANGED).astype(np.float32)
            if a.ndim == 3:
                a = a[..., 0]
            f_lin = cv2.imread(str(fg[i]), cv2.IMREAD_UNCHANGED).astype(np.float32)[..., :3]
            yy, xx = np.mgrid[0:h, 0:w_]
            checker = (((yy // 32) + (xx // 32)) % 2).astype(np.float32) * 0.2 + 0.3
            comp = f_lin * a[..., None] + checker[..., None] * (1 - a[..., None])
            comp8 = (to_srgb(comp) * 255 + 0.5).astype(np.uint8)
            a8 = np.repeat((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)[..., None], 3, axis=2)
            panel = np.hstack([rgb, a8, comp8])
            sc = args.height / h
            panel = cv2.resize(panel, (int(panel.shape[1] * sc), args.height), interpolation=cv2.INTER_AREA)
            cv2.putText(panel, f"{run['id']}  frame {i}  [input | alpha | fg over checker]", (8, 20),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 255), 1, cv2.LINE_AA)
            cv2.imwrite(str(pdir / f"f{i:05d}.png"), panel)
        cap.release()
        print(f"[ ok ] {run['id']}: {len(idx)} previews + alpha_stats.csv in {pdir.relative_to(ROOT)}")
    print("Pick >=3 failure frames per clip and copy them to experiments/E-001/figures/ (upstream .gitignore "
          "is overridden for that folder).")
    return 0


# -------------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("check", help="preflight and environment capture")
    p.add_argument("--hash-weights", action="store_true", help="also SHA-256 the weights (slow, about 1 min)")
    p.add_argument("--dry-run", action="store_true", help="checks only, write nothing")
    p = sub.add_parser("prepare", help="derive clips, extract frame 1 for hints")
    p.add_argument("--only")
    p = sub.add_parser("run", help="run the probe")
    p.add_argument("--only", help="comma list of substrings of run ids, e.g. A_720,B_720")
    p.add_argument("--force", action="store_true", help="repeat runs that already finished ok")
    p.add_argument("--dry-run", action="store_true", help="print commands, run nothing")
    p.add_argument("--timeout-min", type=float, default=120, help="kill a run after this many minutes")
    p = sub.add_parser("report", help="results table from run records")
    p.add_argument("--only")
    p = sub.add_parser("previews", help="review frames and alpha diagnostics")
    p.add_argument("--only")
    p.add_argument("--count", type=int, default=8, help="frames per run")
    p.add_argument("--height", type=int, default=360)
    args = ap.parse_args()
    return {"check": cmd_check, "prepare": cmd_prepare, "run": cmd_run,
            "report": cmd_report, "previews": cmd_previews}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
