# cloud/ : gsplat trainer for the alpha-aware experiments (UNTESTED)

Written 2026-12-02 without GPU access. Syntax-checked only. Expect to fix small API mismatches on the first run (gsplat versions differ).

## What you need
- One Linux GPU box (16-24 GB is plenty; the scene has ~100k splats), NVIDIA driver installed, Python 3.10+.
- The dataset folder from the laptop: `C:\Games\3dgs\E-006\job\brush_data\alpha` (about 600 MB; `images/` RGBA PNGs + `sparse/0/` text model, PINHOLE).

## Steps
1. Copy `cloud/` and the dataset to the box (scp/rsync; place the dataset at `~/data/e006_alpha`).
2. `bash setup_cloud.sh` (installs torch + gsplat in a venv; check the printed `cuda True`).
3. First smoke run: `python gsplat_train.py ~/data/e006_alpha ~/out/smoke --steps 500`. Fix any API errors.
4. `bash run_experiments.sh` : plain masked baseline, alpha loss 0.1 and 1.0, importance pruning 30% and 50%.
5. Copy `~/out/*/metrics.json` and `splats.ply` back; compare with `experiments/E-007/results.md` (Brush default: core 23.67 dB, 112k splats).

## What the script does
- Same split as Brush (`--eval-split-every 8`), same fair metrics (core / edge / support PSNR).
- Loss on black: L1 + SSIM against photo*matte, plus an L1 loss on the rendered alpha against the matte (`--alpha-w`).
- `--prune-frac` removes the least important splats (opacity x scale^2 x visibility; a heuristic of ours, not a published method) at `--prune-at` and fine-tunes.
- Writes a standard 3DGS PLY that opens in SuperSplat.

## Caveats
- Image size differs from Brush (we render at 1280 long side); compare gaps between arms inside the gsplat runs first, then to Brush only as a rough check.
- n = 1 seed. Edge PSNR is biased toward rgb arms (see the E-006 erratum), so the claim to test is the core PSNR and splat count.
