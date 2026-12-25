# Hosted majja3d: setup

The hosted app is three free services wired together:

```
 browser (GitHub Pages: web/)          Supabase                         GitHub Actions (every 10 min)        Kaggle
 sign in with Google  ───────────▶  auth + scans table (RLS)  ◀──────  cloud/supabase_worker.py  ─────────▶  GPU notebook
 upload video  ──────────────────▶  videos/<user>/…             ──────▶  downloads, submits         ◀────────  runs pipeline
 view scan  ◀────────────────────  scans/<user>/<id>/scan.ply  ◀──────  uploads result, thumbnail
```

Every scan row and file is private to the account that made it (row-level security on the table, per-user folders in
storage). The worker uses the service-role key, which only lives in GitHub secrets.

Until `web/js/config.js` has keys, the site runs in **demo mode**: no sign-in, one sample scan, simulated uploads.

## 1. Supabase project (free)

1. Create a project at supabase.com. Pick a region near you; note the database password somewhere safe.
2. **SQL Editor → New query**: paste all of `supabase/schema.sql`, press **Run**.
3. **Project Settings → API**: copy the **Project URL** and the **anon public** key into `web/js/config.js`.
   (The anon key is public by design. Never put the `service_role` key in the web app.)

Free plan limits that shape the app: 1 GB of storage in total, 50 MB per file, and the project pauses after a week
with no activity (open the dashboard to wake it). The web app shrinks videos over 50 MB in the browser before upload,
and the worker trims scans over 50 MB: first the unused normals, then the finest view-dependent colour, and only then the splats
that cover the least of the picture.

## 2. Google sign-in

1. In Google Cloud Console create an **OAuth client ID** (type: Web application). Under *Authorised redirect URIs* add
   the callback shown in Supabase → **Authentication → Providers → Google** (it looks like
   `https://<project>.supabase.co/auth/v1/callback`).
2. Paste the client ID and secret into that Supabase Google provider and enable it.
3. Supabase → **Authentication → URL Configuration**: set *Site URL* to your Pages address
   (`https://dan-droid-a-113.github.io/MP4-4DGS/`) and add it to *Redirect URLs* as well.

## 3. GitHub Pages

Repo **Settings → Pages → Source: GitHub Actions**. Every push that changes `web/` redeploys the site
(`.github/workflows/pages.yml`).

## 4. Worker secrets

Repo **Settings → Secrets and variables → Actions**, add:

| Secret | Where it comes from |
|---|---|
| `SUPABASE_URL` | Supabase → Project Settings → API → Project URL |
| `SUPABASE_SERVICE_KEY` | same page, **service_role** key (secret: it bypasses row-level security) |
| `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` | modal.com → Settings → API Tokens → New Token (first choice: starts in seconds) |
| `KAGGLE_API_TOKEN` | Kaggle → Settings → API → Generate New Token (fallback when Modal is not set or its monthly budget is used) |

Optional variables: `KAGGLE_USERNAME` (defaults to `dan89p13`), `MAJJA_MODAL_BUDGET_USD` (defaults to `25`).

### Modal (free credit, no queue)

