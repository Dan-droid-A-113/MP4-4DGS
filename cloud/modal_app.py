"""majja3d on a Modal GPU (pay per second, scales to zero; the Starter plan's monthly free credit covers roughly 30 scans).

Entry points:
  poll_uploads - runs on its own every 2 minutes once deployed: picks up new uploads and spawns run_scan for them.
  run_scan  - used by the hosted web app. Deployed once (`modal deploy cloud/modal_app.py`, done by
              .github/workflows/modal-deploy.yml); cloud/supabase_worker.py spawns it for each uploaded scan. It downloads the
              video from Supabase, runs the pipeline, uploads alpha clean / alpha / rgb + a thumbnail and marks the scan done.
              Needs the Modal secret "majja3d-supabase" (SUPABASE_URL, SUPABASE_SERVICE_KEY); the deploy workflow creates it.
  run_job   - used by the laptop app (Pipeline tab -> Run on -> Modal GPU):
              modal run cloud/modal_app.py --video "C:\\path\\clip.mp4" --name myclip --args-json "[\\"--target=red mug\\"]"
              Results land in results/<name>_modal/ like a Kaggle or local run.

The image downloads about 5 GB of model weights once at build time and compiles gsplat's CUDA kernels once, so a scan starts in seconds."""
import json, os, re, shutil, subprocess, sys, tempfile, time, zipfile
from pathlib import Path
import modal

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
GPU = os.environ.get("MAJJA_MODAL_GPU", "L4")      # 24 GB, about $0.80/h. "T4" (16 GB) is cheaper and slower.
APP = "/app"

if modal.is_local():
    reqs = [l for l in (ROOT / "requirements.txt").read_text().splitlines() if l.strip() and not l.lower().startswith("torch")]
    image = (
        modal.Image.from_registry("nvidia/cuda:12.8.1-cudnn-devel-ubuntu24.04", add_python="3.12")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0t64", "ninja-build", "build-essential")
        .env({"PYTHONUNBUFFERED": "1", "TORCH_CUDA_ARCH_LIST": "7.5;8.6;8.9", "MAJJA_EXH_MAX": "800", "MAJJA_EXH_FIRST": "1"})
        .pip_install("torch==2.9.1", "torchvision==0.24.1", index_url="https://download.pytorch.org/whl/cu128")
        .pip_install(*reqs, "requests", "jaxtyping", "rich", "ninja")
        .run_commands("pip install pycolmap-cuda12 || pip install pycolmap")
        # gsplat: prebuilt wheel when one exists for this torch/CUDA, otherwise build; then compile/load the kernels once on a GPU
        .run_commands("pip install --no-deps --only-binary=:all: gsplat --index-url https://docs.gsplat.studio/whl/pt29cu128 || pip install gsplat")
        .add_local_file(HERE / "gs_test.py", "/opt/gs_test.py", copy=True)
        .run_commands("python /opt/gs_test.py", gpu=GPU)
        # weights baked in (CorridorKey + 3 foundation models at pinned revisions, about 5 GB); code is added after, so edits don't refetch them
        .add_local_dir(ROOT / "scripts", f"{APP}/scripts", copy=True)
        .run_commands(f"cd {APP} && python scripts/download_weights.py")
        # X11 libraries pycolmap's C++ core links against (missing from the CUDA base image); check the import at build time
        .apt_install("libsm6", "libxext6", "libxrender1", "libice6")
        .run_commands("python -c \"import pycolmap; print('pycolmap', pycolmap.__version__)\"")
        .add_local_file(ROOT / "infer.py", f"{APP}/infer.py")
        .add_local_dir(ROOT / "corridorkey", f"{APP}/corridorkey", ignore=["**/__pycache__"])
        .add_local_dir(ROOT / "tools", f"{APP}/tools", ignore=["**/__pycache__", "*.bat", "*.exe"])
        .add_local_dir(ROOT / "cloud", f"{APP}/cloud", ignore=["**/__pycache__", "_runs", "_ctx", "*.ipynb"])
        .add_local_dir(ROOT / "third_party" / "MoGe", f"{APP}/third_party/MoGe", ignore=["**/__pycache__"])
    )
else:
    image = modal.Image.debian_slim()     # inside the container the real image is already in place

# a small CPU image for the upload poller: no GPU, no weights
poll_image = (modal.Image.debian_slim(python_version="3.12").pip_install("requests", "numpy", "pillow", "modal")
              .add_local_file(HERE / "supabase_worker.py", "/root/cloud/supabase_worker.py")
              .add_local_file(HERE / "make_web_schema.py", "/root/cloud/make_web_schema.py")       # option whitelist for new scans
              .add_local_file(HERE.parent / "ui" / "majja3d" / "server.py", "/root/ui/majja3d/server.py")) \
    if modal.is_local() else modal.Image.debian_slim()

