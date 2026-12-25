"""The owner's dashboard for the hosted app: one JSON document with Modal's usage this month and what each account has used.

Served by modal_app.admin_api, and only to the owner: the request must carry a Firebase ID token (the one the site already
holds after Google sign-in) whose verified Google e-mail equals MAJJA_ADMIN_EMAIL. That address lives in the Modal secret
"majja3d-admin", not in this repository:   modal secret create majja3d-admin MAJJA_ADMIN_EMAIL=you@example.com
Everyone else, signed in or not, gets the same refusal and no data.

Nothing here leaves the two services the app already uses: Modal's billing API (the container's own credentials) and
Supabase (service-role key from the secret "majja3d-supabase"). The owner sees each account's Gmail, credits, GPU time and
storage, and for every run its video length, settings and credits. Left out: scan titles and ids, error texts, anything a
person typed into an option, and full user ids (six characters are enough to look an account up in the Firebase console)."""
import calendar, datetime as dt, json, math, os, re, time

PROJECT = os.environ.get("MAJJA_FIREBASE_PROJECT", "majja3d")
JWKS = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"   # Firebase ID-token keys
CREDIT = float(os.environ.get("MAJJA_MODAL_CREDIT_USD", "30"))          # Modal Starter plan: free credit per month
STORAGE_MB = float(os.environ.get("MAJJA_STORAGE_MB", "1024"))          # Supabase free plan: 1 GB of files
GPU_USD_PER_S = float(os.environ.get("MAJJA_GPU_USD_PER_S", "0.000206"))   # Modal's list price for an L4, from modal.com/pricing on 25 Dec 2026
OVERHEAD = 1.35                                       # a run's whole cost over its GPU's alone when this month's bill cannot tell (17 Dec 2026: 1.33)
QUALITIES = ("quick", "fast", "balanced", "high")
TYPED = ("target", "brush_args", "name")             # the free-text options of ui/majja3d/server.py SCHEMA; the same list is in supabase/schema.sql
# who may call from a browser: the site, and a local copy of it while developing. The token is the lock; this is tidiness.
ORIGINS = os.environ.get("MAJJA_SITE_ORIGINS", r"^(https://dan-droid-a-113\.github\.io|http://(localhost|127\.0\.0\.1)(:\d+)?)$")
UTC = dt.timezone.utc


class Denied(Exception):
    pass


_keys = None


def signing_key(token):
    """Google's public key for this token (fetched once per container, refreshed when Google rotates it)."""
    import jwt
    global _keys
    _keys = _keys or jwt.PyJWKClient(JWKS, cache_keys=True, lifespan=3600)
    return _keys.get_signing_key_from_jwt(token).key


def owner_of(token, admin_email=None, project=None, key_for=signing_key):
    """The claims of a Firebase ID token when it is the owner's own Google sign-in; Denied for anything else."""
    import jwt
    admin = (admin_email or os.environ.get("MAJJA_ADMIN_EMAIL") or "").strip().lower()
    project = project or PROJECT
    if not admin or "@" not in admin: raise Denied("no owner is set")
    try:
        c = jwt.decode(token, key_for(token), algorithms=["RS256"], audience=project, issuer=f"https://securetoken.google.com/{project}",
                       options={"require": ["exp", "iat", "aud", "iss", "sub"]}, leeway=30)
    except Exception as e:  # noqa  (bad signature, expired, wrong project, not a token at all)
        raise Denied("sign-in not accepted") from e
    # a Google sign-in with an address Google itself has verified: an e-mail typed into some other sign-in method does not count
    if not c.get("sub") or c.get("email_verified") is not True or (c.get("firebase") or {}).get("sign_in_provider") != "google.com":
        raise Denied("not a verified Google sign-in")
    if str(c.get("email") or "").strip().lower() != admin:
        raise Denied("not the owner")
    return c


