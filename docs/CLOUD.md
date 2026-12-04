# Cloud runs on Kaggle (majja3d "Run on: Kaggle GPU")

Status 2026-12-02: written without access to Kaggle or any GPU. Syntax-checked; the server/UI plumbing and the "no token" error path were exercised locally; the notebook, gsplat trainer and Kaggle CLI calls have NOT run yet. The first real run is a smoke test.

## One-time setup (at the laptop, about 3 minutes)
1. Packages are already installed (kaggle 2.2.5, modal 1.7.0; `INSTALL_CLOUD_PKGS.bat` redoes it).
2. Kaggle: double-click `SETUP_KAGGLE.bat`. A browser page opens (`kaggle auth login`): sign in there. Alternative: Kaggle -> Settings -> API -> Generate New Token and save the token text as `%USERPROFILE%\.kaggle\access_token`. Neither goes through Claude.
3. On a new Kaggle account: verify your phone number (Settings), otherwise GPU and Internet stay locked.
4. Modal: double-click `SETUP_MODAL.bat` (browser login via `modal setup`), then restart majja3d.
5. In majja3d pick Run on -> Kaggle GPU or Modal GPU: the note under the selector says whether the login is found.

## Use
Pipeline tab -> add ONE video -> Run on: Kaggle GPU -> Send to Kaggle. Jobs tab shows the phase (uploading, waiting for a GPU, running, downloading, done). When Kaggle finishes, results are fetched automatically into `results\<name>\` (same file names as a local run) and open in the viewer. The laptop can be off after the upload only if you do not need the UI to fetch: the fetch happens when majja3d is running; otherwise press "Fetch results now" later.

## What happens
- `cloud/kaggle_run.py submit` zips code (tools, cloud, corridorkey, scripts, infer.py; about 0.2 MB) + the video + run.json into a PRIVATE dataset `majja3d-in-<name>`, then pushes `cloud/majja3d_kaggle.ipynb` as a private notebook `majja3d-<name>` with GPU + Internet on.
- The notebook installs requirements, pycolmap and gsplat, downloads the CorridorKey weights and three foundation models from Hugging Face (pinned revisions, `scripts/download_weights.py`, ~5 GB), then runs `tools/pipeline.py --trainer gsplat --sfm pycolmap` with your settings, and zips results + logs into `majja_results.zip`.
- Settings that only mean something locally (`--brush-args`, `--sfm`, `--no-gpu`, `--feature-type`, `--from`, `--redo`, `--stop-after`) are dropped for cloud runs.

## Differences from a local run (read before comparing numbers)
- Trainer is gsplat (`cloud/gsplat_train.py`), not Brush: different densification, SH degree up to 3, an extra alpha-vs-matte L1 loss (`--alpha-w`, default 0.1). Held-out PSNR is NOT comparable to the Brush numbers until we run the same clip both ways (planned: ob_laptop_b1_1).
- COLMAP runs as pycolmap on CPU (no CUDA exe), so poses take longer than on your laptop.
- `--max-splats` is a soft cap: densification stops when it is reached.
- Kaggle limits (weekly GPU hours, 12 h per session, Internet needing a verified phone) change; check Kaggle's page. Kaggle cannot be stopped from here: use the notebook page's Stop button.
- Data policy: send only your own clips. Objectron (computational-use licence) and the iStock clip stay local.

## Files
- `cloud/make_notebook.py` -> `cloud/majja3d_kaggle.ipynb` (regenerate after editing)
- `cloud/kaggle_run.py` (check / submit / status / pull), `cloud/gsplat_train.py`, `SETUP_KAGGLE.bat`
- `tools/pipeline.py`: `--trainer {brush,gsplat}`, `--alpha-w`, env `MAJJA_PY` for single-interpreter machines. Existing Brush jobs keep their stage cache.

## Hosted path (Modal), for when the laptop is not in the loop
Kaggle cannot serve a website or take jobs from one, so it is a test bed. The hosted route is a container on a pay-per-second GPU service. Status: written, NOT run (no Docker, GPU or Modal account here).
- `cloud/Dockerfile`: CUDA 12.1 image with torch, pycolmap, gsplat, requirements and the baked-in model weights; entrypoint `cloud/worker.py`.
- `cloud/worker.py`: `worker.py <video> --name N --args-json [...]` runs `pipeline.py --trainer gsplat` and writes `majja_results.zip` (same layout the Kaggle notebook produces).
- `cloud/modal_app.py`: `pip install modal`, `modal setup` (you log in), then `modal run cloud/modal_app.py --video <file> --name <n>`. It stages a code-only build context (about 0.6 MB; `cloud/_ctx/` is safe to delete), uploads the video to a Modal volume, runs on an L4, and unpacks into `results\<name>\`.
- First build downloads about 5 GB of weights, then is cached. Try `GPU = "T4"` in modal_app.py for the cheapest option.
- For a public site still to do: web app + queue + storage, accounts, upload limits, result deletion, a licence check (CorridorKey LICENSE and the NVIDIA/Microsoft/Google model terms), and cost limits.

### Modal inside majja3d (added)
Pipeline tab -> Run on -> Modal GPU. Setup: double-click `SETUP_MODAL.bat` (installs `modal` into gs-env, opens the browser login), restart majja3d. majja3d runs `modal run cloud/modal_app.py` as a child process: the Jobs card shows "Running on Modal" with the last log line and a Stop button; on success the results are already in `results\<name>\`. Unlike Kaggle, this needs the laptop and majja3d to stay on until the run ends (closing majja3d marks it failed). A detached mode is possible later. Untested against the live Modal service; the "not installed" error path was exercised.

