# Architecture

Status: PLAN (Phase 0). Nothing here is VERIFIED. Full reasoning: Phase 0 assessment (see research-log in the Claude Project).

## Pipeline

```
casual RGB video
  -> frames (one shared set, one fps, one resolution per experiment)
  -> matting (CorridorKey 2.0 | fallback)      -> alpha + straight foreground
  -> COLMAP poses (ONE shared SfM per capture)  -> cameras + sparse points
  -> alpha-aware 3DGS (gsplat)                  -> splat.ply
  -> eval on held-out views vs ground-truth alpha
  -> (later) 4DGS on cloud
```

## Data contracts

| Stage | Input | Output | Format rule |
| --- | --- | --- | --- |
| Frames | video | `frames/%06d.png` | lossless PNG, constant fps |
| Matting | frames | `alpha/%06d.exr` (1 ch), `fg/%06d.exr` (3 ch) | linear alpha; foreground is straight (not premultiplied); keep EXR, never lossy video |
| SfM | frames (+ masks per policy) | COLMAP model | same model reused by every arm |
| Train | frames, alpha, fg, cameras | `.ply` + config + seed | compositing on random background per step |
| Eval | `.ply`, held-out cameras, GT alpha | metrics CSV | object-only renders; leakage reported separately |

## Mask policy for SfM (decision D-003, proposed)

| Capture mode | Mask for SfM? |
| --- | --- |
| Camera orbits a static object | No: unmasked, static background anchors the poses |
| Turntable, fixed camera | Yes: mask the background (it does not move with the object) |
| 4D, moving object | Mask the object out so poses come from the static scene |

## Alpha-aware loss (HYPOTHESIS, not tested)

- Composite prediction and target on the same random background each step.
- Alpha loss against the matte; colour loss weighted by alpha; train against straight foreground.
- Known failure modes to test for: edge fringes, undefined colour where alpha is near 0, false transparency if supervised by RGB only.

## Evaluation rule

- Same poses and same train/test split for every arm.
- Score object-only renders on held-out views against ground-truth alpha.
- Report background leakage as its own metric.
- Source of ground-truth alpha for real captures: open (Q-008).

## Two environments (D-002, proposed)

- `ck-env`: CorridorKey pins (torch 2.9.1 / cu128, numpy<2). Used for matting only.
- `gs-env`: COLMAP bindings, gsplat, evaluation. Used from Phase 2.
- Files are the only interface between them.
