# majja3d design system

Direction: a **phosphor scanner terminal**. Every scan is a subject on file; the site reads like a
blue CRT dossier (boxed panels, corner ticks, label/value rows, dithered pictures), with one live
element: blue fluid ink flowing between the two hands. Built from three references the owner chose:
a blue CRT "subject" dossier, the "Final Touch" hands, and a blue-white liquid gradient.

No outside design library was compared for this (UXKIN is not connected); the direction comes from
those references and from `reports/New scan page redesign.md`. The tokens live in `web/styles.css`
`:root`; pages use the names, never raw values.

## Colour (dark only)

| Token | Value | Role |
|---|---|---|
| `--void` | `#02050b` | L0 page canvas (60%) |
| `--panel` | `rgba(4,12,26,.82)` | L1 panels: dossiers, forms, lists (30%) |
| `--panel-2` | `rgba(10,28,56,.9)` | L2: open settings sections; tooltips, toasts and dialogs use it made opaque (`--overlay`) |
| `--well` | `rgba(1,4,10,.85)` | inside of inputs, drop zone, choice tiles, command box |
| `--line` | `rgba(150,205,255,.16)` | hairlines between rows (decorative) |
| `--frame` | `rgba(150,205,255,.48)` | panel frames, input and button outlines (3.3:1 on the canvas) |
| `--tick` | `#96cdff` | corner ticks, reticles, HUD brackets |
| `--text` | `#d6ecff` | primary text (phosphor) |
| `--text-2` | `#93b9dc` | secondary text, labels |
| `--text-3` | `#6c90b4` | meta only: indexes, placeholders, pending steps |
| `--accent` | `#96cdff` | the one interactive hue: focus, selected, pressed, active nav (10%) |
| `--cta` | `#e8f6ff` | primary button fill, dark text |
| `--hover` `--press` `--tint` | accent at 10% / 18%, electric blue at 16% | hover, pressed, selected and drag-over fills |
| `--ok` `--warn` `--bad` | `#8ef0c8` `#ffd27a` `#ff8a96` | status only, always with a word |
| art ramp | `#02050b → #0e2862 → #3a76d6 → #96cdff → #e8f6ff` | dithered pictures and fluid ink |

Measured (WCAG): every text colour is at least 5.2:1 on every surface it sits on, including a panel over
the brightest part of the background picture (`--text-3` on L2 is the lowest). Focus ring 12:1.

## Type

| Role | Family | Sizes |
|---|---|---|
| Display: wordmark, page titles, big numbers | **Doto** (dot matrix, `ROND 100`, `wght 900`), uppercase | 24 / 32 / 48px; titles `clamp(40px,6vw,76px)/1` |
| Interface: labels, values, buttons, nav, rows | **VT323** (CRT terminal), labels uppercase | 18 meta · 20 UI · 22 panel heads and buttons · 24 large labels |
| Reading: paragraphs, help, inputs, code | **Geist Mono** 400 | 15px body and inputs · 14px help and notes · 12px code |

Dots are kept to 24px and up, where they read. VT323 sizes are larger than usual because its
x-height is small. Line height 1–1.25 for display and interface, 1.5–1.6 for reading, 64ch max.

## Space and shape

- 4px grid: 4, 8, 12, 16, 24, 32, 48, 64, 96. Section spacing 96px desktop, 64px phone.
- Controls 44px tall (40px small, 44px on touch screens), rows 8px/16px padding, panel heads 48px.
- Content width 1200px; reading text 64ch. Breakpoints: 960px (one column), 720px (phone).
- Radius 0 everywhere (CRT panels); pills are not used. No glass, no blur.
- Depth: 1px `--frame` border + 5px square corner ticks. No drop shadows; the primary button has
  one soft glow. A fixed scanline overlay (3px period, 18% dark) sits over every page except the 3D
  viewer; the landing adds a vignette. Both drop away under `prefers-contrast: more`.

## Components

- **Panel**: `--panel` fill, 1px frame, corner ticks, a head bar (VT323 22px, uppercase, title left,
  status tag right, the tag wraps under the title when there is no room) and optional rows.
