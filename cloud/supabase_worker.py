"""Worker for the hosted majja3d app: moves scans between Supabase and a cloud GPU. Runs in GitHub Actions every ~5 min
(.github/workflows/worker.yml), and can also be run by hand:  python cloud/supabase_worker.py

GPU backends, in order:
  Modal  (when MODAL_TOKEN_ID / MODAL_TOKEN_SECRET are set and this month's estimated Modal use is under MAJJA_MODAL_BUDGET_USD,
          default 25, below the $30 monthly free credit): spawn modal_app.run_scan, which does everything itself
          (download video, run, upload results, mark done). Starts in seconds, no queue.
  Kaggle (otherwise): submit a kernel, poll it, pull the results here and upload them.

  uploaded  -> start a run                                    -> queued
  queued / running / fetching -> poll; when complete, upload alpha clean / alpha / rgb + thumb.jpg -> done (or failed with a reason)

Needs env: SUPABASE_URL, SUPABASE_SERVICE_KEY (service-role key: bypasses row-level security, keep it secret),
and a Kaggle login (KAGGLE_API_TOKEN, or ~/.kaggle/access_token). Optional: MAJJA_MAX_ACTIVE (default 2).
All state lives in the scans table, so a run that dies half-way is simply picked up again next time."""
import calendar, json, os, re, shutil, subprocess, sys, tempfile, time
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[1]
KR = ROOT / "cloud" / "kaggle_run.py"
URL = os.environ["SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_KEY"]
H = {"apikey": KEY, "Authorization": f"Bearer {KEY}"}
MAX_ACTIVE = int(os.environ.get("MAJJA_MAX_ACTIVE", "2"))
MAX_UPLOAD = 50 * 1024 * 1024 - 256 * 1024          # Supabase free plan: 50 MB per file
GIVE_UP_H = 11                                       # Kaggle stops a session at 12 h
MODAL_BUDGET = float(os.environ.get("MAJJA_MODAL_BUDGET_USD", "25"))   # stay under Modal's $30/month free credit
MODAL_USD_PER_H = float(os.environ.get("MAJJA_MODAL_USD_PER_H", "1.0"))  # L4 GPU + CPU + memory, rounded up


def log(*a): print(time.strftime("%H:%M:%S"), *a, flush=True)


def rows(query):
    r = requests.get(f"{URL}/rest/v1/scans?{query}", headers=H, timeout=60); r.raise_for_status(); return r.json()


def patch(sid, _timeout=60, **fields):
    r = requests.patch(f"{URL}/rest/v1/scans?id=eq.{sid}", headers={**H, "Content-Type": "application/json", "Prefer": "return=minimal"},
                       data=json.dumps(fields), timeout=_timeout)
    r.raise_for_status()


def gone(sid):
    """True when the scan has been deleted. When that cannot be found out, the run carries on."""
    try: return not rows(f"select=id&id=eq.{sid}")
    except Exception as e: log("could not look up", sid, e); return False  # noqa


