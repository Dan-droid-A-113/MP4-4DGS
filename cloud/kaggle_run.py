"""Send a majja3d run to Kaggle and fetch the result. Uses the official `kaggle` CLI (pip install kaggle) with YOUR token in ~/.kaggle/kaggle.json.
This script reads only the username from that file and never prints or stores the key.
  python kaggle_run.py check
  python kaggle_run.py submit <video> [--name NAME] [--args "pipeline args as one string"]
  python kaggle_run.py status <name>
  python kaggle_run.py pull   <name>        (unzips into results/<name>/ with the same file names a local run produces)
  python kaggle_run.py cancel-note          (Kaggle CLI cannot stop a running kernel: use the website)
Each command prints one JSON object on its last line. UNTESTED against the live Kaggle service (written without access)."""
import json, os, re, shutil, subprocess, sys, time, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
RUNS = HERE / "_runs"
CODE_DIRS = ["tools", "cloud", "corridorkey", "scripts", "third_party/MoGe"]   # MoGe code is vendored (MIT), the matte step imports it
CODE_FILES = ["infer.py", "requirements.txt"]
SKIP_NAMES = {"__pycache__", "_runs", "_build", "_ctx"}
SKIP_SUFFIX = {".bat", ".exe", ".pyc"}


def out(**kw):
    print(json.dumps(kw), flush=True)


def kaggle_user():
    """Username of the signed-in Kaggle account. Works with every login method of the kaggle 2.x package (kaggle auth login, access_token file,
    KAGGLE_API_TOKEN, legacy kaggle.json). Never reads or prints the secret."""
    if os.environ.get("KAGGLE_USERNAME"):
        return os.environ["KAGGLE_USERNAME"]
    try:
        from kaggle.api.kaggle_api_extended import KaggleApi
        api = KaggleApi(); api.authenticate()
        u = api.config_values.get(api.CONFIG_NAME_USER)
        if u:
            return u
    except ImportError as e:
        raise SystemExit(f"the kaggle package is broken or missing ({e}). Run SETUP_KAGGLE.bat again (it installs the missing piece).")
    except Exception:       # noqa: not signed in: fall through to the legacy file
        pass
    p = Path(os.environ.get("KAGGLE_CONFIG_DIR", Path.home() / ".kaggle")) / "kaggle.json"
    if p.exists():
        try:
            return json.loads(p.read_text())["username"]
        except (ValueError, KeyError):
            pass
    raise SystemExit("not signed in to Kaggle: run SETUP_KAGGLE.bat (it opens a browser sign-in), or save an API token from Kaggle -> Settings -> API to " + str(p.parent / "access_token"))


def kg(*args, check=True):
    exe = shutil.which("kaggle")
    base = [exe] if exe else [sys.executable, "-m", "kaggle.cli"]
    # the kaggle CLI prints log text with unicode (progress bars); Windows' default console codec crashes on it
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    r = subprocess.run([*base, *map(str, args)], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env)
    if not exe and r.returncode and "No module named" in r.stderr:
        raise SystemExit("the kaggle package is not installed: run  " + sys.executable + " -m pip install kaggle")
    if check and r.returncode:
        raise SystemExit("kaggle " + " ".join(map(str, args[:2])) + " failed: " + (r.stdout + r.stderr).strip()[-600:])
    return r


def dataset_processed(csv_text, ref):
    """True once `datasets list --csv` shows the dataset with a non-zero usabilityRating (Kaggle sets it when processing ends)."""
    import csv, io
    for row in csv.DictReader(io.StringIO(csv_text[csv_text.find("ref,"):] if "ref," in csv_text else csv_text)):
        if (row.get("ref") or "").strip() == ref:
            try: return float(row.get("usabilityRating") or 0) > 0
            except ValueError: return False
    return False


def slugify(name):
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return (s or "run")[:40]


def build_code_zip(dest):
    n = 0
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        for d in CODE_DIRS:
            for f in (ROOT / d).rglob("*"):
                if f.is_file() and not (set(f.relative_to(ROOT).parts) & SKIP_NAMES) and f.suffix not in SKIP_SUFFIX and f.stat().st_size < 3_000_000:
                    z.write(f, f.relative_to(ROOT).as_posix()); n += 1
        for f in CODE_FILES:
            z.write(ROOT / f, f); n += 1
    return n