# the owner's dashboard: a small web app, no GPU, no weights
admin_image = (modal.Image.debian_slim(python_version="3.12").pip_install("fastapi[standard]", "requests", "pyjwt[crypto]")
               .add_local_file(HERE / "admin_stats.py", "/root/cloud/admin_stats.py")) \
    if modal.is_local() else modal.Image.debian_slim()

app = modal.App("majja3d")


@app.function(image=admin_image, secrets=[modal.Secret.from_name("majja3d-supabase"), modal.Secret.from_name("majja3d-admin")],
              max_containers=1, cpu=0.125, memory=256, scaledown_window=10, timeout=60)
@modal.asgi_app(label="majja3d-admin")
def admin_api():
    """Modal usage, and each account's credits and storage, for the site's Dashboard page. Answers only the owner's Google sign-in
    (cloud/admin_stats.py); one small container at most, gone ten seconds after the last request."""
    sys.path.insert(0, "/root/cloud")
    import admin_stats
    return admin_stats.make_app()


@app.function(image=poll_image, secrets=[modal.Secret.from_name("majja3d-supabase")], schedule=modal.Period(minutes=2), timeout=300,
              cpu=0.125, memory=256,      # the smallest container Modal offers
              scaledown_window=2)         # stop right after each check: by default a container idles, billed, for a minute after its work,
                                          # which made this poller the app's largest cost (about $0.16 a day with no scans at all)
def poll_uploads():
    """Every 2 minutes: start a GPU run for each newly uploaded scan and catch runs that died. Costs a few seconds of CPU."""
    sys.path.insert(0, "/root/cloud")
    import supabase_worker
    supabase_worker.main()
vol = modal.Volume.from_name("majja3d-data", create_if_missing=True)


