# Open questions

| ID | Question | Evidence needed | Needs |
| --- | --- | --- | --- |
| Q-001 | Does CorridorKey 2.0 give usable alpha on casual non-green object video, with and without a first-frame hint? | E-001 results and failure frames | Experiment |
| Q-002 | At what window size does matte temporal consistency stop improving (4/2, 24/12, 80/40)? | Flicker metric on E-001-style runs; larger windows may need cloud | Experiment |
| Q-003 | Is a separate repo that calls CorridorKey a derivative under its licence? Which licence do we release under? | Read LICENSE extra terms; ask the authors if unclear | Owner |
| Q-004 | Capture mode (camera orbit vs turntable) and object set (include fuzzy objects?) | Owner decision | Owner |
| Q-005 | Cloud budget, provider, wall-clock limit that triggers promotion | Owner decision | Owner |
| Q-006 | Gaussian count that fits 4 GB at 1080p on the RTX 3050 for an object-scale scene | E-003 | Experiment |
| Q-007 | Is soft video-matting alpha as 3DGS supervision already published? | Repeat search in extended mode before Phase 5 | Literature |
| Q-008 | Source of ground-truth alpha for real captures | Design the eval capture (e.g. green or black backdrop, or synthetic scenes) | Design |
