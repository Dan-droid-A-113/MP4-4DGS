// Drone mode: the camera flies through the scan instead of the scan turning in front of it.
// One pilot per viewer page; it only moves the shared camera state, the views (viewer.js) redraw from it.
//   keys    W A S D / arrows fly, E up, Q down, Shift three times faster, + and - set the speed, Esc back to orbit
//   mouse   drag to look (the camera turns towards the cursor), L or Mouse look: look without holding a button, wheel forward and back,
//           right-drag to slide, double-click to fly to that spot
//   touch   left stick flies, drag looks (the scene follows the finger), Up / Down buttons, two fingers slide and pinch forward, double-tap flies there
//   gamepad left stick flies, right stick looks, triggers up and down
import { M4 } from "./splat.js?v=20261231";

const CODES = { KeyW: [2, 1], ArrowUp: [2, 1], KeyS: [2, -1], ArrowDown: [2, -1], KeyD: [0, 1], ArrowRight: [0, 1], KeyA: [0, -1], ArrowLeft: [0, -1], KeyE: [1, 1], KeyQ: [1, -1] };
export const RATES = [0.35, 0.6, 1, 1.7, 3];
const FAR = 12, TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => a - TAU * Math.round(a / TAU);

// the turn from world to camera, the same in both modes
export const turn = S => M4.mul(M4.rotZ(S.roll), M4.mul(M4.rotX(S.pitch), M4.rotY(-S.yaw)));
const toWorld = (R, x, y, z) => [0, 1, 2].map(i => R[i * 4] * x + R[i * 4 + 1] * y + R[i * 4 + 2] * z);
export const eyeOf = S => S.mode === "drone" ? [...S.eye] : toWorld(turn(S), -S.panX, -S.panY, S.dist);
const lookAtMiddle = e => { const l = Math.hypot(...e) || 1; return { yaw: Math.atan2(e[0], e[2]), pitch: Math.asin(clamp(e[1] / l, -0.99, 0.99)) }; };
const homeEye = h => [h.dist * Math.cos(h.pitch) * Math.sin(h.yaw), h.dist * Math.sin(h.pitch), h.dist * Math.cos(h.pitch) * Math.cos(h.yaw)];