def pipeline(video, name, args, out, on_line=None):
    """Run tools/pipeline.py and lay out the result like a Kaggle pull: out/*.ply and out/cloud_run/{results,reports,renders,...}.
    Every output line is also handed to on_line (live progress for the site). Returns the pipeline's exit code."""
    root = Path(APP); run = out / "cloud_run"; run.mkdir(parents=True, exist_ok=True)
    # the pipeline (ffmpeg, COLMAP, the models) reads an uploaded file and has no use for the database key: keep it out of its reach
    env = {k: v for k, v in os.environ.items() if not k.startswith("SUPABASE_")}; env["MAJJA_PY"] = sys.executable
    cmd = [sys.executable, str(root / "tools" / "pipeline.py"), str(video), "--trainer", "gsplat", "--sfm", "pycolmap", "--no-open", "--name", name] + list(args)
    print("RUN", " ".join(cmd), flush=True)
    with open(run / "pipeline_stdout.log", "w") as lf:
        p = subprocess.Popen(cmd, cwd=str(root), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        for line in p.stdout:
            print(line, end="", flush=True); lf.write(line)
            if on_line:
                try: on_line(line)
                except Exception: pass  # noqa  (progress is a nicety: it must never stop a run)
        rc = p.wait()
    (run / "exit_code.txt").write_text(str(rc))
    res, job = root / "results" / name, root / "jobs" / name
    if rc == 0 and res.exists():
        # stand the scan upright: COLMAP's axes are arbitrary, the real up comes from the camera path (cloud/orient.py).
        # A scan it cannot judge is left exactly as it was.
        try:
            sys.path.insert(0, str(root / "cloud")); import orient
            info = orient.level_files(job / "colmap" / "best" / "images.txt", sorted(res.glob("*.ply")))
            print("ORIENT", json.dumps({k: info[k] for k in ("tilt_deg", "method", "files")}), flush=True)
        except Exception as e:  # noqa
            info = {"skipped": str(e)[:200]}; print("ORIENT skipped:", e, flush=True)
        (run / "orient.json").write_text(json.dumps(info))
    if res.exists():
        shutil.copytree(res, run / "results", dirs_exist_ok=True)
        for f in res.glob("*.ply"): shutil.copy(f, out / f.name)
    for rel in ("pipeline.log", "state.json", "config.json", "poses.json", "report.json", "train.json", "status.json"):
        if (job / rel).exists(): shutil.copy(job / rel, run / rel)
    if (job / "reports").exists(): shutil.copytree(job / "reports", run / "reports", dirs_exist_ok=True)
    evs = sorted((job / "brush_out" / "alpha").glob("eval_*/*.png"))
    if evs:
        (run / "renders").mkdir(exist_ok=True)
        for i in sorted({0, len(evs) // 3, len(evs) // 2, 2 * len(evs) // 3}): shutil.copy(evs[i], run / "renders" / evs[i].name)
    return rc


@app.function(image=image, gpu=GPU, timeout=3 * 3600, secrets=[modal.Secret.from_name("majja3d-supabase")], max_containers=2)
def run_scan(s: dict, args: list) -> dict:
    sys.path.insert(0, f"{APP}/cloud")
    import supabase_worker as w
    sid, t0 = s["id"], time.time()
    tmp = Path(tempfile.mkdtemp())
    facts = {"backend": "modal", "gpu": GPU}                 # goes into the metrics however the run ends; progress_reporter adds video_seconds
    ended = "failed"
    try:
        if not w.video_ok(s): raise RuntimeError("the video path is not this scan's own upload")
        if w.gone(sid): print("the scan was deleted before the run began", flush=True); return {"ok": False, "seconds": round(time.time() - t0)}
        w.patch(sid, status="running", error=None)
        ext =(s.get("video_path") or "x.mp4").rsplit(".", 1)[-1]
        vid = tmp / f"{w.kname(sid)}.{ext}"
        w.download("videos", s["video_path"], vid)
        out = tmp / "out"
        rc = pipeline(vid, w.kname(sid), args, out, on_line=w.progress_reporter(sid, facts))
        ended = "done" if rc == 0 else "failed"
        if w.gone(sid): print("the scan was deleted during the run: nothing is uploaded", flush=True); return {"ok": rc == 0, "seconds": round(time.time() - t0)}
        w.patch(sid, status="fetching")
        w.publish(s, out, rc, extra={**facts, "gpu_seconds": round(time.time() - t0)})
        return {"ok": rc == 0, "seconds": round(time.time() - t0)}
    except Exception as e:  # noqa
        print("run_scan failed:", repr(e), flush=True); ended = "failed"
        w.patch(sid, status="failed", error=f"The run stopped: {str(e)[:300]}", metrics={**facts, "gpu_seconds": round(time.time() - t0)})
        raise
    finally:
        w.settle(sid, ended, time.time() - t0, facts.get("video_seconds"))      # only does something when the scan was deleted
        shutil.rmtree(tmp, ignore_errors=True)


@app.function(image=image, gpu=GPU, timeout=4 * 3600, volumes={"/data": vol})
def run_job(name: str, video_rel: str, args: list) -> str:
    out = Path(f"/data/out/{name}"); shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
    rc = pipeline(f"/data/{video_rel}", name, args, out / "_x")
    with zipfile.ZipFile(out / "majja_results.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for f in (out / "_x" / "cloud_run").rglob("*"):
            if f.is_file(): z.write(f, f.relative_to(out / "_x" / "cloud_run").as_posix())
    shutil.rmtree(out / "_x", ignore_errors=True)
    vol.commit()
    print("pipeline exit code", rc)
    return f"out/{name}/majja_results.zip"


@app.local_entrypoint()
def main(video: str, name: str = "", args_json: str = "[]"):
    v = Path(video).resolve()
    if not v.exists():
        raise SystemExit(f"video not found: {v}")
    name = re.sub(r"[^a-z0-9]+", "-", (name or v.stem).lower()).strip("-")[:40] or "run"
    args = json.loads(args_json)
    print(f"uploading {v.name} ({v.stat().st_size / 1e6:.0f} MB) to the Modal volume")
    with vol.batch_upload(force=True) as b:
        b.put_file(str(v), f"/in/{name}/{v.name}")
    zrel = run_job.remote(name, f"in/{name}/{v.name}", args)
    dest = ROOT / "results" / f"{name}_modal"; dest.mkdir(parents=True, exist_ok=True)
    zp = dest / "cloud_run.zip"
    with open(zp, "wb") as fh:
        for chunk in vol.read_file(zrel):
            fh.write(chunk)
    stage = dest / "cloud_run"; shutil.rmtree(stage, ignore_errors=True); zipfile.ZipFile(zp).extractall(stage); zp.unlink()
    if (stage / "results").exists():
        for f in (stage / "results").glob("*"):
            shutil.copy(f, dest / f.name)
    print("results:", dest, sorted(p.name for p in dest.glob("*.ply")))
    ec = (stage / "exit_code.txt").read_text().strip() if (stage / "exit_code.txt").exists() else "?"
    if ec != "0":
        raise SystemExit(f"the pipeline exited with code {ec}; read {stage / 'pipeline_stdout.log'}")
