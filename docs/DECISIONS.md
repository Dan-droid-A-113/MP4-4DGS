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

## D-013 (2026-12-25): hosted scans are turned upright from the camera path
Scans looked upside down or tilted. Cause: the `.ply` keeps COLMAP's arbitrary world axes and the web viewer applied a
fixed half-turn (it assumed up = −Y). Measured on 23 local jobs, against the normal of the largest flat surface in
COLMAP's sparse points (21 jobs had one holding at least 25% of the points): the fixed half-turn is off by a median of
31.6°, worst 84.0°, 17 of 21 over 15°. Averaging the cameras' up axes is no better when the phone is tilted down at
the subject, which is the usual way to film.

Chosen: `cloud/orient.py`, run by the Modal worker after a successful run. Up = the normal of the plane spanned by the
cameras' right axes when that plane is clear ("level"); otherwise the normal of the plane of camera positions when
they form a loop ("ring"); otherwise leave the files alone. The sign comes from the mean camera up. The file is
rotated so up is exactly −Y: positions, normals, splat rotations and the view-dependent colour (spherical harmonics,
rotated band by band) all turn together. Result on the same 21 jobs: median 5.2°, worst 31.6°, 3 over 15° (two
250-frame runs of one hard clip, placed by the ring rule, and one left as it was).

Not done: old scans cannot be re-levelled (their camera poses were not kept); the Kaggle path does not run the step;
the step first ran inside Modal later the same day (a Room test: 28.7° removed, ring rule).

## D-014 (2026-12-25): a Room scan is the alpha pipeline with a full matte
A room has no subject to cut out. Rather than add a second training path, `--scene room` skips detection and matting,
writes a matte that is 1 everywhere, and trains only the alpha arm, which with that matte is plain RGB training. The
dataset, evaluation, cleanup and upload code are unchanged. The trainer raises its scene scale from the 3D points
when the cameras are clustered (a person turning in the middle of a room). Run end to end on Modal on a desk clip; not yet
on a real room.

## D-015 (2026-12-25): whole-picture scans get their own training
RGB versions and Room scans were full of splats hanging in mid-air. Causes: with no matte nothing tells the trainer that free space is
empty; the RGB version was limited to the cut-out's splat count (about 20,000 on a typical subject); it was trained at 720 px on the *long*
side; the cleanup stage only looks at the cut-out; and the web viewer ignored view-dependent colour.

Chosen (`gsplat_train.py --whole`, `cloud/floaters.py`): MCMC densification with opacity and size penalties; depth supervision from
COLMAP's points and from MoGe-2 (already in the image, lined up with COLMAP per frame); a prune, three times during training and once at
the end, that measures what each splat adds to each view and removes those hanging in front of the surface behind them. A cut that costs
too much training PSNR is taken back. Trained at `train_res` on the short side with the full splat budget and one colour band.

Measured on one clip (a mouse on a desk, 363 frames, every 8th held out, 15,000 steps). PSNR over the whole picture; "in mid-air" is the
share of the picture made by splats clearly in front of the rendered surface. The fifth column is what the site shows, with the old
viewer (flat colour) for the first two rows' files and with the new viewer for the rest.

| Version | Splats | Size | PSNR | PSNR as shown on the site | In mid-air |
|---|---|---|---|---|---|
| Before, given 130,000 splats | 134,850 | 33.4 MB | 26.22 | 23.03 (flat colour) | 11.2% |
| Before, 720x1280 and 400,000 splats | 404,748 | 42.1 MB | 25.87 | 24.98 (flat colour) | 10.2% |
| New, COLMAP depth only | 211,384 | 22.0 MB | 27.94 | 27.94 | 6.7% |
| **New, both depths (chosen)** | 216,873 | 22.6 MB | 28.01 | 28.01 | 2.8% |
| New, two colour bands | 222,752 | 36.5 MB | 28.25 | 28.25 | 3.6% |
| New, three colour bands | 227,173 | 56.3 MB | 28.45 | 28.45 | 3.3% |

The "before" rows had more splats than the site really allowed, so the real starting point was worse. One clip and one seed: the direction
is clear, the decimals are not. Areas no camera filmed are still a guess and still look rough from far off the filmed path.

The cut-out is unchanged: training it at 720 px on the short side gained nothing (27.47 against 27.54 dB). The viewer now shows all three
bands of view-dependent colour, which the existing cut-out files already hold (flat colour cost about 4.6 dB on held-out views).

## D-016 (2026-12-25): the viewer opens a scan where the camera stood
Every scan opened from the same fixed angle, often one nobody filmed, where any scan is blurry. The upright step now also saves a start
view (`metrics.view`): the position of the camera that sees the most 3D points, and the point the cameras look at (or, when they look
outwards as in a room, half way to what that camera sees). RGB and Room files are circled around that point at the distance they were
filmed from; cut-outs keep their own centre and size and only take the direction. Scans without the field open as before.