def settle(sid, status, seconds, video_seconds=None):
    """Fill in what a run used when its scan was deleted under way: the database then left a line without a status in usage_log
    (supabase/schema.sql, usage_deleted). For every other scan there is no such line and nothing happens. Never stops a run."""
    f = {"status": status, "gpu_seconds": max(1, round(seconds)), "backend": "modal", "ended_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    if video_seconds: f["video_seconds"] = video_seconds
    try:
        requests.patch(f"{URL}/rest/v1/usage_log?scan_id=eq.{sid}&status=is.null", headers={**H, "Content-Type": "application/json", "Prefer": "return=minimal"},
                       data=json.dumps(f), timeout=30).raise_for_status()
    except Exception as e: log("usage of a deleted scan not saved:", e)  # noqa


def note(s, text):
    """Tell the owner why a scan is still waiting (shown on its page). The status stays as it is, and the row is only
    written when the text changes, so updated_at keeps meaning "when this scan last moved"."""
    if (s.get("error") or None) != (text or None):
        try: patch(s["id"], error=text or None); s["error"] = text
        except Exception as e: log("could not save a note on", s["id"], e)  # noqa


JOB_RE = re.compile(r"=== job .*\((\d+) frames, (\d+) steps")           # tools/pipeline.py: the job header
STAGE_RE = re.compile(r"--- stage (\d+)/(\d+): (\w+) ---")              # tools/pipeline.py: a stage starts
ARM_RE = re.compile(r"\$ .*gsplat_train\.py.*brush_data[\\/](alpha|rgb)\b")   # tools/pipeline.py: a training arm starts (alpha, then rgb)
SOURCE_RE = re.compile(r"\bsource \d+x\d+ [\d.]+ fps ([\d.]+) s -> about \d+ candidate")    # tools/pipeline.py: the video's size and length ("None s" when unknown)
STEP_RE = re.compile(r"^\s*step (\d+) loss ")                           # cloud/gsplat_train.py: every 500 steps


def progress_reporter(sid, base=None, min_gap=45, send=None):
    """Returns a function to feed the pipeline's output to, line by line. It keeps metrics.progress on the scan row current:
    {"stage": "train", "index": 8, "of": 10, "step": 6500, "steps": 15000, "arm": 1, "at": "<UTC time of the last output>"},
    which the site shows as live progress. A new stage is written at once; anything else at most every min_gap seconds.
    The video's length is added to base itself as "video_seconds", so whoever passed base in can put it into the final metrics.
    A failed write is dropped: reporting must never stop a run."""
    base = {} if base is None else base
    send = send or (lambda m: patch(sid, _timeout=10, metrics=m))     # short timeout: the pipeline's output waits on this
    st = {"t": 0.0, "p": {}, "steps": None}

    def feed(line):
        p, fresh = st["p"], False
        m = STAGE_RE.search(line)
        if m:
            p = st["p"] = {"index": int(m.group(1)), "of": int(m.group(2)), "stage": m.group(3)}; fresh = True
            if p["stage"] == "train" and st["steps"]: p["steps"] = st["steps"]
        elif SOURCE_RE.search(line):
            sec = float(SOURCE_RE.search(line).group(1))
            if 0 < sec < 86400: base["video_seconds"] = round(sec, 2)
        elif JOB_RE.search(line):
            st["steps"] = int(JOB_RE.search(line).group(2))
        elif p.get("stage") == "train":
            m, arm = STEP_RE.match(line), ARM_RE.search(line)
            if m: p["step"] = int(m.group(1))
            elif arm: p["arm"] = 1 if arm.group(1) == "alpha" else 2; p["step"] = 0; fresh = True
        now = time.time()
        if not p or (not fresh and now - st["t"] < min_gap): return
        st["t"] = now
        try: send({**base, "progress": {**p, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now))}})
        except Exception as e: log("progress not saved:", e)  # noqa
    return feed


def video_ok(s):
    """True when the scan's video is the file the site itself writes for it: videos/<owner>/<scan id>.<ext>.
    The worker reads storage with a key that skips the per-user rules, and a row's video_path comes from the browser,
    so any other path (someone else's folder, dots, slashes) is refused rather than opened."""
    return bool(re.fullmatch(re.escape(f"{s.get('user_id')}/{s.get('id')}") + r"\.[a-z0-9]{1,64}", s.get("video_path") or ""))


def download(bucket, path, dest):
    with requests.get(f"{URL}/storage/v1/object/{bucket}/{path}", headers=H, stream=True, timeout=600) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 20): f.write(chunk)


def upload(bucket, path, src, ctype):
    with open(src, "rb") as f:
        r = requests.post(f"{URL}/storage/v1/object/{bucket}/{path}", headers={**H, "Content-Type": ctype, "x-upsert": "true"}, data=f, timeout=600)
    if r.status_code >= 300: raise RuntimeError(f"upload of {path} failed: HTTP {r.status_code} {r.text[:200]}")


def kr(*args, timeout=3600):
    """Run cloud/kaggle_run.py; it prints one JSON object as its last line."""
    p = subprocess.run([sys.executable, str(KR), *map(str, args)], cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)
    for line in reversed((p.stdout or "").strip().splitlines()):
        if line.startswith("{"):
            try: return json.loads(line)
            except ValueError: break
    return {"ok": False, "error": ((p.stdout or "") + (p.stderr or "")).strip()[-600:] or f"exit {p.returncode}"}


