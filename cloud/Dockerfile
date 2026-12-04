# majja3d GPU worker image (used by cloud/modal_app.py; works on any Docker + NVIDIA host). UNTESTED: no Docker/GPU in the authoring session.
# Build context must contain only the code: tools/ cloud/ corridorkey/ scripts/ infer.py requirements.txt (modal_app.py stages that for you).
FROM nvidia/cuda:12.8.1-cudnn-devel-ubuntu24.04
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1 PYTHONUNBUFFERED=1 \
    TORCH_CUDA_ARCH_LIST="7.5;8.0;8.6;8.9;9.0" MAJJA_PY=/opt/venv/bin/python
ENV PATH=/opt/venv/bin:$PATH
# Ubuntu 24.04 ships Python 3.12 (CorridorKey's requirements, e.g. scipy>=1.16, need 3.11+; the first image on 22.04 / Python 3.10 failed there)
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-dev git ffmpeg libgl1 libglib2.0-0t64 ninja-build build-essential \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv && pip install --upgrade pip setuptools wheel
# same torch as the laptop venv (2.9.1 + cu128)
RUN pip install torch==2.9.1 torchvision==0.24.1 --index-url https://download.pytorch.org/whl/cu128
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt && pip install pycolmap gsplat ninja
# model weights baked into the image (CorridorKey + 3 foundation models, pinned revisions; about 5 GB)
COPY scripts scripts
RUN python scripts/download_weights.py
# code last, so editing it does not redownload the weights
COPY corridorkey corridorkey
COPY infer.py .
COPY tools tools
COPY cloud cloud
COPY third_party/MoGe third_party/MoGe
ENTRYPOINT ["/opt/venv/bin/python", "/app/cloud/worker.py"]
