# majja3d (local web UI)

Start: double-click `MAJJA3D.bat` in the workspace root. A browser tab opens at http://127.0.0.1:7433/ (next free port if busy). Keep the console window open; closing it stops the UI and any run it started.

What it does
- Drop (or choose, or paste the path of) one or more videos; uploads are copied to `data\uploads\`.
- Pipeline steps track: click a step to stop after it; presets (Smoke test, Object clip, Pair of objects, High quality).
- Settings in 7 sections, each with an (i) hover box: what the option does, what changes, and what our experiments measured (E-numbers). Changed settings are marked and can be reset one by one.
- Live command preview (copyable) built from a fixed whitelist of options, live run view with stage progress, ETA and log, Stop button.
- Jobs tab: every job in `jobs\` with PSNR (alpha vs rgb), montage/hint preview, PLY paths, Open folder.

Design notes
- Standard-library Python server (`ui\majja3d\server.py`) + one HTML file; no installs, no internet needed (the Geist font is loaded from Google Fonts if online, with system fallbacks).
- Listens on 127.0.0.1 only; checks the Host header; POSTs need an `X-Majja` header; commands are built from the option schema, never from free text (except the "Extra Brush flags" and "Target" strings, passed as a single `--flag=value` argument).
- One run at a time. It writes `out\_run.flag` and starts `tools\keep_awake.ps1` like the bat launchers; a flag left by another run triggers a prompt.
- `--review` (pause for mask check) is not offered: the UI has no terminal. Use "Stop after: Subject hints" and open the Hint masks link in Jobs instead.
- New pipeline flags added for the UI: `--hint-quality`, `--matte-scale`, `--despill` (all in the matte cache key; existing jobs rerun the matte stage once).

Known limits
- Despill has no effect on the splat today: the pipeline asks CorridorKey for alpha only and trains on photo x matte. The control is wired but labelled "no effect yet".
- `--matte-scale` below 1.0 is untested.
- Tested in a headless browser against a stand-in pipeline and read-only against the real jobs folder; the first real run from the UI on the laptop is still to be done.

## Phone mode (MAJJA3D_PHONE.bat)
Same UI on port 7440, reachable from other devices on the same Wi-Fi at http://<laptop-ip>:7440/ after entering a 6-digit PIN (new each start; shown in the top bar on the laptop and printed in the console). 5 wrong PINs lock for a minute; the login cookie lasts 30 days. The launcher frees ports 7433/7440 first, so running it again restarts the UI.

## 3D viewer (viewer.html)
Jobs tab -> View 3D (alpha_clean model by default) or Compare arms (alpha vs rgb side by side, synced camera). Own WebGL2 Gaussian-splat renderer, no downloads: orbit/pan/zoom with mouse or touch, turntable, flip up axis, points mode, splat size, background, screenshot. Reads base colour only (SH degree 0) so there is no view-dependent shading. Camera jumps to the COLMAP training views are not built. Tested with a synthetic PLY in headless Chrome (orientation and handedness checked) and on the real ob_laptop_b1_1 alpha_clean model in the laptop browser (11,626 splats loaded and drew); not yet tried on the phone.

## Kaggle option
Pipeline tab: Run on = This computer | Kaggle GPU. Cloud runs appear at the top of the Jobs tab. Setup and caveats: docs/CLOUD.md. Not yet run against live Kaggle.
