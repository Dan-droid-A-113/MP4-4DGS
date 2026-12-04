# Decisions

Format: ID, date, context, options, choice, consequences, status. All decisions below are PROPOSED until the owner confirms.

| ID | Date | Decision | Why | Status |
| --- | --- | --- | --- | --- |
| D-001 | 2026-11-23 | Matting source stays open until E-001 gives a verdict | CorridorKey 2.0 is a VFX keyer; behaviour on casual object video unknown | Proposed |
| D-002 | 2026-11-23 | Two environments: ck-env and gs-env, files only between them | Version pins differ | Proposed |
| D-003 | 2026-11-23 | Pose mask policy set per capture mode; one SfM shared by all arms | Static background anchors poses; arms must share poses | Proposed |
| D-004 | 2026-11-23 | Always pass explicit --hann_chunk and --hann_stride to CorridorKey | Auto choice depends on free VRAM, so output differs by machine | Proposed |
| D-005 | 2026-11-23 | Pipeline in a separate repo that calls CorridorKey externally | CorridorKey licence: derivatives must be free, same licence, keep the name (Q-003) | Proposed |
| D-006 | 2026-11-23 | gsplat as working trainer; original 3DGS only as a cloud parity baseline | Up to 4x less memory per its README; original recommends 24 GB | Proposed |
| D-007 | 2026-11-23 | Work copy lives in `ck-3dgs-work/` inside the upstream folder; upstream files stay untouched, our additions are only in `docs/`, `experiments/`, `tools/`, `data/`, plus appended lines in `.gitignore` | Clean diff against upstream; hashes in `docs/UPSTREAM_BASELINE.sha256` | Proposed |
| D-008 | 2026-11-23 | E-001 config is JSON, probe script uses the Python standard library only | PyYAML is not in CorridorKey's requirements; one fewer thing to install in ck-env | Proposed |
| D-009 | 2026-12-01 | Pose stage defaults: COLMAP 4.2.1 CUDA exe if installed (else pycolmap CPU), global mapper first with incremental fallback, SIFT features, UNIFORM keyframes (adaptive is an option) | E-008: ~2.5x faster end to end, same or better registration/error; ALIKED fails here. E-009 (hard clip A): uniform 239/250 registered vs adaptive 141/226, so adaptive is not the default | Proposed |
| D-010 | 2026-12-01 | Eval stays `standard` by default; report strict-eval numbers whenever a number is quoted in a write-up | E-008: standard is ~2.3-2.5 dB optimistic; strict costs ~35-40% of frames | Proposed |
| D-011 | 2026-12-01 | Keep Brush's default alpha-loss weight (0.1); growth-threshold reduction not adopted yet | E-007: higher weights no better; threshold gives -11% splats, one run | Proposed |

Note on D-007: when D-005 is acted on, `ck-3dgs-work/` is not the final repo. It is a probe workspace. The pipeline repo will call CorridorKey as an external tool.

## D-012 (2026-12-02): local web UI is a stdlib Python server + single HTML page
majja3d runs on 127.0.0.1, builds pipeline commands from a fixed option whitelist, and shows per-option help with our own evidence. Chosen over a hosted page because the pipeline must run on the laptop GPU and videos stay local. Despill exposed but flagged as no effect until the pipeline trains on CorridorKey foreground colours.