def cmd_check(_):
    user = kaggle_user()
    tries = {"datasets": ["datasets", "list", "--mine"], "kernels": ["kernels", "list", "--mine", "--page-size", "1"]}
    res = {}
    for label, args in tries.items():
        r = kg(*args, "--debug", check=False) if os.environ.get("MAJJA_KAGGLE_DEBUG") else kg(*args, check=False)
        res[label] = {"rc": r.returncode, "msg": ((r.stderr or "") + "|" + (r.stdout or "")).strip()[:900] if r.returncode else "ok"}
    ok = all(v["rc"] == 0 for v in res.values())
    out(ok=ok, user=user, cli=True, tests=res, detail="signed in and the API accepts the login" if ok else "signed in as " + user + " but the API refused: " + json.dumps(res))


def cmd_submit(a):
    video = Path(a.video).resolve()
    if not video.exists():
        raise SystemExit(f"video not found: {video}")
    user = kaggle_user(); name = slugify(a.name or video.stem); ds = f"majja3d-in-{name[:30]}-{time.strftime('%m%d%H%M')}"; kn = f"majja3d-{name}"
    # fresh dataset per submission: re-versioning one dataset raced (the kernel attached the old version with the old run.json)
    d = RUNS / name; shutil.rmtree(d, ignore_errors=True); (d / "in").mkdir(parents=True); (d / "kernel").mkdir()
    n = build_code_zip(d / "in" / "code.zip")
    shutil.copy(video, d / "in" / video.name)
    args = json.loads(a.args_json) if a.args_json else (a.args.split() if a.args else [])
    if not isinstance(args, list) or not all(isinstance(x, str) for x in args):
        raise SystemExit("--args-json must be a JSON list of strings")
    (d / "in" / "run.json").write_text(json.dumps({"name": name, "video": video.name, "args": args}))
    (d / "in" / "dataset-metadata.json").write_text(json.dumps({"title": f"majja3d {name[:30]} {ds[-8:]}", "id": f"{user}/{ds}", "licenses": [{"name": "CC0-1.0"}]}))
    from make_notebook import nb
    (d / "kernel" / "majja3d_kaggle.ipynb").write_text(json.dumps(nb, indent=1), encoding="utf-8")
    (d / "kernel" / "kernel-metadata.json").write_text(json.dumps({
        "id": f"{user}/{kn}", "title": f"majja3d {name}", "code_file": "majja3d_kaggle.ipynb", "language": "python", "kernel_type": "notebook",
        "is_private": True, "enable_gpu": True, "enable_internet": True, "machine_shape": "NvidiaTeslaT4", "dataset_sources": [f"{user}/{ds}"], "competition_sources": [], "kernel_sources": []}))
    print(f"bundle: {n} code files + {video.name} ({video.stat().st_size/1e6:.0f} MB); uploading as private dataset {user}/{ds}", flush=True)
    r = kg("datasets", "create", "-p", d / "in", check=False)
    if r.returncode:   # name already exists -> new version
        r = kg("datasets", "version", "-p", d / "in", "-m", "rerun", "--dir-mode", "skip")
    print((r.stdout or "").strip()[-300:], flush=True)
    # the kernel can only attach the dataset once Kaggle has processed it. `datasets status` answers 403 with API tokens
    # (and its text matched "ready" by accident), so wait until the file list shows run.json instead.
    for i in range(120):
        r = kg("datasets", "files", f"{user}/{ds}", check=False)
        if r.returncode == 0 and "run.json" in (r.stdout or ""): print("dataset ready", flush=True); break
        # some API tokens get 403 on the per-dataset endpoints; the account listing works, so use it as the signal
        # a dataset is listed as soon as it is created, but it is only processed once Kaggle gives it a usability rating;
        # pushing the notebook before that left a run "Queued..." for hours (seen twice)
        l = kg("datasets", "list", "--mine", "-s", ds, "--csv", check=False)
        if l.returncode == 0 and dataset_processed(l.stdout or "", f"{user}/{ds}"): print("dataset processed (ready)", flush=True); break
        if i % 6 == 0: print("dataset still processing...", (r.stdout + r.stderr).strip()[-160:], flush=True)
        time.sleep(10)
    else:
        raise SystemExit(f"Kaggle has not finished processing dataset {user}/{ds} after 20 min; try again later")
    r = kg("kernels", "push", "-p", d / "kernel")
    print((r.stdout or "").strip()[-300:], flush=True)
    out(ok=True, name=name, kernel=f"{user}/{kn}", dataset=f"{user}/{ds}", url=f"https://www.kaggle.com/code/{user}/{kn}")