def args_for(settings):
    """Pipeline flags for a scan. New scans send the laptop app's option values ({"values": {...}}), checked against the
    same whitelist the laptop app uses (ui/majja3d/server.py SCHEMA) minus options the hosted app hides."""
    settings = settings or {}
    if isinstance(settings.get("values"), dict):
        sys.path.insert(0, str(ROOT / "ui" / "majja3d")); sys.path.insert(0, str(ROOT / "cloud"))
        import server, make_web_schema  # noqa: E401
        vals = {k: v for k, v in settings["values"].items() if k not in make_web_schema.HIDDEN}
        flags = server.build_flags(vals)        # raises server.BadRequest on anything outside the whitelist
    else:                                       # older scans: just subject + quality
        flags, q, subj = [], settings.get("quality", "balanced"), settings.get("subject", "auto")
        if q == "quick": flags.append("--quick")
        elif q == "high": flags.append("--quality=high")
        if subj and subj != "auto": flags.append(f"--target={subj}")
    if settings.get("subject") == "room":                    # a room is kept whole: the cut-out options mean nothing for it
        drop = ("--target", "--instances", "--hint-engine", "--min-detect", "--hint-quality", "--matte-scale", "--despill", "--crop", "--rgb-arm", "--keep-bad", "--scene")
        return [f for f in flags if f.split("=", 1)[0] not in drop] + ["--scene=room"]
    if "--rgb-arm" not in flags: flags.append("--rgb-arm")   # the hosted app always makes the RGB version too
    return flags


def kname(sid): return "s" + sid.replace("-", "")[:10]