- **Rows**: label (`--text-2`) left, value (`--text`) right, VT323 20px, hairline between rows.
- **Buttons**: primary = `--cta` fill, dark text, glow; secondary = frame outline; danger = red
  outline. One primary per page. Focus: 2px `--accent` outline, 2px offset. Disabled: 40% opacity.
  Labels say what happens ("Start scan", "Delete scan"), and the toast repeats the verb.
- **Inputs**: `--well` fill, 1px frame, Geist Mono 15px, accent border on hover and focus.
- **Choice tiles** (quality, subject type): a radio group, one tab stop, arrow keys move the choice;
  selected = accent frame, tint and a filled marker.
- **Drop zone**: reticle corners; idle / drag-over ("Release to load") / loaded (video preview with a
  REC readout and a length check) / error (red frame, "Not a video" tag, a toast saying what to pick).
- **Camera** (`dialog.cap`, full screen): the live picture fills the screen; bars of `--bar` hold the controls so the
  picture stays readable behind them. Top: kind, a clock that turns `--bad` with a blinking dot while filming, Close.
  Under it one instruction in Doto ("Turn right", "Slower" in `--warn`, "All covered" in `--ok`) with a VT323 line
  that says why, and a chevron in `--cta` at the edge to turn towards. Bottom: the coverage ring, the record
  button (the one round control in the system, because a record button is read as round; it becomes a square while
  filming) and the filming notes. After filming: the video, three rows of facts, **Film again** and **Use this video**.
- **Coverage ring**: 24 segments per ring, heading-up (the direction the camera points is at the top). Filmed =
  thick `--accent` segment, not filmed = thin `--frame` segment, a finished ring turns `--ok`. Three rings for a
  room: tilted down inside, level in the middle, tilted up outside. The percentage in the middle says the same
  thing in a number.
- **Progress**: segmented bar of blocks (`role=progressbar`), at least one block lit once anything
  has happened. Used for uploads, the run log, storage and the 3D loader.
- **Status**: `.p-tag ok | bad | run | warn` with a square LED and a word; running LEDs blink.
- **Scope**: stands in for the picture on a scan that is still in progress. Dot grid, corner readouts
  (stage, where it runs), one big Doto value (percent, a status word, or HOLD in `--warn`) and a
  VT323 line under it.
- **Run log**: the six steps of a scan; while the GPU reports, the ten pipeline stages are listed
  under "Building the scan" with the current one lit. A failed run marks the stage it stopped in.
- **Notice**: a `--warn` band (red for a failure) at the top of the run log, with an LED, a title that
  says what is wrong ("Not picked up for 33 min") and a sentence that says what happens next.
- **Loading**: one VT323 line with the blinking cursor ("Starting_", "Reading file_"); a page is
  never left blank while its data loads.
- **Table** (`.tbl`, owner's dashboard): VT323 rows on hairlines, numbers right-aligned, a status word in
  its status colour; a scan's note sits on a second line under its row. Scrolls sideways on a phone.
- **Day bars** (`.bars`): one bar per day of the month, 2px apart, square ends. `--electric` for an
  ordinary day, `--accent` for a day with GPU runs, hollow for today. The value is read by pointing at or
  tabbing to a bar (a line under the plot) and from the table under it, never from colour alone.
- **Destructive actions**: a dialog that names the action ("Delete scan", "Delete everything").
- **Failure**: say what happened and give a way on ("Try again", "Back to scans", "Reload").

## Imagery and motion

- Pictures are Floyd–Steinberg dithered to the 5-step blue ramp and scaled 2x nearest-neighbour.
- Scan thumbnails get the same look with a CSS duotone and a dot mask.
- Motion: the hero fluid (with a thin current flowing from the real fingertip to the dotted one), the
  wordmark letters rising once on load, blinking LEDs on anything running, and one cursor in the
  run log. Transitions 120–200ms, ease-out, colour and opacity only. Everything stops under
  `prefers-reduced-motion`.