def kstatus(name):
    user = kaggle_user(); kn = f"{user}/majja3d-{slugify(name)}"
    r = kg("kernels", "status", kn, check=False)
    txt = (r.stdout + r.stderr).strip()
    m = re.search(r'status\s+"?([A-Za-z_.]+)"?', txt, re.I)
    st = (m.group(1).split(".")[-1].lower() if m else ("unknown" if r.returncode else txt.lower())).replace("_", "")   # e.g. cancel_acknowledged
    return kn, st, txt


def cmd_status(a):
    kn, st, txt = kstatus(a.name)
    out(ok=True, kernel=kn, status=st, done=st in ("complete", "error", "cancelacknowledged", "cancelled"), failed=st in ("error", "cancelacknowledged", "cancelled"), detail=txt[-300:])


def cmd_pull(a):
    name = slugify(a.name); kn, st, _ = kstatus(name)
    if st != "complete" and not a.force:
        raise SystemExit(f"kernel status is '{st}', not complete (use --force to fetch the logs anyway)")
    tmp = RUNS / name / "output"; shutil.rmtree(tmp, ignore_errors=True); tmp.mkdir(parents=True, exist_ok=True)
    # only the results zip + logs: a run that died early leaves ~5 GB of weights in /kaggle/working
    r = kg("kernels", "output", kn, "-p", tmp, "--file-pattern", r"(majja_results\.zip|.*\.log)$", check=False)
    if r.returncode and "unrecognized" in (r.stderr or ""):
        kg("kernels", "output", kn, "-p", tmp)
    elif r.returncode:
        raise SystemExit("kaggle kernels output failed: " + ((r.stdout or "") + (r.stderr or "")).strip()[-600:])
    zp = next(tmp.rglob("majja_results.zip"), None)
    if not zp:
        raise SystemExit("no majja_results.zip in the kernel output; see " + str(tmp))
    dest = ROOT / "results" / f"{name}_kaggle"; dest.mkdir(parents=True, exist_ok=True)
    stage = tmp / "unz"; stage.mkdir(); zipfile.ZipFile(zp).extractall(stage)
    for f in (stage / "results").glob("*") if (stage / "results").exists() else []:
        shutil.copy(f, dest / f.name)
    shutil.copytree(stage, dest / "cloud_run", dirs_exist_ok=True)
    plys = sorted(p.name for p in dest.glob("*.ply"))
    out(ok=True, name=name, results=str(dest), plys=plys, exit_code=(stage / "exit_code.txt").read_text().strip() if (stage / "exit_code.txt").exists() else None)


if __name__ == "__main__":
    for _st in (sys.stdout, sys.stderr):  # never crash on characters the Windows console codec lacks
        try: _st.reconfigure(errors="replace")
        except Exception: pass
    import argparse
    ap = argparse.ArgumentParser(); sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check").set_defaults(f=cmd_check)
    s = sub.add_parser("submit"); s.add_argument("video"); s.add_argument("--name"); s.add_argument("--args", default=""); s.add_argument("--args-json", default=""); s.set_defaults(f=cmd_submit)
    s = sub.add_parser("status"); s.add_argument("name"); s.set_defaults(f=cmd_status)
    s = sub.add_parser("pull"); s.add_argument("name"); s.add_argument("--force", action="store_true"); s.set_defaults(f=cmd_pull)
    a = ap.parse_args(); sys.path.insert(0, str(HERE))
    try:
        a.f(a)
    except SystemExit as e:
        if e.code not in (0, None): out(ok=False, error=str(e.code)); sys.exit(1)
