// Interactive splat view: turn / pan / zoom round a scan with mouse and touch, or fly through it (drone.js). Two views can share one camera
// state (compare mode): pass the same `state` object to both and every move redraws both.
import { M4, Splats } from "./splat.js?v=20261230";
import { asciiOverlay } from "./ascii.js?v=20261230";
import { turn } from "./drone.js?v=20261230";

const FOV = 50 * Math.PI / 180;
export const BGS = [["Black", [0, 0, 0]], ["Gray", [0.16, 0.16, 0.17]], ["White", [1, 1, 1]]];

// dist is the camera's distance from the scan's centre, in units of its radius: 2.6 looks at an object from outside, under 1 stands inside a room
// view: { eye, at } in the file's axes, a place the video was really filmed from. A scan is only sharp from about there, so it opens there.
// yaw, pitch and roll all turn without a stop, so a scan can be seen from every side; home is upright
// old: the scan has no recorded upright, so the cut-out itself is asked (longAxis in splat-worker.js); its other versions then turn with it
export function newState(dist = 2.6, view = null, old = false) {
  let home = { yaw: 0.6, pitch: 0.2, roll: 0, dist };
  const d = view && view.eye && view.at ? view.eye.map((v, i) => (v - view.at[i]) * (i ? -1 : 1)) : null, len = d ? Math.hypot(...d) : 0;
  if (len > 1e-6 && isFinite(len)) home = { yaw: Math.atan2(d[0], d[2]), pitch: Math.asin(Math.max(-0.99, Math.min(0.99, d[1] / len))), roll: 0, dist }; else view = null;
  return { ...home, home, view, mode: "orbit", eye: [0, 0, 0], panX: 0, panY: 0, spin: false, spinA: 0, points: false, ascii: false, size: 1, bg: 0, v: 1, old, axis: null };
}
// the smallest turn that takes direction v to the file's y axis
const levelling = ([x, y, z]) => { const k = 1 / (1 + y); return new Float32Array([1 - x * x * k, x, -x * z * k, 0, -x, y, -z, 0, -x * z * k, z, 1 - z * z * k, 0, 0, 0, 0, 1]); };

