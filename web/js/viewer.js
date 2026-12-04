// Interactive splat view: orbit / pan / zoom with mouse and touch, spin, flip, point mode.
import { M4, parsePly, Splats } from "./splat.js";

const FOV = 50 * Math.PI / 180;

export async function openViewer(canvas, url, { onProgress, flip = false } = {}) {
  const R = new Splats(canvas);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not load the scan (HTTP ${r.status}).`);
  const total = +r.headers.get("Content-Length") || 0, rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProgress && onProgress(total ? got / total : null, got); }
  const all = new Uint8Array(got); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  await new Promise(res => setTimeout(res, 20));
  const D = parsePly(all.buffer); R.load(D);

  const S = { yaw: 0.6, pitch: 0.2, dist: 2.6, panX: 0, panY: 0, spin: false, spinA: 0, flip, points: false };
  let need = true, alive = true;
  const reset = () => { Object.assign(S, { yaw: 0.6, pitch: 0.2, dist: 2.6, panX: 0, panY: 0, spinA: 0 }); need = true; };
  const mv = () => {
    const eye = [S.dist * Math.cos(S.pitch) * Math.sin(S.yaw), S.dist * Math.sin(S.pitch), S.dist * Math.cos(S.pitch) * Math.cos(S.yaw)];
    let m = M4.mul(M4.scale(1 / D.radius), M4.trans(-D.center[0], -D.center[1], -D.center[2]));
    if (S.flip) m = M4.mul(M4.rotX180(), m);
    m = M4.mul(M4.rotY(S.spinA), m);
    return M4.mul(M4.mul(M4.trans(S.panX, S.panY, 0), M4.lookAt(eye, [0, 0, 0], [0, 1, 0])), m);
  };
  const frame = () => {
    if (!alive) return; requestAnimationFrame(frame);
    if (S.spin) { S.spinA += 0.006; need = true; }
    const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; need = true; }
    if (!need && !R.dirty) return; need = false; R.dirty = false;
    R.draw(mv(), M4.persp(FOV, w / h, 0.02, 200), w, h, 0.5 * h / Math.tan(FOV / 2), 1, S.points, [0, 0, 0]);
  };
  requestAnimationFrame(frame);

  const ptrs = new Map(); let lastMid = null, lastDist = 0;
  const on = (t, f, o) => canvas.addEventListener(t, f, o);
  on("contextmenu", e => e.preventDefault());
  on("pointerdown", e => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, b: e.button, sh: e.shiftKey }); lastMid = null; });
  const up = e => { ptrs.delete(e.pointerId); lastMid = null; };
  on("pointerup", up); on("pointercancel", up);
  on("pointermove", e => {
    const p = ptrs.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size === 1) {
      if (p.b === 2 || p.b === 1 || p.sh) { S.panX += dx * 0.0025 * S.dist; S.panY -= dy * 0.0025 * S.dist; }
      else { S.yaw -= dx * 0.006; S.pitch = Math.max(-1.5, Math.min(1.5, S.pitch + dy * 0.006)); }
      need = true;
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], mid = [(a.x + b.x) / 2, (a.y + b.y) / 2], dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastMid) { S.panX += (mid[0] - lastMid[0]) * 0.0025 * S.dist; S.panY -= (mid[1] - lastMid[1]) * 0.0025 * S.dist; if (lastDist) S.dist = Math.max(0.3, Math.min(30, S.dist * lastDist / dist)); need = true; }
      lastMid = mid; lastDist = dist;
    }
  });
  on("wheel", e => { e.preventDefault(); S.dist = Math.max(0.3, Math.min(30, S.dist * Math.exp(e.deltaY * 0.001))); need = true; }, { passive: false });

  return {
    splats: D.n,
    toggle(k) { S[k] = !S[k]; need = true; return S[k]; },
    state: S,
    reset,
    refresh() { need = true; },
    destroy() { alive = false; if (R.worker) R.worker.terminate(); const ext = R.gl.getExtension("WEBGL_lose_context"); ext && ext.loseContext(); },
  };
}
