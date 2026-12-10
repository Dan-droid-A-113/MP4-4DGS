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
and the worker trims scans over 50 MB by dropping the faintest splats.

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

At most two scans run at once (`MAJJA_MAX_ACTIVE`); the rest wait. A scan still queued after 11 hours is
marked failed. Kaggle gives 30 free GPU hours a week per account; a Balanced scan uses about 35 minutes.

## Privacy

People's videos and scans sit in your Supabase project and pass through your Kaggle account (as private datasets and
notebooks). The worker does not delete them from Kaggle; clear old `majja3d-in-*` datasets there from time to time.
