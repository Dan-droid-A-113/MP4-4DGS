"""Run one majja3d job on a Modal GPU (pay per second, scales to zero). UNTESTED: written without a Modal account; Modal's API moves, so check
https://modal.com/docs if a call below is rejected.
One-time:   pip install modal   then   modal setup      (you log in in the browser; nothing is stored by Claude)
Run:        modal run cloud/modal_app.py --video "C:\\path\\clip.mp4" --name myclip --args-json "[\\"--target=red mug\\"]"
Results land in results/<name>/ exactly like a Kaggle or local run. The image is built from cloud/Dockerfile (first build downloads ~5 GB of weights, then cached)."""
import json, re, shutil, subprocess, sys, zipfile
from pathlib import Path
import modal

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CTX = HERE / "_ctx"
GPU = "L4"          # 24 GB. "T4" is cheaper and also works (16 GB); "A10G"/"A100" for bigger scenes


def stage_context():
    """Copy only the code into a clean build context (the workspace itself holds many GB of weights, jobs and venvs)."""
    shutil.rmtree(CTX, ignore_errors=True); CTX.mkdir()
    for d in ("tools", "cloud", "corridorkey", "scripts", "third_party/MoGe"):
        shutil.copytree(ROOT / d, CTX / d, ignore=shutil.ignore_patterns("__pycache__", "_runs", "_ctx", "*.bat", "*.exe", "*.pyc", "*.ipynb"))
    for f in ("infer.py", "requirements.txt"):
        shutil.copy(ROOT / f, CTX / f)
    shutil.copy(HERE / "Dockerfile", CTX / "Dockerfile")


app = modal.App("majja3d")
vol = modal.Volume.from_name("majja3d-data", create_if_missing=True)
if modal.is_local():
    stage_context()
    image = modal.Image.from_dockerfile(str(CTX / "Dockerfile"), context_dir=str(CTX))
else:
    image = modal.Image.debian_slim()     # inside the container the real image is already in place


@app.function(image=image, gpu=GPU, timeout=4 * 3600, volumes={"/data": vol})
def run_job(name: str, video_rel: str, args: list) -> str:
    out = f"/data/out/{name}"
    rc = subprocess.run(["/opt/venv/bin/python", "/app/cloud/worker.py", f"/data/{video_rel}", "--name", name, "--args-json", json.dumps(args), "--out", out]).returncode
    vol.commit()
    print("worker exit code", rc)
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
