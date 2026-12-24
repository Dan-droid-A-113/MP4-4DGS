"""The owner's dashboard for the hosted app: one JSON document with Modal's usage this month and what every scan is doing.

Served by modal_app.admin_api, and only to the owner: the request must carry a Firebase ID token (the one the site already
holds after Google sign-in) whose verified Google e-mail equals MAJJA_ADMIN_EMAIL. That address lives in the Modal secret
"majja3d-admin", not in this repository:   modal secret create majja3d-admin MAJJA_ADMIN_EMAIL=you@example.com
Everyone else, signed in or not, gets the same refusal and no data.

Nothing here leaves the two services the app already uses: usage comes from Modal's billing API (the container's own
credentials), scans from Supabase (service-role key from the secret "majja3d-supabase"). Scan titles are left out and
user ids are cut to six characters: enough to tell accounts apart and to look one up in the Firebase console."""
import calendar, datetime as dt, os, re, time

PROJECT = os.environ.get("MAJJA_FIREBASE_PROJECT", "majja3d")
JWKS = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"   # Firebase ID-token keys
CREDIT = float(os.environ.get("MAJJA_MODAL_CREDIT_USD", "30"))          # Modal Starter plan: free credit per month
STORAGE_MB = float(os.environ.get("MAJJA_STORAGE_MB", "1024"))          # Supabase free plan: 1 GB of files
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
    try: return float(x)
    except (TypeError, ValueError): return 0.0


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


def scan_rows():
    import requests
    url, key = os.environ["SUPABASE_URL"].rstrip("/"), os.environ["SUPABASE_SERVICE_KEY"]
    r = requests.get(f"{url}/rest/v1/scans?select=id,user_id,status,kaggle_name,created_at,updated_at,error,video_bytes,ply_bytes,metrics,settings"
                     "&order=created_at.desc&limit=2000", headers={"apikey": key, "Authorization": f"Bearer {key}"}, timeout=30)
    r.raise_for_status()
    return r.json()


def scan_stats(rows, now=None):
    """Counts, queue, storage, one line per account and the latest scans, from the rows of public.scans (newest first)."""
    now = now or dt.datetime.now(UTC)
    month = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    by_status, users, recent, waits, mins, per_day = {}, {}, [], [], [], {}
    video = ply = gpu_month = this_month = 0.0
    for s in rows:
        m = s.get("metrics") if isinstance(s.get("metrics"), dict) else {}
        st, c, u = s.get("status") or "?", _when(s.get("created_at")), _when(s.get("updated_at"))
        by_status[st] = by_status.get(st, 0) + 1
        video += _f(s.get("video_bytes")); ply += _f(s.get("ply_bytes"))
        gpu = min(max(_f(m.get("gpu_seconds")), 0.0), 4 * 3600)
        took = (u - c).total_seconds() / 60 if c and u and st in ("done", "failed") else None
        if c and c >= month:
            this_month += 1; gpu_month += gpu
        if c and (now - c).days < 14: per_day[c.strftime("%Y-%m-%d")] = per_day.get(c.strftime("%Y-%m-%d"), 0) + 1
        if st == "done" and took is not None: mins.append(took)
        if st == "uploaded" and u: waits.append((now - u).total_seconds() / 60)
        uid = str(s.get("user_id") or "?")
        p = users.setdefault(uid, {"user": uid[:6], "scans": 0, "done": 0, "failed": 0, "active": 0, "gpu_min": 0.0, "mb": 0.0, "last": ""})
        p["scans"] += 1; p["gpu_min"] += gpu / 60; p["mb"] += (_f(s.get("video_bytes")) + _f(s.get("ply_bytes"))) / 1e6
        p["done" if st == "done" else "failed" if st == "failed" else "active"] += 1
        p["last"] = max(p["last"], str(s.get("created_at") or "")[:16])
        if len(recent) < 25:
            q = s.get("settings") if isinstance(s.get("settings"), dict) else {}
            prog = m.get("progress") if isinstance(m.get("progress"), dict) else {}
            recent.append({"id": str(s.get("id"))[:8], "user": uid[:6], "status": st, "created": str(s.get("created_at") or "")[:16],
                           "minutes": round(took, 1) if took is not None else None, "gpu_min": round(gpu / 60, 1) if gpu else None,
                           "backend": m.get("backend") or ("modal" if str(s.get("kaggle_name") or "").startswith("modal:") else None),
                           "stage": m.get("stopped_at") or prog.get("stage"),
                           "quality": q.get("quality"), "mb": round(_f(s.get("video_bytes")) / 1e6, 1), "splats": m.get("splats"),
                           "error": re.sub(r"^\[\d\d:\d\d:\d\d\]\s*", "", str(s.get("error") or ""))[:240]})
    done, failed = by_status.get("done", 0), by_status.get("failed", 0)
    mins.sort()
    return {
        "total": len(rows), "by_status": by_status, "this_month": int(this_month), "accounts": len(users),
        "active": sum(by_status.get(k, 0) for k in ("queued", "running", "fetching")), "waiting": by_status.get("uploaded", 0),
        "oldest_wait_min": round(max(waits), 1) if waits else None,
        "success": round(done / (done + failed), 3) if done + failed else None,
        "median_minutes": round(mins[len(mins) // 2], 1) if mins else None, "gpu_min_month": round(gpu_month / 60, 1),
        "storage": {"video_mb": round(video / 1e6, 1), "result_mb": round(ply / 1e6, 1), "limit_mb": STORAGE_MB,
                    "frac": round(min(1.0, (video + ply) / 1e6 / STORAGE_MB), 4) if STORAGE_MB else 0},
        "per_day": [{"day": k, "scans": v} for k, v in sorted(per_day.items())],
        "people": sorted(({**p, "gpu_min": round(p["gpu_min"], 1), "mb": round(p["mb"], 1)} for p in users.values()), key=lambda p: (-p["scans"], p["user"]))[:50],
        "recent": recent,
    }


def snapshot():
    out = {"at": dt.datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")}
    for name, fn in (("modal", modal_usage), ("scans", lambda: scan_stats(scan_rows()))):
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
        try: check(auth[7:].strip())
        except Denied: return JSONResponse({"error": "not allowed"}, 403, headers={"Cache-Control": "no-store"})
        if cache["v"] is None or time.time() - cache["t"] > 60 or request.query_params.get("fresh") == "1" and time.time() - cache["t"] > 5:
            cache.update(t=time.time(), v=get_snapshot())
        return JSONResponse(cache["v"], headers={"Cache-Control": "no-store"})
    return api