def shrink_ply(src, dst, limit):
    """Make the PLY fit the upload limit (binary little-endian 3DGS PLY). Things go in the order they are missed least: the empty normals,
    colour band 3, colour band 2, and only then splats, those that cover the least of the picture first. Dropping by opacity alone kept solid floaters and punched holes in soft surfaces."""
    data = Path(src).read_bytes(); he = data.index(b"end_header") + len("end_header"); he += 1 if data[he:he + 1] == b"\n" else 2
    head = data[:he].decode("latin1").splitlines()
    props = [l.split()[-1] for l in head if l.startswith("property")]
    n = next(int(l.split()[-1]) for l in head if l.startswith("element vertex"))
    stride = 4 * len(props); body = data[he:he + n * stride]
    keep = max(1, (limit - he - 64) // stride)
    if keep >= n: shutil.copy(src, dst); return n, n
    import numpy as np
    arr = np.frombuffer(body, dtype=np.float32).reshape(n, len(props))
    rest = sum(p.startswith("f_rest_") for p in props) // 3
    for per in [k for k in (15, 8, 3, 0) if k <= rest]:                 # colour numbers kept per channel; the header only gets shorter
        name = {f"f_rest_{c * rest + k}": f"f_rest_{c * per + k}" for c in range(3) for k in range(per)}
        cols = [i for i, p in enumerate(props) if p not in ("nx", "ny", "nz") and (p in name or not p.startswith("f_rest_"))]
        slim = [name.get(props[i], props[i]) for i in cols]
        keep = min(n, max(1, (limit - he - 64) // (4 * len(cols))))
        if keep == n or per <= 3: break
    if keep < n:
        size = np.sort(np.exp(np.stack([arr[:, props.index(f"scale_{i}")] for i in range(3)], 1).astype(np.float64)), 1)
        area = size[:, 1] * size[:, 2]; area = np.minimum(area, np.percentile(area, 99))      # a few giant fog splats must not outrank everything
        order = np.argsort(-area / (1 + np.exp(-arr[:, props.index("opacity")].astype(np.float64))), kind="stable")[:keep]
        arr = arr[np.sort(order)]
    out = arr[:, cols]
    new_head = "\n".join([l for l in (f"element vertex {keep}" if l.startswith("element vertex") else l for l in head) if not l.startswith(("property", "end_header"))]
                         + [f"property float {p}" for p in slim] + ["end_header"]) + "\n"
    Path(dst).write_bytes(new_head.encode("latin1") + out.tobytes())
    return n, keep


def make_thumb(run_dir, dst):
    """Crop a rendered view (subject on black) to the subject, pad, and save a 720 px tall JPEG."""
    from PIL import Image
    import numpy as np
    ims = sorted((run_dir / "renders").glob("*.png")) or sorted(run_dir.parent.glob("montage.jpg"))
    if not ims: return False
    im = Image.open(ims[len(ims) // 2]).convert("RGB"); a = np.asarray(im).max(2)
    ys, xs = np.nonzero(a > 12)
    if len(xs) > 50:
        x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max(); pad = int(0.12 * max(x1 - x0, y1 - y0))
        im = im.crop((max(0, x0 - pad), max(0, y0 - pad), min(im.width, x1 + pad), min(im.height, y1 + pad)))
    im.thumbnail((720, 720)); im.save(dst, "JPEG", quality=86)
    return True


def submit(s):
    sid, name = s["id"], kname(s["id"])
    log("submit", sid, s.get("title"))
    tmp = Path(tempfile.mkdtemp())
    try:
        ext = (s.get("video_path") or "x.mp4").rsplit(".", 1)[-1]
        vid = tmp / f"{name}.{ext}"
        download("videos", s["video_path"], vid)
        res = kr("submit", vid, "--name", name, "--args-json", json.dumps(args_for(s.get("settings"))))
        if not res.get("ok"): raise RuntimeError(res.get("error") or "Kaggle submit failed")
        patch(sid, status="queued", kaggle_name=name, error=None, metrics=None)     # a retry starts without the last attempt's numbers
    except Exception as e:  # noqa
        log("submit failed", sid, e)
        patch(sid, status="failed", error=f"Could not start the run: {str(e)[:300]}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def finish(s):
    res = kr("pull", s["kaggle_name"], "--force")
    if not res.get("ok"):
        return patch(s["id"], status="failed", error=f"Could not fetch the result: {res.get('error', '')[:300]}")
    publish(s, Path(res["results"]), res.get("exit_code"), extra={"backend": "kaggle"})


def publish(s, d, exit_code, extra=None):
    """d holds *_alpha.ply / *_alpha_clean.ply / *_rgb.ply and cloud_run/ (logs, report.json, poses.json, renders/).
    Uploads every version to the user's private folder and marks the scan done (or failed with a readable reason)."""
    sid, uid = s["id"], s["user_id"]
    d = Path(d); run = d / "cloud_run"
    variants = {"alpha": next(iter(sorted(d.glob("*_alpha.ply"))), None), "alpha_clean": next(iter(sorted(d.glob("*_alpha_clean.ply"))), None),
                "rgb": next(iter(sorted(d.glob("*_rgb.ply"))), None)}
    variants = {k: v for k, v in variants.items() if v}
    if not variants or str(exit_code) not in ("0", "None"):
        tail, m = "", dict(extra or {})
        lp = run / "pipeline_stdout.log"
        if lp.exists():
            lines = [l.strip() for l in lp.read_text(errors="replace").splitlines() if l.strip()]
            tail = why_failed(lines)
            stages = [x.group(3) for x in map(STAGE_RE.search, lines) if x]
            if stages: m["stopped_at"] = stages[-1]              # the site marks this stage in the run log
            try:                                                 # Modal drops its own logs after a while: keep the end of this one with the scan
                (d / "run_log.txt").write_text("\n".join(lines)[-200_000:], errors="replace")
                upload("scans", f"{uid}/{sid}/run_log.txt", d / "run_log.txt", "text/plain; charset=utf-8"); m["log"] = f"{uid}/{sid}/run_log.txt"
            except Exception as e: log("run log not saved:", e)  # noqa
        return patch(sid, status="failed", error=tail or "The pipeline stopped without a reason in its log.", metrics=m)
    files, total, counts = {}, 0, {}
    for k, src in variants.items():
        tmp = d / f"upload_{k}.ply"; n0, n1 = shrink_ply(src, tmp, MAX_UPLOAD)
        upload("scans", f"{uid}/{sid}/{k}.ply", tmp, "application/octet-stream")
        files[k] = f"{uid}/{sid}/{k}.ply"; total += tmp.stat().st_size; counts[k] = n1
        if n1 < n0: counts[k + "_trimmed_from"] = n0
    thumb = None
    if make_thumb(run, d / "thumb.jpg"):
        upload("scans", f"{uid}/{sid}/thumb.jpg", d / "thumb.jpg", "image/jpeg"); thumb = f"{uid}/{sid}/thumb.jpg"
    main = "alpha" if "alpha" in files else next(iter(files))
    m = {"flip": True, "splats": counts.get(main), "files": files, "counts": counts, **(extra or {})}
    if (s.get("settings") or {}).get("subject") == "room": m["scene"] = "room"
    try:                                                     # cloud/orient.py stood the files upright (up = -Y, which "flip" shows the right way up)
        oj = json.loads((run / "orient.json").read_text())
        if oj.get("files"): m["upright"] = {"tilt_deg": oj.get("tilt_deg"), "method": oj.get("method")}
        if oj.get("files") and oj.get("view"): m["view"] = oj["view"]             # where the viewer opens the scan
    except Exception: pass  # noqa
    try:
        rep = json.loads((run / "report.json").read_text()); m["psnr_core"] = rep["psnr"]["alpha_core_dB"]
        if "rgb_core_dB" in rep["psnr"]: m["psnr_core_rgb"] = rep["psnr"]["rgb_core_dB"]
    except Exception: pass  # noqa
    try:
        po = json.loads((run / "poses.json").read_text()); m["poses"] = f"{po['registered']} / {po['n_images']} frames"
    except Exception: pass  # noqa
    patch(sid, status="done", ply_path=files[main], thumb_path=thumb, ply_bytes=total, metrics=m, error=None)
    log("done", sid, m)


def why_failed(lines):
    """The reason to show the owner, from the pipeline's output lines."""
    pre = [l.split("PRE-FLIGHT FAIL:", 1)[1].strip() for l in lines if "PRE-FLIGHT FAIL:" in l]
    if pre:                                                  # tools/pipe_stage_preflight.py refused the video and said why
        return " ".join(dict.fromkeys(preflight_text(p) for p in pre))[:700]
    fails = [l for l in lines if "FAILED" in l or "TOO FEW" in l or "ONLY " in l or "NO TARGET" in l]
    return friendly((fails[-1] if fails else (lines[-1] if lines else ""))[-400:])


def preflight_text(reason):
    if "share almost no visible features" in reason:
        return ("This video can't be used: between frames the camera moves too fast or jumps, or the subject is plain or shiny, "
                "so the frames can't be lined up. Film it again, moving slowly and smoothly around the subject.")
    if "barely moves" in reason:
        return "This video can't be used: the camera hardly moves, so there is no depth to recover. Film it again while walking around the subject."
    return "This video can't be used: " + reason


def friendly(line):
    line = re.sub(r"^\[\d\d:\d\d:\d\d\]\s*", "", line)      # the pipeline's own clock
    if "pre-flight check failed" in line:                    # the reasons were not in the log (they normally are: see why_failed)
        return "This video didn't pass the check that runs before the slow stages. Film it again, moving slowly and smoothly around the subject."
    if "TOO FEW DETECTIONS" in line or "NO TARGET" in line:
        return "The subject couldn't be found in enough frames. If it's a person, choose \"A person\"; for objects, film closer so it fills more of the frame."
    if "frames registered" in line or "NO MODEL" in line:
        return "The camera path couldn't be worked out. Walk more slowly and keep more of the same background in view between frames."
    return line


def modal_ready():
    # inside a Modal container (the poll_uploads schedule) the container's own credentials are used
    return bool(os.environ.get("MODAL_TASK_ID") or (os.environ.get("MODAL_TOKEN_ID") and os.environ.get("MODAL_TOKEN_SECRET")))


def modal_spent_usd():
    """Estimated Modal use this calendar month (UTC): finished runs by their recorded GPU time, active ones counted as one hour."""
    month = time.strftime("%Y-%m-01T00:00:00", time.gmtime())
    secs = 0.0
    for s in rows(f"select=status,metrics&kaggle_name=like.modal:*&created_at=gte.{month}"):
        m = s.get("metrics") if isinstance(s.get("metrics"), dict) else {}
        if s["status"] in ("done", "failed"):
            try: secs += min(max(float(m.get("gpu_seconds") or 0), 0.0), 3.2 * 3600)   # a run cannot outlast run_scan's 3 h limit
            except (TypeError, ValueError): pass
        elif s["status"] in ("queued", "running", "fetching"):
            secs += 3600.0                                    # rows that are not running yet cost nothing
    return secs / 3600 * MODAL_USD_PER_H


def submit_modal(s):
    """Start run_scan for a scan. Returns None when it started, otherwise a short reason it did not."""
    import modal
    log("submit (modal)", s["id"], s.get("title"))
    try:
        fn = modal.Function.from_name("majja3d", "run_scan")
        call = fn.spawn({k: s.get(k) for k in ("id", "user_id", "video_path", "title")}, args_for(s.get("settings")))
        patch(s["id"], status="queued", kaggle_name="modal:" + call.object_id, error=None, metrics=None)     # a retry starts without the last attempt's numbers
        return None
    except Exception as e:  # noqa
        log("modal submit failed:", repr(e))
        return (str(e).strip().splitlines() or [type(e).__name__])[0][:200]


def run_lost(s, why, seconds=3600):
    """Mark a run failed that ended without saying so. Unless the caller knows its GPU time, it is counted as one hour; the video length, if the run got that far, is kept."""
    cur = rows(f"select=status,metrics&id=eq.{s['id']}")
    if not cur or cur[0]["status"] in ("done", "failed"): return
    old = cur[0].get("metrics") if isinstance(cur[0].get("metrics"), dict) else {}
    patch(s["id"], status="failed", error=why, metrics={"backend": "modal", "gpu_seconds": seconds, **{k: old[k] for k in ("video_seconds",) if old.get(k)}})


def poll_modal(s):
    """run_scan updates the row itself; here we only catch runs that died without doing so (timeout, crash, cancelled)."""
    import modal
    from modal.exception import FunctionTimeoutError, TimeoutError as ModalTimeout
    try: from modal.exception import OutputExpiredError       # a kind of TimeoutError: without this it reads as "still running" forever
    except ImportError: OutputExpiredError = ()
    try:
        modal.FunctionCall.from_id(s["kaggle_name"].split(":", 1)[1]).get(timeout=0)
    except FunctionTimeoutError:
        return run_lost(s, "The GPU run was stopped at its 3 hour limit.", 3 * 3600)      # run_scan's timeout in cloud/modal_app.py
    except OutputExpiredError:
        pass                                                   # it ended so long ago that Modal dropped its result: handled below
    except (ModalTimeout, TimeoutError):
        return                                                 # no result yet: still running
    except Exception as e:  # noqa
        return run_lost(s, f"The GPU run stopped: {str(e)[:250]}")
    run_lost(s, "The GPU run ended without saving a result.")


def main():
    active = rows("select=id,user_id,kaggle_name,status,updated_at,title&status=in.(queued,running,fetching)&order=created_at")
    for s in active:
        if (s.get("kaggle_name") or "").startswith("modal:"):
            if modal_ready(): poll_modal(s)
            continue
        st = kr("status", s["kaggle_name"], timeout=300)
        if not st.get("ok"): log("status error", s["id"], st.get("error")); continue
        age_h = (time.time() - calendar.timegm(time.strptime(s["updated_at"][:19], "%Y-%m-%dT%H:%M:%S"))) / 3600   # Supabase stores UTC
        if st.get("done"):
            patch(s["id"], status="fetching"); finish(s)
        elif st.get("status") == "running" and s["status"] != "running":
            patch(s["id"], status="running")
        elif age_h > GIVE_UP_H and s["status"] == "queued":
            patch(s["id"], status="failed", error="No Kaggle GPU became free within 11 hours. Press Try again.")
    busy = len([s for s in rows("select=id&status=in.(queued,running,fetching)")])
    waiting = rows("select=*&status=eq.uploaded&order=created_at")
    for s in [w for w in waiting if not video_ok(w)]:
        log("refused", s["id"], "its video path is not this scan's own upload")
        patch(s["id"], status="failed", metrics=None, kaggle_name=None, error="The uploaded video could not be found. Delete this scan and upload the video again.")
    waiting = [w for w in waiting if video_ok(w)]
    for n, s in enumerate(waiting):
        if busy >= MAX_ACTIVE:
            log("at the limit of", MAX_ACTIVE, "active runs; the rest wait")
            for w in waiting[n:]: note(w, f"{MAX_ACTIVE} scans are already running. This one starts when one of them finishes.")
            break
        why = "No cloud GPU is connected to this site yet."
        if modal_ready():
            spent = modal_spent_usd()
            if spent + MODAL_USD_PER_H <= MODAL_BUDGET:
                err = submit_modal(s)
                if err is None: busy += 1; continue
                why = f"The GPU service did not accept the run ({err}). It is tried again every few minutes."
            else:
                log(f"Modal budget reached (~${spent:.2f} of ${MODAL_BUDGET:.0f} this month); using Kaggle")
                why = "This month's free GPU time is used up. Scans start again when the month turns over."
        if not os.environ.get("KAGGLE_API_TOKEN") and not (Path.home() / ".kaggle").exists():
            log("no Kaggle login; scan waits:", why)
            for w in waiting[n:]: note(w, why)
            break
        submit(s); busy += 1


if __name__ == "__main__":
    main()