def _f(x):
    try: x = float(x)
    except (TypeError, ValueError, OverflowError): return 0.0
    return x if math.isfinite(x) else 0.0


def _when(iso):
    try: return dt.datetime.strptime(str(iso)[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=UTC)
    except ValueError: return None


GPU_NAMES = re.compile(r"^(T4|L4|L40S|A10G?|A100.*|H100|H200|B200|RTX.*|GPU.*)$", re.I)


def modal_usage(now=None):
    """This month's Modal cost: totals, what it was spent on, one row per day, and a simple forecast."""
    import modal
    now = now or dt.datetime.now(UTC)
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    ws = modal.Workspace.from_context()
    s = ws.billing.summary()
    rep = ws.billing.report(start=first, end=now, resolution="d")         # whole days only: today is in the summary, not here
    days, by_res, by_app = {}, {}, {}
    for r in rep:
        d = days.setdefault(r.interval_start.strftime("%Y-%m-%d"), {"gpu": 0.0, "cpu": 0.0, "memory": 0.0, "other": 0.0})
        by_app[r.description or r.object_id] = by_app.get(r.description or r.object_id, 0.0) + _f(r.cost)
        for k, v in r.cost_by_resource.items():
            by_res[k] = by_res.get(k, 0.0) + _f(v)
            d["gpu" if GPU_NAMES.match(k) else "cpu" if k == "CPU" else "memory" if k == "Memory" else "other"] += _f(v)
    return usage_view(_f(s.metered_cost), _f(s.billed_cost), {k: _f(v) for k, v in s.metered_cost_breakdown.items()},
                      {k: _f(v) for k, v in s.adjustments.items()}, days, by_res, by_app, now)


def usage_view(metered, billed, breakdown, adjustments, days, by_res, by_app, now):
    dim = calendar.monthrange(now.year, now.month)[1]
    gone = (now.day - 1) + (now.hour * 3600 + now.minute * 60 + now.second) / 86400       # days of this month already over
    full = [dict(day=k, **{n: round(v, 4) for n, v in d.items()}, cost=round(sum(d.values()), 4)) for k, d in sorted(days.items())]
    # what a day costs with no scans at all: the upload poller. Taken from the days without GPU use.
    quiet = sorted(d["cost"] for d in full if d["gpu"] == 0)
    return {
        "month": now.strftime("%B %Y"), "credit": CREDIT, "used": round(metered, 2), "left": round(max(0.0, CREDIT - metered), 2),
        "billed": round(billed, 2), "frac": round(min(1.0, metered / CREDIT), 4) if CREDIT else 0,
        "forecast": round(metered / gone * dim, 2) if gone >= 1 else None,
        "idle_per_day": round(quiet[len(quiet) // 2], 3) if quiet else None,
        "breakdown": {k: round(v, 2) for k, v in breakdown.items() if abs(v) >= 0.005},
        "adjustments": {k: round(v, 2) for k, v in adjustments.items() if abs(v) >= 0.005},
        "by_resource": {k: round(v, 2) for k, v in sorted(by_res.items(), key=lambda kv: -kv[1]) if v >= 0.005},
        "by_app": {k: round(v, 2) for k, v in sorted(by_app.items(), key=lambda kv: -kv[1]) if v >= 0.005},
        "days": full, "days_in_month": dim, "resets": (now.replace(day=1) + dt.timedelta(days=32)).replace(day=1).strftime("%d %b %Y").lstrip("0"),
    }


def pages(query):
    """Every row of a Data API query, or None when its table or function does not exist. Supabase cuts each answer at 1000 rows, so it asks until nothing is left."""
    import requests
    url, key = os.environ["SUPABASE_URL"].rstrip("/"), os.environ["SUPABASE_SERVICE_KEY"]
    out = []
    while True:
        r = requests.get(f"{url}/rest/v1/{query}&limit=1000&offset={len(out)}", headers={"apikey": key, "Authorization": f"Bearer {key}"}, timeout=30)
        if r.status_code == 404 and any(c in r.text for c in ("PGRST205", "PGRST202", "42P01", "42883")): return None
        r.raise_for_status()
        # a hand-made request can store a number with thousands of digits in a scan's settings; read as an int it would raise
        page = json.loads(r.text, parse_int=lambda n: int(n) if len(n) < 19 else float(n))
        if not page: return out
        out += page


def usage_rows():
    """(profiles, usage_log, scans, storage_used); all but the scans are None until the dashboard block of supabase/schema.sql has been run."""
    people = pages("profiles?select=user_id,email,last_seen&order=user_id")
    runs = pages("usage_log?select=user_id,ended_at,status,settings,video_bytes,video_seconds,gpu_seconds,backend&order=id")
    more = ",settings,metrics,kaggle_name" if runs is None else ""        # without the log the runs have to come from the scans themselves
    scans = pages(f"scans?select=user_id,status,video_bytes,ply_bytes,created_at,updated_at{more}&order=created_at,id")
    if scans is None: raise RuntimeError("the scans table was not found")
    return people, runs, scans, pages("rpc/storage_used?order=user_id,bucket")


def runs_of_scans(scans):
    """Rows shaped like usage_log from public.scans, for as long as there is no log. Like the log, only runs that used a GPU for a known time."""
    out = []
    for s in scans:
        m = s.get("metrics") if isinstance(s.get("metrics"), dict) else {}
        if _f(m.get("gpu_seconds")) <= 0: continue
        out.append({**{k: s.get(k) for k in ("user_id", "status", "settings", "video_bytes")}, "ended_at": s.get("updated_at"),
                    "gpu_seconds": m.get("gpu_seconds"), "video_seconds": m.get("video_seconds"),
                    "backend": m.get("backend") or ("modal" if str(s.get("kaggle_name") or "").startswith("modal:") else None)})
    return out


def gpu_price(modal):
    """What an hour of a scan really costs. Modal bills the GPU, the CPU and the memory of a run separately, so the GPU's list price alone is too
    low: this month's bill says by how much. Every GPU day's cost, less what a day costs with no scans, is divided by its GPU part."""
    days = [d for d in modal.get("days") or [] if d["gpu"] >= 0.01]        # under a cent (50 s) is a test or a deploy, not a scan
    if days: more, how = (sum(d["cost"] for d in days) - len(days) * (modal.get("idle_per_day") or 0)) / sum(d["gpu"] for d in days), "bill"
    else: more, how = OVERHEAD, "list"
    return {"usd_per_gpu_hour": round(GPU_USD_PER_S * 3600 * min(max(more, 1.0), 2.5), 4), "how": how}


def settings_view(s):
    """(subject, quality, option values) of a run. Words a person typed are left out: they say what the scan shows."""
    s = s if isinstance(s, dict) else {}
    v = s.get("values") if isinstance(s.get("values"), dict) else {}
    keep = {k: x for k, x in v.items() if k not in TYPED and re.fullmatch(r"[a-z_]{1,24}", k)
            and (re.fullmatch(r"[a-z0-9_-]{1,16}", x) if isinstance(x, str) else isinstance(x, bool) or isinstance(x, (int, float)) and abs(x) < 1e12)}
    subject = s.get("subject") if s.get("subject") in ("room", "person") else "pair" if v.get("instances") == "all" else "object"
    quality = "quick" if v.get("quick") is True else next((q for q in (v.get("quality"), s.get("quality")) if isinstance(q, str) and q in QUALITIES), "balanced")
    return subject, quality, keep


def usage_stats(profiles, log, scans, stored=None, modal=None, owner=None, now=None):
    """Credits, GPU time and storage per account, and the report per run. profiles, log and stored are None when the
    database does not have them yet. stored is the size of the files that are really there, per account and bucket; without it the sizes come from the
    scans, where the browser wrote the video's and leftover files do not show. modal is what modal_usage returned; owner holds the claims of the owner's own token, which name the owner's account without a profile."""
    now, modal, owner = now or dt.datetime.now(UTC), modal if modal and "error" not in modal else {}, owner or {}
    month, price = now.strftime("%Y-%m"), gpu_price(modal)
    stamp = lambda x: _when(x).strftime("%Y-%m-%dT%H:%M") if _when(x) else ""
    size = lambda x: min(max(_f(x), 0.0), STORAGE_MB * 1e6) / 1e6          # the browser reports a video's size: no file outgrows the storage
    mean = lambda xs, n: round(sum(xs) / len(xs), n) if xs else None
    email = {str(p.get("user_id")): p.get("email") for p in profiles or []}
    if owner.get("sub") and owner.get("email"): email.setdefault(str(owner["sub"]), str(owner["email"]).strip().lower())
    people, runs = {}, []

    def person(uid):
        return people.setdefault(uid, {"id": uid[:6], "email": email.get(uid) or None, "runs": 0, "finished": 0, "failed": 0, "credits_usd": 0.0,
                                       "credits_month_usd": 0.0, "gpu_min": 0.0, "video_mb": 0.0, "files_mb": 0.0, "last": ""})
    for r in runs_of_scans(scans) if log is None else log:
        if r.get("status") not in ("done", "failed"): continue          # no status: the scan was deleted and its run has not reported back
        uid, gpu, sec = str(r.get("user_id") or "?"), min(max(_f(r.get("gpu_seconds")), 0.0), 4 * 3600), _f(r.get("video_seconds"))
        subject, quality, values = settings_view(r.get("settings"))
        x = {"when": stamp(r.get("ended_at")), "id": uid[:6], "email": email.get(uid) or None, "status": r["status"], "video_sec": round(sec, 1) if 0 < sec < 86400 else None,
             "video_mb": size(r.get("video_bytes")), "subject": subject, "quality": quality, "values": values,
             "gpu_min": gpu / 60, "credits_usd": gpu / 3600 * price["usd_per_gpu_hour"] if r.get("backend") == "modal" else 0.0}
        runs.append(x); p = person(uid)
        p["runs"] += 1; p["finished" if x["status"] == "done" else "failed"] += 1; p["gpu_min"] += x["gpu_min"]; p["credits_usd"] += x["credits_usd"]
        if x["when"].startswith(month): p["credits_month_usd"] += x["credits_usd"]
        p["last"] = max(p["last"], x["when"])
    for f in stored or []: person(str(f.get("user_id") or "?"))["video_mb" if f.get("bucket") == "videos" else "files_mb"] += max(_f(f.get("bytes")), 0.0) / 1e6
    for s in scans:                                          # what is stored now; a deleted scan's files are gone, its run above is not
        p = person(str(s.get("user_id") or "?"))
        if stored is None: p["video_mb"] += size(s.get("video_bytes")); p["files_mb"] += size(s.get("ply_bytes"))
        if not p["runs"]: p["last"] = max(p["last"], stamp(s.get("created_at")))
    for q in profiles or []:
        p = person(str(q.get("user_id"))); p["last"] = p["last"] or stamp(q.get("last_seen"))

    done, lost, mine = [x for x in runs if x["status"] == "done"], [x for x in runs if x["status"] == "failed"], [x for x in runs if x["when"].startswith(month)]
    credits = lambda xs: sum(x["credits_usd"] for x in xs)

    def per_minute(xs):
        xs = [x for x in xs if x["video_sec"]]
        return round(credits(xs) / sum(x["video_sec"] / 60 for x in xs), 4) if xs else None
    efficiency = []
    for q in QUALITIES:
        of, ok = [x for x in runs if x["quality"] == q], [x for x in done if x["quality"] == q]
        if of: efficiency.append({"quality": q, "runs": len(of), "failed": len(of) - len(ok), "with_length": sum(1 for x in ok if x["video_sec"]),
                                  "video_sec": mean([x["video_sec"] for x in ok if x["video_sec"]], 1), "gpu_min": mean([x["gpu_min"] for x in ok], 1),
                                  "credits_usd": mean([x["credits_usd"] for x in ok], 4), "usd_per_video_min": per_minute(ok)})
    video, files = sum(p["video_mb"] for p in people.values()), sum(p["files_mb"] for p in people.values())
    wait = max(((now - _when(s.get("updated_at"))).total_seconds() / 60 for s in scans if s.get("status") == "uploaded" and _when(s.get("updated_at"))), default=0)
    return {
        "names": profiles is not None, "log": log is not None, "price": price,
        "month": {"scans_usd": round(credits(mine), 4), "other_usd": round(max(0.0, modal["used"] - credits(mine)), 4) if "used" in modal else None,
                  "runs": len(mine), "gpu_min": round(sum(x["gpu_min"] for x in mine), 1)},
        "people": [{**{k: v for k, v in p.items() if k != "last"}, **{k: round(p[k], 4) for k in ("credits_usd", "credits_month_usd")},
                    **{k: round(p[k], 1) for k in ("gpu_min", "video_mb", "files_mb")}, "total_mb": round(p["video_mb"] + p["files_mb"], 1), "last": p["last"]}
                   for p in sorted(people.values(), key=lambda p: (-p["credits_usd"], -p["runs"], p["email"] or "~", p["id"]))],
        "runs": [{**x, "video_mb": round(x["video_mb"], 1), "gpu_min": round(x["gpu_min"], 1), "credits_usd": round(x["credits_usd"], 4)}
                 for x in sorted(runs, key=lambda x: x["when"], reverse=True)[:500]],
        "efficiency": efficiency,
        "totals": {"runs": len(runs), "failed": len(lost), "credits_usd": round(credits(runs), 4), "failed_usd": round(credits(lost), 4),
                   "per_finished_usd": round(credits(done) / len(done), 4) if done else None, "usd_per_video_min": per_minute(done)},
        "storage": {"video_mb": round(video, 1), "result_mb": round(files, 1), "limit_mb": STORAGE_MB,
                    "frac": round(min(1.0, (video + files) / STORAGE_MB), 4) if STORAGE_MB else 0},
        "held_up_min": round(wait, 1) if wait > 10 else None,
    }


def snapshot(owner=None):
    out = {"at": dt.datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")}
    for name, fn in (("modal", modal_usage), ("usage", lambda: usage_stats(*usage_rows(), modal=out["modal"], owner=owner))):
        try: out[name] = fn()
        except Exception as e:  # noqa  (one source being down must not hide the other)
            print(f"dashboard: {name} unavailable:", repr(e), flush=True); out[name] = {"error": f"{type(e).__name__}: {str(e)[:160]}"}
    return out


def make_app(get_snapshot=snapshot, check=owner_of):
    from fastapi import FastAPI, Request
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    api.add_middleware(CORSMiddleware, allow_origin_regex=ORIGINS, allow_methods=["GET"], allow_headers=["authorization"], max_age=3600)
    cache = {"t": 0.0, "v": None}

    @api.get("/")
    def dashboard(request: Request):
        auth = request.headers.get("authorization") or ""
        if not auth.lower().startswith("bearer ") or len(auth) > 4096:
            return JSONResponse({"error": "sign in first"}, 401, headers={"Cache-Control": "no-store"})
        try: owner = check(auth[7:].strip())
        except Denied: return JSONResponse({"error": "not allowed"}, 403, headers={"Cache-Control": "no-store"})
        if cache["v"] is None or time.time() - cache["t"] > 60 or request.query_params.get("fresh") == "1" and time.time() - cache["t"] > 5:
            cache.update(t=time.time(), v=get_snapshot(owner))
        return JSONResponse(cache["v"], headers={"Cache-Control": "no-store"})
    return api
