# Dependencies

Rule: nothing goes into a result without its version in this table. Rows marked "to verify" are not checked yet.

| Package | Version | Licence | Env | Why / note |
| --- | --- | --- | --- | --- |
| CorridorKey 2.0 | local copy, hashes in `UPSTREAM_BASELINE.sha256` | CC BY-NC-SA 4.0 + extra terms (derivatives free, same licence, keep the name; no paid API or resale) | ck-env | Matting probe. Tested by authors with torch 2.9.1 / torchvision 0.24.1 on cu128 |
| torch / torchvision | 2.9.1 / 0.24.1 (cu128) | BSD-style (to verify) | ck-env | Pinned to the CorridorKey tested combination |
| numpy | >=1.26,<2 | to verify | ck-env | CorridorKey requirement |
| opencv-python | >=4.11 | to verify | ck-env | EXR writing (`OPENCV_IO_ENABLE_OPENEXR` is set by `corridorkey/video_io.py`) |
| transformers, timm, safetensors, huggingface-hub, einops, scipy, pillow, tqdm | see `requirements.txt` | to verify | ck-env | CorridorKey requirements |
| utils3d | pinned git commit in `requirements.txt` | to verify | ck-env | Needs git on PATH |
| ffmpeg / ffprobe | record version per run | to verify | system | Frame decode, clip preparation |
| C-RADIOv4-SO400M (NVIDIA), MoGe-2 ViT-B (Microsoft), RVM small (Google DeepMind) | frozen foundation models downloaded by `scripts/download_weights.py` (about 5 GB total) | MoGe-2 MIT; others to verify | ck-env | CorridorKey depends on them |
| COLMAP | 4.2.0 (planned) | to verify | system / gs-env | Phase 2 |
| gsplat | not pinned | Apache-2.0 | gs-env | Phase 3; Windows wheels only for some torch/CUDA combos, needs PyTorch 2.7+ |

Machine: MSI laptop, i7-12650H, 16 GB RAM, RTX 3050 Laptop 4 GB VRAM, Windows 11. Driver and CUDA version are logged per run by `tools/probe_e001.py check`.
