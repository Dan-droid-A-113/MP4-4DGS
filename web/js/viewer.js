// Interactive splat view: orbit / pan / zoom with mouse and touch. Two views can share one camera state (compare mode):
// pass the same `state` object to both and every move redraws both.
import { M4, parsePly, Splats } from "./splat.js?v=20261229";
import { asciiOverlay } from "./ascii.js?v=20261229";

const FOV = 50 * Math.PI / 180;
export const BGS = [["Black", [0, 0, 0]], ["Gray", [0.16, 0.16, 0.17]], ["White", [1, 1, 1]]];

// dist is the camera's distance from the scan's centre, in units of its radius: 2.6 looks at an object from outside, under 1 stands inside a room
// view: { eye, at } in the file's axes, a place the video was really filmed from. A scan is only sharp from about there, so it opens there.
// yaw, pitch and roll all turn without a stop, so a scan can be seen from every side; home is upright
export function newState(dist = 2.6, view = null) {
  let home = { yaw: 0.6, pitch: 0.2, roll: 0, dist };
  const d = view && view.eye && view.at ? view.eye.map((v, i) => (v - view.at[i]) * (i ? -1 : 1)) : null, len = d ? Math.hypot(...d) : 0;
  if (len > 1e-6 && isFinite(len)) home = { yaw: Math.atan2(d[0], d[2]), pitch: Math.asin(Math.max(-0.99, Math.min(0.99, d[1] / len))), roll: 0, dist }; else view = null;
  return { ...home, home, view, panX: 0, panY: 0, spin: false, spinA: 0, points: false, ascii: false, size: 1, bg: 0, v: 1 };
}
// whole: the file holds the surroundings too, so it is circled at the distance it was filmed from; a cut-out keeps its own centre and size
const place = (D, S, whole) => { if (!whole || !S.view) return; D.center = S.view.at; D.radius = Math.hypot(...S.view.eye.map((v, i) => v - S.view.at[i])) / S.home.dist; };

export async function fetchPly(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not load the scan (HTTP ${r.status}).`);
  const total = +r.headers.get("Content-Length") || 0, rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProgress && onProgress(total ? got / total : null, got); }
  const all = new Uint8Array(got); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  await new Promise(res => setTimeout(res, 20));
  return parsePly(all.buffer);
}

export async function openViewer(canvas, url, { onProgress, state = null, wheel = true, whole = false } = {}) {
  const D = await fetchPly(url, onProgress);
  const R = new Splats(canvas); R.load(D);
  const S = state || newState(); place(D, S, whole);
  const ov = document.createElement("canvas"); ov.className = "ascii-ov"; ov.setAttribute("aria-hidden", "true"); ov.hidden = true; canvas.after(ov);
  const ascii = asciiOverlay(canvas, ov);
  let seen = 0, alive = true;
  const bump = () => { S.v++; };
  const reset = () => { Object.assign(S, S.home, { panX: 0, panY: 0, spinA: 0 }); bump(); };
  const mv = () => {
    let m = M4.mul(M4.scale(1 / D.radius), M4.trans(-D.center[0], -D.center[1], -D.center[2]));
    m = M4.mul(M4.rotX180(), m);                              // scan files have y pointing down (cloud/orient.py), the screen has it pointing up
    m = M4.mul(M4.rotY(S.spinA - S.yaw), m);
    return M4.mul(M4.trans(S.panX, S.panY, -S.dist), M4.mul(M4.rotZ(S.roll), M4.mul(M4.rotX(S.pitch), m)));
  };
  const frame = () => {
    if (!alive) return; requestAnimationFrame(frame);
    if (S.spin && !state) { S.spinA += 0.006; bump(); }
    const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    let need = seen !== S.v;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; need = true; }
    if (!need && !R.dirty) return; seen = S.v; R.dirty = false;
    R.draw(mv(), M4.persp(FOV, w / h, 0.02, 200), w, h, 0.5 * h / Math.tan(FOV / 2), S.size, S.points, BGS[S.bg][1]);
    ov.hidden = !S.ascii; canvas.style.opacity = S.ascii ? "0" : "";
    if (S.ascii) ascii(BGS[S.bg][1]);
  };
  requestAnimationFrame(frame);

  const ptrs = new Map(); let lastMid = null, lastDist = 0, lastAng = 0, over = 1;
  const on = (t, f, o) => canvas.addEventListener(t, f, o);
  on("contextmenu", e => e.preventDefault());
  on("pointerdown", e => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, b: e.button, sh: e.shiftKey, alt: e.altKey }); lastMid = null; over = Math.cos(S.pitch) < 0 ? -1 : 1; });
  const up = e => { ptrs.delete(e.pointerId); lastMid = null; };
  on("pointerup", up); on("pointercancel", up);
  on("pointermove", e => {
    const p = ptrs.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size === 1) {
      if (p.b === 2 || p.b === 1 || p.sh) { S.panX += dx * 0.0025 * S.dist; S.panY -= dy * 0.0025 * S.dist; }
      else if (p.alt) S.roll -= dx * 0.006;
      else {                                                  // the drag follows the finger on screen, also when the scan is tilted or seen from over the top
        const c = Math.cos(S.roll), s = Math.sin(S.roll); S.yaw -= (dx * c - dy * s) * 0.006 * over; S.pitch += (dx * s + dy * c) * 0.006;
      }
      bump();
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], mid = [(a.x + b.x) / 2, (a.y + b.y) / 2], dist = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
      if (lastMid) { S.panX += (mid[0] - lastMid[0]) * 0.0025 * S.dist; S.panY -= (mid[1] - lastMid[1]) * 0.0025 * S.dist; if (lastDist) S.dist = Math.max(0.08, Math.min(30, S.dist * lastDist / dist)); S.roll -= Math.atan2(Math.sin(ang - lastAng), Math.cos(ang - lastAng)); bump(); }
      lastMid = mid; lastDist = dist; lastAng = ang;
    }
  });
  if (wheel) on("wheel", e => { e.preventDefault(); S.dist = Math.max(0.08, Math.min(30, S.dist * Math.exp(e.deltaY * 0.001))); bump(); }, { passive: false });

  return {
    splats: D.n, hasSH: D.hasSH, state: S, reset, asciiCanvas: ov,
    toggle(k) { S[k] = !S[k]; bump(); return S[k]; },
    set(k, v) { S[k] = v; bump(); },
    refresh: bump,
    destroy() { alive = false; ov.remove(); if (R.worker) R.worker.terminate(); const ext = R.gl.getExtension("WEBGL_lose_context"); ext && ext.loseContext(); },
  };
}