1. Sign up at modal.com and add a card (needed for the Starter plan's $30/month free credit).
2. In Modal's billing settings, set a workspace spending limit as low as it allows, so nothing is ever charged.
3. Create an API token and save it as the two secrets above.
4. Actions → **Deploy GPU worker to Modal** → Run workflow. The first build downloads about 5 GB of model weights
   (15–25 min); later deploys reuse it. Re-run it after changing the Supabase secrets.

The worker estimates this month's Modal use from each scan's recorded GPU time (about $1 per hour) and switches to Kaggle
before it reaches `MAJJA_MODAL_BUDGET_USD`, so the free credit is not exceeded. The **Scan worker** workflow then runs every
5 minutes; it does nothing until the secrets exist. Run it by hand from the Actions tab to test.

## How a scan moves

`uploading` (browser) → `uploaded` (browser, when the upload finishes) → `queued` (worker started a Modal or Kaggle run)
→ `running` → `fetching` → `done`, or `failed` with a plain-language reason and a **Try again** button.

While a scan is `running` on Modal, `run_scan` keeps `metrics.progress` on its row current (which of the ten pipeline
stages, the training step, the time of the last output), and the scan page shows it live. A scan the worker cannot start
keeps its status and gets the reason in `error` ("The GPU service did not accept the run (…)", "2 scans are already
running", "This month's free GPU time is used up"); the scan page shows that too, and flags any scan that has waited
longer than it should. So when Modal is not working, the scan page says so: check it first, then Modal → Apps →
majja3d → Logs.

A run that fails keeps the end of its pipeline output as `run_log.txt` in the scan's own folder (`metrics.log`), because
Modal drops its logs after a while. A video the pre-flight check rejects fails with the check's reason, and the scan page
offers **New scan** instead of **Start again**: the same video stops at the same place and costs GPU time each time.

The worker only opens a video stored as `videos/<owner id>/<scan id>.<ext>`; any other `video_path` fails the scan. The
same rule, and a reset of the worker-owned columns on new rows, is in `supabase/schema.sql` (triggers `scans_guard` and
`scans_new`): after pulling a change to that file, run it again in the Supabase SQL Editor. It is safe to re-run.

### What is in the video

The upload page asks what the video shows, and the answer sets `settings.subject` and the detection target:

| Choice | Sent as | What the run does |
|---|---|---|
| Object | `subject: "auto"`, one instance | Finds the main thing, cuts it out, trains the cut-out (alpha) and an uncut version (RGB) |
| Person | `subject: "person"` | Same, with the detector told to look for a person |
| Several objects | `subject: "auto"`, `instances: "all"` | Same, keeping every instance the detector finds |
| Room | `subject: "room"` | No detection and no matting. The worker drops the cut-out options and adds `--scene=room`; the pipeline writes a full matte for every frame and trains one model on the whole picture. Files: `alpha` (shown as **Room**) and `alpha_clean` (**Room clean**). No RGB version, because it would be the same model. |

RGB versions and Room scans are trained with `--whole`, which keeps free space empty (`docs/DECISIONS.md` D-015).

The Room path has run end to end on Modal (all ten stages plus the upright step, 361 of 378 frames placed, 231,412
splats, 24 MB), but on a clip of an object on a desk. A real room, filmed from inside, has not been scanned yet.

### Filming on the page

**Film it here** on the upload page (`web/js/capture.js`) opens the device's back camera and records with
`MediaRecorder`. The phone's motion sensors (`deviceorientation`) give the direction the camera points, and a ring
shows which directions have been filmed: one ring for a loop around an object or person, three (phone level, tilted
up, tilted down) for a room. The prompt names the nearest gap ("Turn right", "Tilt up to the ceiling line", "Step to
your left") and says "Slower" above 45 degrees a second. The recording stays on the device until **Use this video**.

- The sensors say where the camera points, not where the phone is. Walking along the walls is asked for in words;
  a full ring filmed from one spot still makes a poor scan.
- iOS asks for motion access on the first tap of the record button. Without sensors (a laptop, access refused) the
  prompts follow a timed script and no ring is drawn.
- The bit rate is set so the longest recording (60 s, or 100 s for a room) stays under the 50 MB upload limit.
- Not tried on a phone yet. In desktop Chromium, with a drawn picture in place of the camera and made-up sensor
  events, the prompts, the ring, the review and the hand-over to the upload were checked.

Some browsers record without writing the video's length into the file (the page's own shrink step does the same).
The pipeline's first stage then rewrites the header with `ffmpeg -c copy` before counting frames; without that it
would have extracted every frame of the video.

### Which way is up

A scan comes out in the axes COLMAP happened to choose. After a Modal run, `cloud/orient.py` works out which way is
up from the camera path (the phone is held roughly level, so the cameras' sideways axes span the floor plane; if the
phone was rolled, the plane of a walked loop is used instead) and turns every `.ply` so that up is the file's −Y
axis, which is the convention other splat viewers expect. `metrics.upright` records the tilt it removed and the
method. If neither test is clear the files are left as they were. On 21 local jobs with a visible floor or table,
the error against that surface went from a median of 31.6° (worst 84°) to 5.2° (worst 31.6°); see D-013 in
`docs/DECISIONS.md`. Scans made before this step keep their tilt, and the Kaggle path does not run it.

To see what Modal has cost this month: `modal billing summary`, and `modal billing report --for "this month"
--show-resources` for the split between the poller (CPU, memory) and scans (L4).

## The owner's dashboard

Signed in as the owner, the site has a **Dashboard** page (`#/admin`): Modal credit used this month, cost per day, every
account's scans, the queue and storage. Nobody else sees the link or can load the numbers.

- `cloud/admin_stats.py` is served by `modal_app.admin_api`, a small web app at
  `https://<workspace>--majja3d-admin.modal.run`. It answers only a request carrying the Firebase ID token of a Google
  sign-in whose verified e-mail equals `MAJJA_ADMIN_EMAIL`; anyone else gets 401/403 and no data. It reads Modal's
  billing API and the `scans` table; scan titles are left out and user ids are cut to six characters.
- The owner's address is kept out of the repository. Set it once (needed before a deploy, or the deploy fails):
  `modal secret create majja3d-admin MAJJA_ADMIN_EMAIL=you@example.com`
- The site finds the service through `ADMIN_LOCK` in `web/js/config.js`: its address, encrypted with a key made from
  the owner's e-mail. Print a new line with
  `python cloud/make_admin_lock.py you@example.com https://<workspace>--majja3d-admin.modal.run`.
  For every other account the lock does not open, so the page does not exist for them.
- Cost: one container of the smallest size, only while the page is open (it stops ten seconds after the last request).

At most two scans run at once (`MAJJA_MAX_ACTIVE`); the rest wait. A scan still queued after 11 hours is
marked failed. Kaggle gives 30 free GPU hours a week per account; a Balanced scan uses about 35 minutes.

## Privacy

People's videos and scans sit in your Supabase project and pass through your Kaggle account (as private datasets and
notebooks). The worker does not delete them from Kaggle; clear old `majja3d-in-*` datasets there from time to time.