## D-017 (2026-12-25): the dashboard names people and logs every run
The dashboard showed six-character ids and a list of scans. The owner asked for Gmails, credits and storage instead, and for a report
of video length, settings and credits. Gmails come from the verified sign-in token through a database function, not from the browser,
which could send any address. Runs are logged by a database trigger, because a scan's row only remembers its last attempt and
disappears when its owner deletes it, so credits would have shrunk over time. The Profile page tells people what the owner can see.

## D-018 (2026-12-25): open tabs update themselves, and the subject is chosen before filming
Room mode was live but a tab opened before the release kept running the old code, so it looked missing. Every page now asks which version
is current and reloads when it is newer, never while a video is chosen, uploading, being filmed or a scan is open. The upload page also
asks what is being scanned first: the camera button used to come before that question, so it always opened in Object mode.

## D-019 (2026-12-26): up comes from the ground, and the viewer turns without limits
The owner reported scans opening upside down. The three scans on the site predate the upright step (D-013), so they keep COLMAP's tilt; the
viewer's fixed half-turn showed the one checked upright but leaning, and its "Flip up" button, lit by default, turned it over when pressed.
D-013 also had a real gap: the sign of "up" came only from how the phone was held, so a video saved with a wrong rotation tag (common when
filming starts with the phone pointing down) gave an upside-down scan.

`cloud/orient.py` now looks for the ground first: the largest flat surface in the sparse points, with every camera on one side and looking
onto it, confirmed by the camera path so that a wall is not taken for a floor. Without one, the D-013 rules give the line, and when the cameras
look down by more than about 27 degrees, up is the end they came from. Measured on 12 Objectron clips against the phone's own gravity:
median error 4.5 -> 1.3 degrees, worst 10.8 -> 6.9. With the poses of all 23 local jobs turned by 180 degrees (a wrong tag): upside down in
22 before, 6 after. Those 6 are one clip filmed level (a person, a room looks the same), where nothing but the picture tells up from down.

The viewer turns past the poles and can be tilted (Alt-drag, or a two-finger twist), Reset returns to upright, and "Flip up" is gone.
Scans made before D-013 stay tilted: their camera poses were not kept.

Added the same day: the viewer stands such an old scan straight when its cut-out is long and thin (more than 8 to 1 in variance) and within
35 degrees of vertical, which means a standing person (`longAxis` in splat-worker.js). On the owner's scan the body axis and the floor in the RGB
version agree within about 3 degrees; the lean removed is 17. Of 15 local models only the one of a standing person qualifies. The file itself is not changed.

## D-020: Drone mode, and scans that appear while they load (2026-12-26)
The viewer has two cameras: Orbit turns the scan, Drone flies through it (`web/js/drone.js`). Both describe the same view, so switching moves
nothing on screen. W A S D or the arrows fly along the view, E and Q go up and down, Shift is three times faster, dragging looks, double-click
flies to that spot; on a touch screen a stick, two buttons and double-tap do the same, and a gamepad works. The speed follows the distance to what
is ahead, so a mug and a room need no setting. Room scans open in Drone. Flight stops 12 scan sizes from the middle. With "reduce motion" on, the
automatic flights are shortened to 40 %, not removed: a jump without movement loses the visitor.

Download, decoding, sorting and distance checks moved to `web/js/splat-worker.js`. The first 6,000 splats are drawn as soon as they arrive, bigger
than real until the rest is there; splat order in our files is spatially mixed, so this is the whole scene, only thinner. Colour range is
estimated from that first part and corrected at the end if it was off. On the owner's laptop (Intel UHD, local server): longest freeze when
opening a room 418 -> 87 ms, first picture 498 -> 174 ms; at 4 MB/s a 40 MB scan shows after about 1 s instead of 11. The finished picture is the same
as before (mean difference under 0.2 of 255). While the camera moves, a slow graphics chip draws at 75 or 55 % resolution, and in full when it stops.
Not tested: a real phone, a real gamepad.

Looking around, redone the same day after the owner found it bad. Compared with SuperSplat's source (playcanvas/supersplat-viewer) and measured at
1522 x 690, 125 % scaling, on the laptop's Intel chip:
- Direction: a mouse drag turns the camera towards the cursor (0.106 degrees a pixel, as there); a finger still pulls the scene along, 2.5 times
  faster than before. "Mouse look" (L) locks the cursor, so looking needs no button and never ends at the edge of the screen.
- Draw order: by distance from the eye, not depth, in Drone. It does not change while the camera turns, so nothing is re-sorted. Blurry
  background areas look slightly different from Orbit (mean 7 of 255 in the room scan).
- Speed: filling pixels is the cost (about 80 ms for a full picture of the room, 5 ms for everything else). The resolution while moving is
  chosen from the time the last full picture took, not by trial during the drag, and a picture is only started when the previous one is done.
  Longest gap between frames 201 -> 21 ms, pictures a second over the whole test 32 -> 57.
- Speed is kept relative to the camera, so a turn in flight changes course at once.
