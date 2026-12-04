"""Container entrypoint: run the majja3d pipeline on one video with the gsplat trainer and zip results + logs.
  python worker.py <video> --name NAME [--args-json '["--target=red mug"]'] [--out /out]
Writes <out>/majja_results.zip (results/, reports/, logs, exit_code.txt) and exits with the pipeline's exit code."""
import argparse, json, os, shutil, subprocess, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("video"); ap.add_argument("--name", required=True)
    ap.add_argument("--args-json", default="[]"); ap.add_argument("--out", default="/out")
    a = ap.parse_args()
    args = json.loads(a.args_json)
    if not isinstance(args, list) or not all(isinstance(x, str) for x in args):
        raise SystemExit("--args-json must be a JSON list of strings")
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, MAJJA_PY=sys.executable, PYTHONUNBUFFERED="1")
    cmd = [sys.executable, str(ROOT / "tools" / "pipeline.py"), a.video, "--trainer", "gsplat", "--sfm", "pycolmap", "--no-open", "--name", a.name] + args
    print("RUN", " ".join(cmd), flush=True)
    with open(out / "pipeline_stdout.log", "w") as lf:
        p = subprocess.Popen(cmd, cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        for line in p.stdout:
            print(line, end="", flush=True); lf.write(line)
        rc = p.wait()
    (out / "exit_code.txt").write_text(str(rc))
    res, job = ROOT / "results" / a.name, ROOT / "jobs" / a.name
    stage = out / "_stage"; shutil.rmtree(stage, ignore_errors=True); stage.mkdir()
    if res.exists(): shutil.copytree(res, stage / "results")
    for rel in ("pipeline.log", "state.json", "config.json", "poses.json", "report.json", "train.json", "status.json"):
        if (job / rel).exists(): shutil.copy(job / rel, stage / rel)
    if (job / "reports").exists(): shutil.copytree(job / "reports", stage / "reports")
    shutil.copy(out / "pipeline_stdout.log", stage / "pipeline_stdout.log"); shutil.copy(out / "exit_code.txt", stage / "exit_code.txt")
    with zipfile.ZipFile(out / "majja_results.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for f in stage.rglob("*"):
            if f.is_file(): z.write(f, f.relative_to(stage).as_posix())
    shutil.rmtree(stage, ignore_errors=True)
    print("wrote", out / "majja_results.zip", round((out / "majja_results.zip").stat().st_size / 1e6, 1), "MB; exit", rc, flush=True)
    sys.exit(rc)


if __name__ == "__main__":
    main()