export function createPilot(S, ui, { onMode = () => {}, onRate = () => {}, onLock = () => {}, canvas = () => null } = {}) {
  const held = new Set(), stick = [0, 0], lift = [0, 0], still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let shift = false, vel = [0, 0, 0], near = 0.8, rate = 2, glide = null, last = 0, alive = true, raf = 0;
  S.want = null; S.wide = 0; S.push = [0, 0, 0]; S.near = null;
  const bump = () => { S.v++; };
  const settle = () => { vel = [0, 0, 0]; S.push = [0, 0, 0]; S.want = { yaw: S.yaw, pitch: S.pitch }; };

  // with "reduce motion" switched on it is a short hop: a jump without any movement would lose the visitor
  // a smooth move to a place and a direction; anything the pilot does with the controls takes over from it
  function glideTo(eye, yaw, pitch, ms, then) {
    settle(); glide = { t: 0, ms: still ? ms * 0.4 : ms, from: [...S.eye], eye, y0: S.yaw, dy: wrap(yaw - S.yaw), p0: S.pitch, dp: pitch - S.pitch, r0: S.roll, then };
  }
  // Same feel as SuperSplat: a mouse turns the camera 0.106 degrees a pixel, a finger pulls the scene along at twice its own speed.
  const LOOK = { mouse: 0.00185, touch: 0.0038 };
  function look(dx, dy, touch) {
    if (S.mode !== "drone" || (glide && glide.then)) return; drop(); const k = touch ? -LOOK.touch : LOOK.mouse;
    S.want.yaw -= dx * k; S.want.pitch = clamp(S.want.pitch + dy * k, -1.5, 1.5); bump();
  }
  const locked = () => !!document.pointerLockElement && document.pointerLockElement === canvas();
  const unlock = () => { if (locked()) document.exitPointerLock(); };
  const freeLook = () => {
    if (locked()) return unlock(); const c = canvas(); if (!c || !c.requestPointerLock) return; enter();
    const p = c.requestPointerLock(); if (p && p.catch) p.catch(() => onLock(false));
  };
  const lockChange = () => onLock(locked());
  document.addEventListener("pointerlockchange", lockChange);
  const drop = () => { if (glide && !glide.then) { glide = null; settle(); } };

  function enter() {
    if (S.mode === "drone") return; S.eye = eyeOf(S); S.mode = "drone";
    S.yaw = wrap(S.yaw); S.pitch = wrap(S.pitch); S.roll = wrap(S.roll);
    if (Math.abs(S.pitch) > Math.PI / 2) { S.pitch = wrap(Math.PI - S.pitch); S.yaw = wrap(S.yaw + Math.PI); S.roll = wrap(S.roll + Math.PI); }   // the same view, written the right way up
    near = clamp(S.near ?? 0.8, 0.18, 1.5); settle(); onMode("drone"); bump();
  }
  function leave() {
    if (S.mode !== "drone" || (glide && glide.then)) return; letGo(); unlock();
    const e = S.eye, l = Math.hypot(...e), far = Math.max(l, Math.min(S.home.dist, 0.6)), out = l > 1e-3 ? e.map(v => v * far / l) : homeEye({ ...S.home, dist: far }), d = lookAtMiddle(out);
    glideTo(out, d.yaw, d.pitch, 450, () => { S.mode = "orbit"; S.dist = far; S.panX = S.panY = S.roll = 0; });
    onMode("orbit");
  }
  const reset = () => { if (glide && glide.then) return; if (S.mode === "drone") { glide = null; S.spinA = 0; glideTo(homeEye(S.home), S.home.yaw, S.home.pitch, 700); } else Object.assign(S, S.home, { panX: 0, panY: 0, spinA: 0 }); bump(); };
  // to what was double-clicked: straight at it, stopping a little short, and looking at it on arrival
  function flyTo(x, y, depth) {
    if (S.mode !== "drone" || !depth || (glide && glide.then)) return; const v = toWorld(turn(S), x * depth, y * depth, -depth), len = Math.hypot(...v), go = Math.max(0, 1 - Math.max(0.3, 0.3 / len)), u = v.map(c => -c / len);
    glide = null; glideTo(S.eye.map((c, i) => c + v[i] * go), Math.atan2(u[0], u[2]), clamp(Math.asin(clamp(u[1], -1, 1)), -1.5, 1.5), 500 + 350 * Math.min(2, len));
  }
  const setRate = i => { rate = clamp(i, 0, RATES.length - 1); onRate(RATES[rate]); };

  function step(dt) {
    if (glide) {
      const g = glide; g.t = Math.min(1, g.t + dt * 1000 / g.ms); const k = g.t * g.t * g.t * (g.t * (g.t * 6 - 15) + 10);
      S.eye = g.from.map((v, i) => v + (g.eye[i] - v) * k); S.yaw = g.y0 + g.dy * k; S.pitch = g.p0 + g.dp * k; S.roll = g.r0 * (1 - k); if (g.then) S.wide = Math.min(S.wide, 1 - k);
      if (g.t === 1) { glide = null; if (g.then) g.then(); settle(); } bump(); return;
    }
    const m = [stick[0], lift[0] - lift[1], stick[1]]; for (const c of held) m[CODES[c][0]] += CODES[c][1];
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected && p.axes.length > 3) {
      const ax = p.axes.map(a => Math.abs(a) < 0.14 ? 0 : a); m[0] += ax[0]; m[2] -= ax[1]; m[1] += (p.buttons[7]?.value || 0) - (p.buttons[6]?.value || 0);
      if (ax[2] || ax[3]) { S.want.yaw -= ax[2] * dt * 2; S.want.pitch = clamp(S.want.pitch + ax[3] * dt * 1.6, -1.5, 1.5); } break;
    }
    const l = Math.hypot(...m); if (l > 1) for (let i = 0; i < 3; i++) m[i] /= l;
    // the closer the scan, the slower the drone: a mug and a street both fly well without touching the speed
    near += (clamp(S.near ?? 1.2, 0.18, 1.5) - near) * (1 - Math.exp(-dt * 4));
    const R = turn(S), sp = 1.25 * RATES[rate] * near * (shift ? 3 : 1);
    const e = 1 - Math.exp(-dt * (l ? 9 : 10)), q = 1 - Math.exp(-dt * 14), w = 1 - Math.exp(-dt * 51); let moved = 0;
    for (let i = 0; i < 3; i++) vel[i] += (m[i] * sp - vel[i]) * e;       // speed right, up and ahead: it turns with the camera, so a curve is flown, not drifted
    const go = toWorld(R, vel[0], 0, -vel[2]); go[1] += vel[1];
    const push = toWorld(R, S.push[0] * q * near, S.push[1] * q * near, S.push[2] * q * near); for (let i = 0; i < 3; i++) S.push[i] *= 1 - q;
    for (let i = 0; i < 3; i++) { const d = go[i] * dt + push[i]; S.eye[i] += d; moved += Math.abs(d); }
    const far = Math.hypot(...S.eye); if (far > FAR) S.eye = S.eye.map(v => v * FAR / far);
    const dy = S.want.yaw - S.yaw, dp = S.want.pitch - S.pitch; S.yaw += dy * w; S.pitch += dp * w; S.roll *= 1 - q; if (Math.abs(S.roll) < 1e-4) S.roll = 0;
    if (S.wide < 1) { S.wide = S.wide > 0.995 ? 1 : S.wide + (1 - S.wide) * (1 - Math.exp(-dt * 7)); if (innerHeight > innerWidth) bump(); }
    if (moved > 2e-5 || Math.abs(dy) + Math.abs(dp) > 1e-4 || S.roll) bump(); else if (!l) vel = [0, 0, 0];
  }
  const loop = t => { if (!alive) return; raf = requestAnimationFrame(loop); const dt = Math.min(0.05, (t - last) / 1000 || 0); last = t; if (S.mode === "drone" && dt > 0) step(dt); };
  raf = requestAnimationFrame(loop);

  /* ---------- keys ---------- */
  const letGo = () => { held.clear(); shift = false; stick[0] = stick[1] = lift[0] = lift[1] = 0; if (ui.knob) ui.knob.style.transform = ""; };
  const down = e => {
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]") || (e.target.matches && e.target.matches("input, select, textarea"))) return;
    if (e.code in CODES) { e.preventDefault(); shift = e.shiftKey; if (glide && glide.then) return; if (S.mode !== "drone") enter(); drop(); held.add(e.code); }
    else if (e.key === "Shift") shift = true;
    else if (S.mode === "drone" && e.code === "KeyL" && !e.repeat) freeLook();
    else if (S.mode === "drone" && e.key === "Escape") leave();
    else if (S.mode === "drone" && (e.key === "+" || e.key === "=")) setRate(rate + 1);
    else if (S.mode === "drone" && (e.key === "-" || e.key === "_")) setRate(rate - 1);
  };
  const up = e => { held.delete(e.code); if (e.key === "Shift") shift = false; };
  addEventListener("keydown", down); addEventListener("keyup", up); addEventListener("blur", letGo); document.addEventListener("visibilitychange", letGo);

  /* ---------- thumb stick and the two height buttons ---------- */
  const hold = (el, on, off) => {
    el.addEventListener("pointerdown", e => { e.preventDefault(); el.setPointerCapture(e.pointerId); drop(); on(e); });
    for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) el.addEventListener(t, off); el.addEventListener("contextmenu", e => e.preventDefault());
  };
  if (ui.stick) {
    let id = null; const move = e => {
      if (e.pointerId !== id) return; const b = ui.stick.getBoundingClientRect(), r = b.width * 0.36; let x = e.clientX - b.left - b.width / 2, y = e.clientY - b.top - b.height / 2; const l = Math.hypot(x, y);
      if (l > r) { x *= r / l; y *= r / l; } ui.knob.style.transform = `translate(${x}px, ${y}px)`; const g = Math.min(1, l / r); stick[0] = x / r * g; stick[1] = -y / r * g;   // gentle near the middle
    };
    hold(ui.stick, e => { id = e.pointerId; move(e); }, () => { id = null; stick[0] = stick[1] = 0; ui.knob.style.transform = ""; }); ui.stick.addEventListener("pointermove", move);
  }
  if (ui.up) hold(ui.up, () => { lift[0] = 1; }, () => { lift[0] = 0; });
  if (ui.down) hold(ui.down, () => { lift[1] = 1; }, () => { lift[1] = 0; });

  Object.assign(S, { flyTo, look, takeOver: drop });
  return { enter, leave, reset, freeLook, toggle: () => S.mode === "drone" ? leave() : enter(), nextRate: () => setRate((rate + 1) % RATES.length), rate: () => RATES[rate],
    destroy() { alive = false; unlock(); document.removeEventListener("pointerlockchange", lockChange); cancelAnimationFrame(raf); removeEventListener("keydown", down); removeEventListener("keyup", up); removeEventListener("blur", letGo); document.removeEventListener("visibilitychange", letGo); } };
}
