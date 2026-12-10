"""Writes majja3d_kaggle.ipynb, the notebook that runs the whole majja3d pipeline on a Kaggle GPU (gsplat trainer instead of Brush).
Run:  python make_notebook.py [out.ipynb]
The notebook finds run.json (video name + pipeline args) in the attached input dataset, installs deps, downloads the CorridorKey weights from Hugging Face
(pinned revisions, scripts/download_weights.py), runs tools/pipeline.py --trainer gsplat, and zips results + logs into /kaggle/working/majja_results.zip.
UNTESTED on Kaggle (written without access). The first real run is a smoke test: expect to fix small things."""
import json, sys
from pathlib import Path

CELLS = []
def md(t): CELLS.append({"cell_type": "markdown", "metadata": {}, "source": t.strip("\n").splitlines(True)})
def code(t): CELLS.append({"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [], "source": t.strip("\n").splitlines(True)})

md("""# majja3d on Kaggle
Video in, alpha-aware Gaussian splat out. Settings come from `run.json` in the attached input dataset. Needs: GPU on, Internet on.""")

code('''
import os, sys, subprocess, shutil, json, zipfile, time, traceback
from pathlib import Path
T0 = time.time()
WORK = Path("/kaggle/working"); CK = WORK / "ck"; OUT = WORK / "majja_results"; OUT.mkdir(exist_ok=True)
LOG = OUT / "notebook.log"
SETUP_ERR = None; rc = 1   # a failing step sets SETUP_ERR instead of raising, so the last cell always packages the logs and frees /kaggle/working

def log(*a):
    s = " ".join(str(x) for x in a); print(s, flush=True)
    with open(LOG, "a") as f: f.write(s + "\\n")

def sh(cmd, check=True, tail=4000):
    log("$", cmd)
    p = subprocess.run(cmd, shell=True, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    log(p.stdout[-tail:])
    if check and p.returncode: raise RuntimeError(f"command failed ({p.returncode}): {cmd}")
    return p

def find_run():
    hits = sorted(Path("/kaggle/input").rglob("run.json"))
    if not hits: raise RuntimeError("run.json not found under /kaggle/input: attach the input dataset made by majja3d")
    return hits[0]
''')

code('''
# 1. inputs + environment check
try:
    runp = find_run(); IN = runp.parent; RUN = json.loads(runp.read_text())
    log("run:", RUN["name"], "| video:", RUN["video"], "| args:", RUN["args"])
    sh("nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv")
    sh("ffmpeg -version | head -1")
    import torch; log("torch", torch.__version__, "cuda", torch.cuda.is_available())
    if not torch.cuda.is_available(): raise RuntimeError("no GPU: Settings -> Accelerator -> GPU")
    # code bundle -> writable working copy
    if CK.exists(): shutil.rmtree(CK)
    # Kaggle auto-extracts .zip files in uploaded datasets, so code.zip may arrive as a folder
    zp = IN / "code.zip"
    if zp.is_file():
        with zipfile.ZipFile(zp) as z: z.extractall(CK)
    else:
        hits = sorted(Path("/kaggle/input").rglob("tools/pipeline.py"), key=lambda q: len(q.parts))
        if not hits: raise RuntimeError("code bundle not found under /kaggle/input (no code.zip, no tools/pipeline.py)")
        shutil.copytree(hits[0].parent.parent, CK)
    log("code unpacked:", sorted(p.name for p in CK.iterdir()))
except Exception:
    log(traceback.format_exc()); raise
''')

code('''
# 2. dependencies (about 3-8 min; gsplat compiles its CUDA kernels on first use, so we trigger that here in a tiny test)
try:
    if SETUP_ERR: raise RuntimeError("skipped: an earlier step failed")
    # Kaggle's Python is newer than ours (3.13): numpy<2 has no wheel there, so keep Kaggle's own numpy/torch
    req = [l for l in (CK / "requirements.txt").read_text().splitlines() if l.strip() and not l.lower().startswith(("numpy", "torch"))]
    (CK / "req_kaggle.txt").write_text(chr(10).join(req) + chr(10))
    sh(f"{sys.executable} -m pip install -q -r {CK}/req_kaggle.txt", tail=3000)
    # GPU build of COLMAP's python bindings (SIFT extraction + matching on CUDA); plain CPU pycolmap if that wheel fails
    if sh(f"{sys.executable} -m pip install -q pycolmap-cuda12", check=False, tail=3000).returncode:
        sh(f"{sys.executable} -m pip install -q pycolmap", tail=3000)
    # gsplat: use the prebuilt wheel for Kaggle's torch/CUDA when one exists (skips the ~5 min CUDA compile); else build it
    import torch
    tv = torch.__version__.split("+")[0].split(".")[:2]; cu = (torch.version.cuda or "").replace(".", "")
    idx = f"https://docs.gsplat.studio/whl/pt{tv[0]}{tv[1]}cu{cu}"
    if sh(f"{sys.executable} -m pip install -q --no-deps --only-binary=:all: gsplat --index-url {idx}", check=False, tail=3000).returncode:
        log("no prebuilt gsplat wheel at", idx, "- building it (about 5 min)")
        sh(f"{sys.executable} -m pip install -q gsplat", tail=3000)
    else:
        log("prebuilt gsplat wheel from", idx)
    sh(f"{sys.executable} -m pip install -q jaxtyping rich ninja safetensors", tail=3000)
    test = """
import torch
from gsplat.rendering import rasterization
d='cuda'; n=100
m=torch.randn(n,3,device=d)*0.3; q=torch.nn.functional.normalize(torch.randn(n,4,device=d),dim=-1); s=torch.full((n,3),0.05,device=d)
o=torch.full((n,),0.5,device=d); c=torch.rand(n,3,device=d)
vm=torch.eye(4,device=d)[None]; vm[0,2,3]=2.0; K=torch.tensor([[100.,0,64],[0,100.,64],[0,0,1]],device=d)[None]
r,a,i=rasterization(m,q,s,o,c,vm,K,128,128,sh_degree=None); print('gsplat ok', r.shape, a.shape)
"""
    Path("/tmp/gs_test.py").write_text(test); sh(f"{sys.executable} /tmp/gs_test.py", tail=3000)
    sh(f"{sys.executable} -c 'import pycolmap; print(pycolmap.__version__, pycolmap.has_cuda)'")
except Exception:
    SETUP_ERR = SETUP_ERR or traceback.format_exc(); log(traceback.format_exc())
''')

code('''
# 3. model weights from Hugging Face (CorridorKey + three frozen foundation models, pinned revisions)
try:
    if SETUP_ERR: raise RuntimeError("skipped: an earlier step failed")
    for attempt in range(4):   # downloads sometimes drop mid-way (seen: storage.googleapis.com closed the connection); finished files are kept
        try:
            sh(f"cd {CK} && {sys.executable} scripts/download_weights.py", tail=3000); break
        except RuntimeError:
            if attempt == 3: raise
            log("weights download failed, retrying in", 20 * (attempt + 1), "s"); time.sleep(20 * (attempt + 1))
    sh(f"du -sh {CK}/weights {CK}/vfms")
except Exception:
    SETUP_ERR = SETUP_ERR or traceback.format_exc(); log(traceback.format_exc())
''')

code('''
# 4. the pipeline: extract, preflight, poses, hints, matte, alpha, dataset, train (gsplat), clean, report
env = dict(os.environ, MAJJA_PY=sys.executable, PYTHONUNBUFFERED="1", MAJJA_EXH_MAX="800", MAJJA_EXH_FIRST="1")   # allow exhaustive matching on CPU (fast orbits need it)
video = IN / RUN["video"]
cmd = [sys.executable, str(CK / "tools" / "pipeline.py"), str(video), "--trainer", "gsplat", "--sfm", "pycolmap", "--no-open", "--name", RUN["name"]] + list(RUN["args"])
log("RUN", " ".join(cmd))
rc = 1
try:
    if SETUP_ERR: raise RuntimeError("pipeline skipped: setup failed (see notebook.log)")
    p = subprocess.Popen(cmd, cwd=str(CK), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    with open(OUT / "pipeline_stdout.log", "w") as lf:
        for line in p.stdout:
            print(line, end="", flush=True); lf.write(line)
    rc = p.wait()
except Exception:
    log(traceback.format_exc())
log("pipeline exit code", rc, "| elapsed min", round((time.time() - T0) / 60, 1))
''')

code('''
# 5. package whatever exists (also on failure, so the logs come back)
slug = RUN["name"]
res = CK / "results" / slug; job = CK / "jobs" / slug
(OUT / "exit_code.txt").write_text(str(rc))
if SETUP_ERR: (OUT / "setup_error.txt").write_text(SETUP_ERR)
if res.exists(): shutil.copytree(res, OUT / "results", dirs_exist_ok=True)
for rel in ("pipeline.log", "state.json", "config.json", "poses.json", "report.json", "train.json", "status.json"):
    if (job / rel).exists(): shutil.copy(job / rel, OUT / rel)
if (job / "reports").exists(): shutil.copytree(job / "reports", OUT / "reports", dirs_exist_ok=True)
# a few rendered views of the finished scan (on black) for thumbnails in the web app
evs = sorted((job / "brush_out" / "alpha").glob("eval_*/*.png"))
if evs:
    (OUT / "renders").mkdir(exist_ok=True)
    for i in sorted({0, len(evs) // 3, len(evs) // 2, 2 * len(evs) // 3}):
        shutil.copy(evs[i], OUT / "renders" / evs[i].name)
zp = WORK / "majja_results.zip"
with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
    for f in OUT.rglob("*"):
        if f.is_file(): z.write(f, f.relative_to(OUT))
log("wrote", zp, round(zp.stat().st_size / 1e6, 1), "MB")
# keep the kernel output small: drop the big working dirs, the zip is what we want
shutil.rmtree(CK, ignore_errors=True)
if rc != 0: raise SystemExit(f"pipeline failed (exit {rc}); see majja_results.zip -> pipeline_stdout.log")
''')

nb = {"cells": CELLS, "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"}, "language_info": {"name": "python"}},
      "nbformat": 4, "nbformat_minor": 5}
if __name__ == "__main__":
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("majja3d_kaggle.ipynb")
    out.write_text(json.dumps(nb, indent=1), encoding="utf-8"); print("wrote", out)
