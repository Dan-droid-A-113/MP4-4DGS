# MP4-4DGS (majja3d)

Video in, 3D out. A phone video that circles an object or a person becomes an alpha-aware Gaussian-splat scan:
camera poses (COLMAP), subject hints (Mask R-CNN), video matting ([CorridorKey 2.0](docs/CORRIDORKEY_README.md)),
then 3D Gaussian Splatting trained on the matted frames so the background never enters the model.

Research project: *Environment-independent 3D/4D Gaussian Splatting reconstruction using video matting* (H R Dhanush).

## Three ways to run it

| | Where it runs | Start here |
|---|---|---|
| **Hosted web app** | GitHub Pages + Supabase (Google sign-in, private scans) + Kaggle GPUs, driven by a GitHub Actions worker | [docs/HOSTED.md](docs/HOSTED.md) |
| **Laptop app** | `MAJJA3D.bat` (or `MAJJA3D_PHONE.bat` for phones on the same Wi-Fi), trains with Brush on your GPU | [docs/UI.md](docs/UI.md) |
| **Command line** | `python tools/pipeline.py video.mp4` | [docs/PIPELINE.md](docs/PIPELINE.md) |

Kaggle and Modal runs from the laptop app are described in [docs/CLOUD.md](docs/CLOUD.md).

## Layout

- `web/` the hosted web app (static; deployed by `.github/workflows/pages.yml`)
- `supabase/schema.sql` database table, row-level security and storage rules for the hosted app
- `cloud/` Kaggle notebook generator, Kaggle/Modal runners, the gsplat trainer and `supabase_worker.py`
- `tools/` the pipeline (`pipeline.py` and one script per stage)
- `ui/majja3d/` the laptop app
- `corridorkey/`, `infer.py`, `scripts/`, `third_party/MoGe/` CorridorKey 2.0 (unchanged apart from the notes in `docs/`)

Model weights are never stored here; `scripts/download_weights.py` fetches them from their publishers.

## Licences

CorridorKey 2.0 is © Corridor Digital LLC under the Corridor Key Licence (CC BY-NC-SA 4.0 plus additional terms,
see [LICENSE](LICENSE)): free, non-commercial use, derivatives must stay free to the public. The foundation models
keep their own licences ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). This repository is a free research project
and must stay that way while it includes CorridorKey.