// Resolves at the first picture, while the rest of the scan is still arriving. onProgress(share or null, bytes), onDone(), onError(message) follow.
export function openViewer(canvas, url, { onProgress = () => {}, onDone = () => {}, onError = () => {}, state = null, wheel = true, whole = false } = {}) {
  const R = new Splats(canvas), S = state || newState(), ov = document.createElement("canvas");
  ov.className = "ascii-ov"; ov.setAttribute("aria-hidden", "true"); ov.hidden = true; canvas.after(ov);
  const ascii = asciiOverlay(canvas, ov);
  let seen = 0, alive = true, focal = 1, last = 0, loaded = false;
  const bump = () => { S.v++; };

  // Where the scan's middle is and how big it is. Both get better while it loads, so the picture eases to them instead of jumping.
  // whole: the file holds the surroundings too, so it is circled at the distance it was filmed from; a cut-out keeps its own centre and size
  let mid = null, rad = 1, goal = null, tilt = [0, 1, 0];
  if (whole && S.view) { mid = S.view.at; rad = Math.hypot(...S.view.eye.map((v, i) => v - S.view.at[i])) / S.home.dist; }
  const onStats = d => {
    if (!whole && S.old) { S.axis = d.axis; if (d.final) S.old = false; bump(); }
    if (whole && S.view) return; if (!mid) { mid = d.center; rad = d.radius; tilt = S.axis || tilt; } goal = d; R.dirty = true;
  };
  const ease = dt => {
    const k = 1 - Math.exp(-dt * 7); let off = 0;
    if (goal) { const m = mid.map((v, i) => v + (goal.center[i] - v) * k); off = Math.hypot(...m.map((v, i) => v - mid[i])) / rad + Math.abs(goal.radius / rad - 1) * k; mid = m; rad += (goal.radius - rad) * k; if (off < 1e-5) { mid = goal.center; rad = goal.radius; goal = null; } }
    const a = S.axis || [0, 1, 0], gap = Math.hypot(...a.map((v, i) => v - tilt[i])); if (gap > 1e-4) { tilt = tilt.map((v, i) => v + (a[i] - v) * k); const l = Math.hypot(...tilt); tilt = tilt.map(v => v / l); off += gap; }
    return off > 1e-5;
  };

  const mv = () => {
    let m = M4.mul(M4.scale(1 / rad), M4.trans(-mid[0], -mid[1], -mid[2]));
    if (tilt[1] < 0.9999999) m = M4.mul(levelling(tilt), m);
    m = M4.mul(M4.rotX180(), m);                              // scan files have y pointing down (cloud/orient.py), the screen has it pointing up
    m = M4.mul(M4.rotY(S.spinA), m);
    if (S.mode === "drone") return M4.mul(turn(S), M4.mul(M4.trans(-S.eye[0], -S.eye[1], -S.eye[2]), m));
    return M4.mul(M4.trans(S.panX, S.panY, -S.dist), M4.mul(turn(S), m));
  };

  // While the camera moves, a graphics chip that cannot keep up draws fewer pixels; the picture is redrawn in full as soon as it stands still.
  const SHARP = [1, 0.75, 0.55]; let q = 0, slow = 16, drew = false, moved = 0, soft = false;
  const frame = t => {
    if (!alive) return; requestAnimationFrame(frame); const gap = t - last, dt = Math.min(0.05, gap / 1000 || 0); last = t; if (!mid) return;
    if (S.spin && !state) { S.spinA += 0.006; bump(); }
    const go = seen !== S.v; if (go) moved = t;
    if (go && drew && loaded && gap < 250) { slow += (gap - slow) * 0.12; if (slow > 30 && q < SHARP.length - 1) { q++; slow = 18; } }
    const rest = t - moved > 160, sharp = go || !rest ? SHARP[q] : 1;
    const dpr = Math.min(devicePixelRatio || 1, 2) * sharp, w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    const easing = ease(dt); let need = go || easing || (soft && rest); drew = go;
    if (canvas.width !== w || canvas.height !== h) { if (!need && !rest) return; canvas.width = w; canvas.height = h; need = true; }
    if (!need && !R.dirty) return; seen = S.v; R.dirty = false; soft = sharp < 1;
    focal = 0.5 / Math.tan(FOV / 2);                          // in picture heights
    // half-loaded scans are thin: their splats are drawn bigger to close the gaps, and shrink to their real size as the rest arrives
    const thin = R.total && R.avail < R.total ? Math.min(2, Math.cbrt(R.total / Math.max(1, R.count || R.avail))) : 1;
    R.draw(mv(), M4.persp(FOV, w / h, 0.02, 200), w, h, focal * h, S.size * thin, S.points, BGS[S.bg][1], S.mode === "drone" ? 0.14 : 0);
    if (R.near !== undefined) S.near = R.near;
    ov.hidden = !S.ascii; canvas.style.opacity = S.ascii ? "0" : "";
    if (S.ascii) ascii(BGS[S.bg][1]);
  };
  requestAnimationFrame(frame);

  const flying = () => S.mode === "drone";
  const spot = e => { const b = canvas.getBoundingClientRect(); return [(e.clientX - b.left - b.width / 2) / (focal * b.height), -(e.clientY - b.top - b.height / 2) / (focal * b.height)]; };
  const forward = d => { S.takeOver && S.takeOver(); S.push[2] -= d; };
  const slide = (dx, dy) => { if (flying()) { S.takeOver(); S.push[0] -= dx * 0.0035; S.push[1] += dy * 0.0035; } else { S.panX += dx * 0.0025 * S.dist; S.panY -= dy * 0.0025 * S.dist; } };
  const ptrs = new Map(); let lastMid = null, lastDist = 0, lastAng = 0, over = 1, tap = null, tapped = null;
  const on = (t, f, o) => canvas.addEventListener(t, f, o);
  on("contextmenu", e => e.preventDefault());
  on("pointerdown", e => {
    canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, b: e.button, sh: e.shiftKey, alt: e.altKey }); lastMid = null; over = Math.cos(S.pitch) < 0 ? -1 : 1;
    tap = ptrs.size === 1 && !e.button ? { x: e.clientX, y: e.clientY, t: performance.now() } : null; if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  });
  const up = e => {
    ptrs.delete(e.pointerId); lastMid = null; const now = performance.now();
    if (e.type !== "pointerup" || !tap || now - tap.t > 300) { tap = null; return; }
    if (tapped && now - tapped.t < 380 && Math.hypot(tapped.x - e.clientX, tapped.y - e.clientY) < 30 && flying()) { tapped = null; const [x, y] = spot(e); R.pick(mv(), x, y).then(d => { if (alive && d) S.flyTo(x, y, d); }); }
    else tapped = { x: e.clientX, y: e.clientY, t: now }; tap = null;
  };
  on("pointerup", up); on("pointercancel", up);
  on("pointermove", e => {
    const p = ptrs.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) tap = null; if (tap && flying()) return;
    if (ptrs.size === 1) {
      if (p.b === 2 || p.b === 1 || (p.sh && !flying())) slide(dx, dy);
      else if (flying()) { S.takeOver(); if (S.want) { const k = FOV / canvas.clientHeight * 1.25; S.want.yaw += dx * k; S.want.pitch = Math.max(-1.5, Math.min(1.5, S.want.pitch - dy * k)); } }   // the scene follows the finger
      else if (p.alt) S.roll -= dx * 0.006;
      else {                                                  // the drag follows the finger on screen, also when the scan is tilted or seen from over the top
        const c = Math.cos(S.roll), s = Math.sin(S.roll); S.yaw -= (dx * c - dy * s) * 0.006 * over; S.pitch += (dx * s + dy * c) * 0.006;
      }
      bump();
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], m = [(a.x + b.x) / 2, (a.y + b.y) / 2], dist = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
      if (lastMid) {
        slide(m[0] - lastMid[0], m[1] - lastMid[1]);
        if (flying()) forward((dist - lastDist) * 0.006);
        else { if (lastDist) S.dist = Math.max(0.08, Math.min(30, S.dist * lastDist / dist)); S.roll -= Math.atan2(Math.sin(ang - lastAng), Math.cos(ang - lastAng)); }
        bump();
      }
      lastMid = m; lastDist = dist; lastAng = ang;
    }
  });
  if (wheel) on("wheel", e => { e.preventDefault(); if (flying()) forward(-e.deltaY * (e.deltaMode ? 16 : 1) * 0.0022); else S.dist = Math.max(0.08, Math.min(30, S.dist * Math.exp(e.deltaY * 0.001))); bump(); }, { passive: false });

  const view = {
    get splats() { return R.total; }, get hasSH() { return R.hasSH; }, state: S, asciiCanvas: ov, refresh: bump,
    destroy() { alive = false; ov.remove(); R.close(); },
  };
  return new Promise((res, rej) => {
    let shown = false;
    R.open(url, { progress: onProgress, stats: onStats, ready() { shown = true; res(view); }, done() { loaded = true; R.dirty = true; onDone(); },
      error(msg) { if (shown) onError(msg); else { view.destroy(); rej(new Error(msg)); } } });
  });
}
