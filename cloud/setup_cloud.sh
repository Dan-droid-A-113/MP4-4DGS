#!/usr/bin/env bash
# One-time setup on a fresh Linux GPU box (Ubuntu, NVIDIA driver present, Python 3.10+). UNTESTED here: no GPU in the authoring session.
set -e
python3 -m venv ~/gs && source ~/gs/bin/activate
pip install --upgrade pip
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124   # pick the cu* that matches `nvidia-smi`
pip install gsplat opencv-python-headless numpy
python - <<'PY'
import torch, gsplat; print("torch", torch.__version__, "cuda", torch.cuda.is_available(), "gsplat", gsplat.__version__)
PY
echo "Upload the dataset folder (images/ + sparse/0/) as ~/data/e006_alpha, then run cloud/run_experiments.sh"
