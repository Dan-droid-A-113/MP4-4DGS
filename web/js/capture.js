// Guided filming: records a video with the device's camera while a coverage map, fed by the motion sensors, shows which
// directions have been filmed and a prompt (written and spoken) says which way to turn, tilt or step next. Nothing leaves
// the device here: the finished recording is handed back as a File for the normal upload.
//
// What the sensors can and cannot tell: which way the camera POINTS (heading, tilt, roll), how fast it turns, and the bounce
// of footsteps. They cannot tell where in the room the phone is: the striped tiles on the picture are directions, not places.

const SECTORS = 24, STEP = 360 / SECTORS;             // 15 degrees each
const FAST = 45;                                      // degrees per second: above this the frames blur
const STEEP = 75;                                     // nearer to straight up or down than this the heading means nothing
const LONG_FOV = 65;                                  // degrees along the picture's long side: a typical phone main camera filming video
// One plan per kind of scan. bands: [name, lowest tilt, highest tilt, sectors needed]; tilt is the camera's angle above the horizon.
// A circle plan's second band is a second loop at another height: its tilt limits are set from the first loop (see secondLoop).
export const PLANS = {
  object: { title: "Object", maxSec: 90, minSec: 10, circle: true, it: "it", bands: [["Loop", -90, 90, 22], ["Second loop", -90, 90, 18]],
    intro: ["Put it where you can walk all the way round.", "Keep it in the middle of the picture, filling most of it.", "Two slow loops, about 30 seconds each: one straight on, one from higher up."] },
  person: { title: "Person", maxSec: 60, minSec: 10, circle: true, it: "them", bands: [["Loop", -90, 90, 22]],
    intro: ["Ask them to stand still, arms slightly away from the body.", "Hold the phone upright so head and feet both fit.", "One slow loop: about 30 seconds."] },
  room: { title: "Room", maxSec: 100, minSec: 30, circle: false, bands: [["Level", -15, 15, 22], ["Up", 15, 90, 18], ["Down", -90, -15, 18]],
    intro: ["Lights on, curtains still, nobody walking through.", "Walk slowly along the walls, filming the far side. Standing on one spot gives no depth.", "Striped parts of the picture are not filmed yet: move across them until they clear.", "Three passes: phone level, then tilted up to the ceiling line, then down to the floor."] },
};
const LAP_SAY = { Level: "Phone level", Up: "Tilt up to the ceiling line", Down: "Tilt down to the floor" };
const RAD = Math.PI / 180, clamp1 = x => Math.max(-1, Math.min(1, x)), wrap180 = d => ((d + 180) % 360 + 360) % 360 - 180;

/* ---- coverage: which (tilt band, heading sector) cells have been filmed ---- */
export function newCoverage(plan) {
  return { plan, cells: plan.bands.map(() => new Uint8Array(SECTORS)), head: null, tilt: 0, speed: 0, last: 0, seen: false, now: 0,
    p: null, sv: null, ref: null, refT: 0,             // latest pose; smoothed direction and the one it was last compared with
    rate: 0, swept: 0, start: null,                    // signed turning rate (right is +), degrees turned since the last steps, heading at the start
    tiltSum: 0, tiltN: 0, second: null,                // loop one's tilt, and the tilt limits of loop two that follow from it
    mot: newSteps(), pic: { darkAt: 0, plainAt: 0, dark: false, plain: false }, nags: {},
    turn: 1, far: 0, moving: false, tilting: false, fast: false };
}
// Where the back camera points, from the three angles a deviceorientation event carries (W3C: alpha about z, beta about x, gamma about y).
// Returns heading in degrees, clockwise seen from above (the zero is arbitrary), and tilt above the horizon; v, right and top are
// the camera's direction and the phone's own right and top edges in world axes (east, north, up).
export function pointing(alpha, beta, gamma) {
  const cA = Math.cos(alpha * RAD), sA = Math.sin(alpha * RAD), cB = Math.cos(beta * RAD), sB = Math.sin(beta * RAD), cG = Math.cos(gamma * RAD), sG = Math.sin(gamma * RAD);
  const x = -(cG * sA * sB + cA * sG), y = -(sA * sG - cA * cG * sB), z = -cB * cG;      // the device's -Z axis (out of the back) in world axes: east, north, up
  // heading is compass-style: it grows as the camera turns to the right
  return { v: [x, y, z], right: [cA * cG - sA * sB * sG, cG * sA + cA * sB * sG, -cB * sG], top: [-cB * sA, cA * cB, sB], heading: headingOf(x, y), tilt: Math.asin(clamp1(z)) / RAD };
}
const headingOf = (x, y) => ((Math.atan2(x, y) / RAD) % 360 + 360) % 360;
const bandOf = (plan, tilt) => { const i = plan.bands.findIndex(b => tilt >= b[1] && tilt < b[2]); return i < 0 ? (tilt >= 0 ? plan.bands.length - 1 : 0) : i; };
const sectorOf = heading => Math.floor(((heading % 360 + 360) % 360) / STEP) % SECTORS;
// the band that counts right now: by tilt for a room; for a circle loop one until it is done, then loop two when held at its height
const bandNow = cov => !cov.plan.circle ? bandOf(cov.plan, cov.tilt) : cov.second && cov.tilt >= cov.second.lo && cov.tilt < cov.second.hi ? 1 : 0;
// Loop two is judged against the tilt really used on loop one: look down more steeply, or, if loop one was already from well above, less.
function secondLoop(tilt) { return tilt < -40 ? { higher: false, lo: tilt + 18, hi: 90 } : { higher: true, lo: -90, hi: tilt - 18 }; }

export function feed(cov, alpha, beta, gamma, t, recording) {
  if (alpha == null || beta == null || gamma == null) return cov;
  const p = pointing(alpha, beta, gamma), dt = t - cov.last;
  if (!cov.sv || dt > 1000 || dt < 0) { cov.sv = p.v.slice(); cov.ref = p.v.slice(); cov.refT = t; cov.speed = cov.rate = 0; }
  else if (dt > 0) {
    // speed comes from a smoothed direction compared every tenth of a second: from raw samples the sensor's own jitter reads as turning
    const s = cov.sv, r = cov.ref, k = 1 - Math.exp(-dt / 80), gone = t - cov.refT;
    for (let i = 0; i < 3; i++) s[i] += (p.v[i] - s[i]) * k;
    if (gone >= 100) {
      const inst = Math.acos(clamp1((s[0] * r[0] + s[1] * r[1] + s[2] * r[2]) / (Math.hypot(s[0], s[1], s[2]) * Math.hypot(r[0], r[1], r[2]) || 1))) / RAD / (gone / 1000);
      const dh = Math.abs(p.tilt) < STEEP ? wrap180(headingOf(s[0], s[1]) - headingOf(r[0], r[1])) : 0;
      cov.speed += (Math.min(inst, 400) - cov.speed) * (1 - Math.exp(-gone / 200));
      cov.rate += (dh / (gone / 1000) - cov.rate) * (1 - Math.exp(-gone / 500));
      if (recording && Math.abs(cov.rate) > 4) cov.swept += Math.abs(dh);
      r[0] = s[0]; r[1] = s[1]; r[2] = s[2]; cov.refT = t;
    }
  }
  cov.p = p; cov.last = cov.now = t; cov.head = p.heading; cov.tilt = p.tilt; cov.seen = true;
  if (!recording) return cov;
  if (cov.start == null) cov.start = p.heading;
  // straight up or down the heading means nothing; too fast and the frame is a blur: neither counts as filmed
  if (Math.abs(p.tilt) < STEEP && cov.speed < FAST * 1.5) {
    cov.cells[bandNow(cov)][sectorOf(p.heading)] = 1;
    if (cov.plan.circle && cov.plan.bands.length > 1 && !cov.second) {
      cov.tiltSum += p.tilt; cov.tiltN++;
      if (filled(cov, 0) >= cov.plan.bands[0][3]) cov.second = secondLoop(cov.tiltSum / cov.tiltN);
    }
  }
  return cov;
}
export const filled = (cov, b) => { const c = cov.cells[b]; let n = 0; for (let i = 0; i < SECTORS; i++) n += c[i]; return n; };
// the pass being worked on: the first one not finished, or -1
export const lapOf = cov => { for (let i = 0; i < cov.plan.bands.length; i++) if (filled(cov, i) < cov.plan.bands[i][3]) return i; return -1; };
// 100 only when every pass is done, and in a room also some walking if the sensors can feel it
export function percent(cov) {
  let need = 0, got = 0; cov.plan.bands.forEach((b, i) => { need += b[3]; got += Math.min(b[3], filled(cov, i)); });
  return got >= need && !stoodStill(cov) ? 100 : Math.min(99, Math.floor(100 * got / need));
}

/* ---- footsteps: the up-and-down bounce of walking, felt through the phone ---- */
function newSteps() { return { n: 0, last: 0, min: Infinity, max: -Infinity, slow: 0, quick: 0, armed: false, bump: -1e9, steps: 0, walkAt: 0, nagAt: -1e9 }; }
// ax, ay, az: a devicemotion acceleration, with or without gravity (only changes along the vertical are used, so either will do, with either sign).
export function feedMotion(cov, ax, ay, az, t, recording) {
  if (ax == null || ay == null || az == null) return cov;
  const m = cov.mot, u = cov.p; let v = 0;
  if (u) v = ax * u.right[2] + ay * u.top[2] - az * u.v[2]; else v = Math.hypot(ax, ay, az);
  const dt = t - m.last; m.last = t; m.n++; m.min = Math.min(m.min, v); m.max = Math.max(m.max, v);
  if (m.n === 1 || dt > 1000 || dt < 0) { m.slow = m.quick = v; m.armed = false; return cov; }
  m.slow += (v - m.slow) * (1 - Math.exp(-dt / 800)); m.quick += (v - m.quick) * (1 - Math.exp(-dt / 50));
  const b = m.quick - m.slow;
  if (b < -0.15) m.armed = true;
  if (m.armed && b > 0.3) {
    const gap = t - m.bump; m.armed = false; m.bump = t;
    // a step counts when another came shortly before it: one bump alone is a hand moving
    if (recording && gap > 280 && gap < 1600) { m.steps++; m.walkAt = t; cov.swept = 0; }
  }
  return cov;
}
// true only while real, changing motion samples keep arriving: without them nothing is ever said about walking
const feelsMotion = cov => cov.mot.n >= 30 && cov.mot.max - cov.mot.min > 0.01 && cov.now - cov.mot.last < 1000;
const stoodStill = cov => !cov.plan.circle && cov.mot.n >= 30 && cov.mot.max - cov.mot.min > 0.01 && cov.mot.steps < 8;

/* ---- the picture itself: too dark, or nothing in it to line frames up with ---- */
// px: RGBA of a tiny copy of the frame. plain: hardly any small square of the picture has an edge in it.
export function lookAt(px, w, h, lum = new Uint8Array(w * h)) {
  let sum = 0, bright = 0, held = 0, blocks = 0;
  for (let i = 0, n = w * h; i < n; i++) { const y = lum[i] = (px[4 * i] * 77 + px[4 * i + 1] * 150 + px[4 * i + 2] * 29) >> 8; sum += y; if (y > 90) bright++; }
  for (let by = 0; by + 8 <= h; by += 8) for (let bx = 0; bx + 8 <= w; bx += 8) {
    let n = 0; blocks++;
    for (let y = Math.max(1, by); y < Math.min(h - 1, by + 8); y++) for (let x = Math.max(1, bx); x < Math.min(w - 1, bx + 8); x++) {
      const i = y * w + x; if (Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + w] - lum[i - w]) > 14) n++;
    }
    if (n >= 3) held++;
  }
  const mean = sum / (w * h), dark = mean < 32 && bright < 0.02 * w * h;
  return { mean, dark, plain: !dark && held <= 0.04 * blocks };
}
// a check has to hold for a second and a half before it is believed, and one good look clears it
export function notePicture(cov, look, t) {
  const p = cov.pic; cov.now = Math.max(cov.now, t);
  if (!look.dark) p.darkAt = 0; else if (!p.darkAt) p.darkAt = t;
  if (!look.plain || cov.speed > 25) p.plainAt = 0; else if (!p.plainAt) p.plainAt = t;      // a moving picture is smeared, not plain
  p.dark = !!p.darkAt && t - p.darkAt >= 1500; p.plain = !!p.plainAt && t - p.plainAt >= 1500;
  return cov;
}
// A standing problem is mentioned for four seconds, then the directions get their turn for six.
function nag(cov, name, on) {
  const at = cov.nags[name] ?? -1e9, gone = cov.now - at;
  if (!on) return false;
  if (gone < 4000) return true;
  if (gone < 10000) return false;
  cov.nags[name] = cov.now; return true;
}
export function pictureWarning(cov) {
  if (nag(cov, "dark", cov.pic.dark)) return { main: "Too dark", sub: "Turn on more lights or open the curtains.", arrow: "", tone: "warn", say: "Too dark. Turn on more lights." };
  if (nag(cov, "plain", cov.pic.plain)) return { main: "Too plain", sub: cov.plan.circle ? "Step back: show some of the floor or table around it." : "Step back: get a corner or some furniture in the picture.", arrow: "", tone: "warn", say: cov.plan.circle ? "Too plain. Step back a little." : "Too plain. Get some furniture in the picture." };
  return null;
}
// Sweeping a room for several seconds and no steps felt: ask for walking, now and then.
function standing(cov) {
  const m = cov.mot; if (cov.plan.circle || !feelsMotion(cov)) return false;
  if (!m.walkAt) m.walkAt = cov.now;
  if (cov.now - m.nagAt < 4000) return m.walkAt <= m.nagAt;
  if (cov.now - Math.max(m.walkAt, m.nagAt + 4000) > 6000 && cov.swept > 45) { m.nagAt = cov.now; cov.swept = 0; return true; }
  return false;
}

/* ---- what to say next ---- */
// distance to the gap in rough steps, with some slack so a shaky hand on the border does not flip the words
const EDGES = [20, 45, 70, 120];
function rough(prev, d) { let b = 0; while (b < 4 && d > EDGES[b]) b++; return Math.abs(b - prev) === 1 && Math.abs(d - EDGES[Math.min(b, prev)]) < 6 ? prev : b; }
// The next thing to ask for: { main, sub, arrow: "left" | "right" | "up" | "down" | "", tone: "" | "warn" | "ok", say: spoken words, urgent }
export function advise(cov, recording) {
  const plan = cov.plan, n = plan.bands.length;
  if (!recording) return { main: "Ready", sub: "Press the round button to start filming.", arrow: "", tone: "" };
  const lap = lapOf(cov), still = lap < 0 && stoodStill(cov);
  if (lap < 0 && !still) return { main: "All covered", sub: "Press the button to finish.", arrow: "", tone: "ok", say: "All covered. Press the button to finish." };
  cov.fast = cov.speed > (cov.fast ? FAST * 0.7 : FAST);
  if (cov.fast) return { main: "Slower", sub: "Fast turns blur the picture.", arrow: "", tone: "warn", urgent: true };
  const pic = pictureWarning(cov); if (pic) return pic;
  if (still) return { main: "Now walk", sub: "Every direction is filmed, but hardly any steps were felt. Walk along the walls.", arrow: "", tone: "", say: "Every direction is filmed. Now walk along the walls." };
  if (standing(cov)) return { main: "Walk while you turn", sub: "Turning on one spot gives no depth. Step sideways along the wall.", arrow: "", tone: "warn", say: "Walk while you turn." };

  const name = plan.bands[lap][0], pass = `Pass ${lap + 1} of ${n}.`, loop = n > 1 ? `Loop ${lap + 1} of ${n}. ` : "", doneSay = lap ? (plan.circle ? "First loop done. " : `Pass ${lap} done. `) : "";
  // tilt first: inside the wrong band nothing counts. Once asked for, a few degrees more than the bare limit are wanted, so it does not ask again at once
  let lo = -90, hi = 90;
  if (!plan.circle) { lo = Math.max(plan.bands[lap][1], -STEEP + 3); hi = Math.min(plan.bands[lap][2], STEEP - 3); }
  else if (!lap) { lo = -STEEP + 1; hi = 99; }        // looking straight down on it nothing counts: say so
  else if (cov.second) { lo = Math.max(cov.second.lo, -STEEP + 1); hi = cov.second.hi; }
  const slack = cov.tilting ? 3 : 0, low = cov.tilt < lo + slack, high = cov.tilt >= hi - slack;
  cov.tilting = (low || high) && hi - lo < 180;
  if (cov.tilting) {
    if (plan.circle) {
      const s = cov.second;
      if (low && (!s || s.higher)) return { main: "A little lower", sub: "Too steep: show some of its sides too.", arrow: "down", tone: "" };
      return s.higher ? { main: "Move up", sub: `Loop 2: lift the phone, look down at ${plan.it}.`, arrow: "up", tone: "", say: `${doneSay}Now lift the phone and look down at ${plan.it}.` }
        : { main: "Move down", sub: `Loop 2: lower the phone, film ${plan.it} side on.`, arrow: "down", tone: "", say: `${doneSay}Now lower the phone and film ${plan.it} from the side.` };
    }
    const arrow = low ? "up" : "down";
    if (name === "Level") return { main: "Level the phone", sub: `Tilt it ${arrow} to point straight ahead. ${pass}`, arrow, tone: "", say: `Level the phone. Tilt it ${arrow}.` };
    if ((name === "Up") !== low) return { main: `Tilt ${arrow} a little`, sub: name === "Up" ? "Keep the tops of the walls in the picture." : "Keep the bottom of the walls in the picture.", arrow, tone: "" };
    return { main: name === "Up" ? "Tilt up" : "Tilt down", sub: name === "Up" ? `Film where the walls meet the ceiling. ${pass}` : `Film the floor and the foot of the walls. ${pass}`, arrow, tone: "", say: doneSay + (name === "Up" ? "Now tilt up to the ceiling line." : "Now tilt down to the floor.") };
  }

  // nearest heading not filmed yet in this pass, on either side: degrees from where the camera points to the gap's near edge
  const cells = cov.cells[lap], h = cov.head ?? 0, here = sectorOf(h), into = h - here * STEP;
  let dr = 0, dl = 0;
  if (cells[here]) {
    let k = 1; while (k < SECTORS && cells[(here + k) % SECTORS]) k++; dr = k * STEP - into;
    k = 1; while (k < SECTORS && cells[(here - k + SECTORS) % SECTORS]) k++; dl = into + (k - 1) * STEP;
  }
  // keep to one side: change only when the person is already turning the other way, or the other side is clearly nearer
  const mine = cov.turn > 0 ? dr : dl, other = cov.turn > 0 ? dl : dr;
  if ((cov.rate * cov.turn < -8 && other <= mine + 30) || other + 30 < mine) { cov.turn = -cov.turn; cov.moving = false; }
  const right = cov.turn > 0, d = right ? dr : dl, side = right ? "right" : "left";
  cov.moving = cov.rate * cov.turn > (cov.moving ? 2.5 : 6);
  const far = cov.far = Math.min(dr, dl) > 120 ? 4 : Math.min(3, rough(cov.far, d));

  if (plan.circle) {
    // circling a subject while facing it: stepping to your right swings the camera's heading to the left, and the other way round
    const step = right ? "left" : "right";
    if (far === 4) return { main: "Go to the far side", sub: `Not filmed yet from there. Keep ${plan.it} in the middle.`, arrow: step, tone: "", say: "Go round to the far side." };
    if (far === 0 && cov.moving) return { main: "Keep circling", sub: `${loop}Keep ${plan.it} in the middle.`, arrow: step, tone: "" };
    return { main: `Step to your ${step}`, sub: far >= 2 ? `The next part not filmed is ${far === 3 ? "about a quarter" : "a little"} way round.` : `${loop}Not filmed yet from there.`, arrow: step, tone: "" };
  }
  if (far === 4) return { main: "Turn around", sub: "Not scanned yet: the part behind you.", arrow: side, tone: "", say: "Turn around. The part behind you is not scanned yet." };
  if (far === 3) return { main: `Turn ${side}`, sub: `About a quarter turn. ${pass}`, arrow: side, tone: "", say: `Turn ${side}, about a quarter turn.` };
  if (far === 2) return { main: `Turn ${side}`, sub: `Less than a quarter turn. ${pass}`, arrow: side, tone: "" };
  if (far === 1) return { main: `A little ${side}`, sub: `Stripes just outside the picture. ${pass}`, arrow: side, tone: "" };
  if (cov.moving) return { main: `Keep turning ${side}`, sub: `Walk along the wall. ${pass}`, arrow: side, tone: "" };
  return { main: "Not scanned yet", sub: d ? `Move slowly ${side}, across the stripes.` : "Hold here, then move slowly across.", arrow: d ? side : "", tone: "", say: d ? `Not scanned yet. Move slowly to the ${side}.` : "Not scanned yet. Hold here." };
}
// Keeps a prompt on screen for at least 1.2 s, and lets a new one in only once it has stood for a moment. Urgent ones go straight up.
export const newHold = () => ({ a: null, key: "", at: 0, off: 0 });
export function settle(hold, a, t) {
  const key = a.main + "|" + a.sub + "|" + (a.arrow || "");
  if (key === hold.key) { hold.off = 0; return hold.a; }
  if (!hold.off) hold.off = t;
  if (!hold.a || a.urgent || (t - hold.at >= 1200 && t - hold.off >= 200)) { hold.a = a; hold.key = key; hold.at = t; hold.off = 0; }
  return hold.a;
}
// What was not filmed, in words: a list, empty when everything asked for is there.
export function missing(cov) {
  const out = [], plan = cov.plan, from = cov.start ?? 0, and = l => l.length < 2 ? l.join("") : l.slice(0, -1).join(", ") + " and " + l[l.length - 1];
  plan.bands.forEach((b, i) => {
    const n = filled(cov, i); if (n >= b[3]) return;
    const q = [0, 0, 0, 0];                             // cells missing ahead of the starting direction, to its right, behind, to its left
    for (let s = 0; s < SECTORS; s++) if (!cov.cells[i][s]) q[Math.floor((((s + 0.5) * STEP - from + 45) % 360 + 360) % 360 / 90)]++;
    const sides = [0, 1, 2, 3].filter(k => q[k] >= 2);
    if (plan.circle) {
      if (i) out.push(n > 4 ? "part of the second loop" : cov.second && !cov.second.higher ? "a second, lower loop" : "a second, higher loop");
      else out.push(n <= 4 ? "most of the loop" : sides.length ? and(sides.map(k => ["the side you started on", "the left side", "the far side", "the right side"][k])) : "a few small gaps");
      return;
    }
    const zone = { Level: "", Up: "the ceiling ", Down: "the floor " }[b[0]];
    if (n <= 4) out.push(zone ? zone + "side" : "most of the walls");
    else if (!sides.length) out.push(`a few small gaps${zone ? " near " + zone.trim() : ""}`);
    else if (sides.length === 4) out.push(`parts of ${zone || "the walls "}all the way round`);
    else out.push(`${zone}${and(sides.map(k => ["in front of", "to the right of", "behind", "to the left of"][k]))} where you started`);
  });
  return out;
}
// Without motion sensors (a laptop, or permission refused) the guide falls back to a timed script.
export function scripted(plan, sec) {
  const n = plan.bands.length, frac = Math.min(1, sec / (30 * n)), lap = Math.min(n - 1, Math.floor(sec / 30));
  if (sec >= 30 * n) return { main: "That should do", sub: "Press the button to finish.", arrow: "", tone: "ok", frac, say: "That should do. Press the button to finish." };
  if (plan.circle) return lap ? { main: "Now from higher up", sub: `Second loop: lift the phone and look down at ${plan.it}.`, arrow: "", tone: "", frac, say: `Now a second loop. Lift the phone and look down at ${plan.it}.` }
    : { main: "Walk slowly round", sub: "One full loop, keeping the subject in the middle.", arrow: "", tone: "", frac };
  const name = plan.bands[lap][0];
  return { main: LAP_SAY[name], sub: `Pass ${lap + 1} of ${n}: walk slowly all the way along the walls, filming the far side.`, arrow: "", tone: "", frac };
}

/* ---- the picture overlay: directions not filmed yet, striped, where they are on the live picture ---- */
// How far the page is turned against the phone's own upright: 0, 90, 180 or 270.
const screenAngle = () => { const a = screen.orientation && screen.orientation.angle != null ? screen.orientation.angle : window.orientation || 0; return (a % 360 + 360) % 360; };
// World axes (east, north, up) to the camera's: x to the right of the picture, y up it, z into it. Fills out with three rows.
function cameraAxes(p, angle, out) {
  const c = Math.cos(angle * RAD), s = Math.sin(angle * RAD);
  for (let i = 0; i < 3; i++) { out[i] = c * p.right[i] - s * p.top[i]; out[3 + i] = s * p.right[i] + c * p.top[i]; out[6 + i] = p.v[i]; }
  return out;
}
const focalPx = (w, h) => Math.max(w, h) / 2 / Math.tan(LONG_FOV / 2 * RAD);
// Where a direction lands on a w by h picture: { x, y } from its top left corner, or null when it is behind the camera.
export function project(p, heading, tilt, angle, w, h) {
  const m = cameraAxes(p, angle, []), c = Math.cos(tilt * RAD), v = [Math.sin(heading * RAD) * c, Math.cos(heading * RAD) * c, Math.sin(tilt * RAD)], on = k => m[k] * v[0] + m[k + 1] * v[1] + m[k + 2] * v[2];
  const z = on(6), f = focalPx(w, h); return z < 0.05 ? null : { x: w / 2 + f * on(0) / z, y: h / 2 - f * on(3) / z };
}
const TP = 8, NEAR = 0.15;                             // points per tile outline; nothing closer to sideways than NEAR is drawn
function makeTiles(plan) {                             // every cell's outline as unit vectors, worked out once
  return plan.bands.map(b => {
    const lo = Math.max(b[1], -STEEP) + 0.4, hi = Math.min(b[2], STEEP) - 0.4, pts = new Float32Array(SECTORS * TP * 3), mid = new Float32Array(SECTORS * 3);
    const put = (a, i, h, t) => { a[i] = Math.sin(h * RAD) * Math.cos(t * RAD); a[i + 1] = Math.cos(h * RAD) * Math.cos(t * RAD); a[i + 2] = Math.sin(t * RAD); };
    for (let s = 0; s < SECTORS; s++) {
      const l = s * STEP + 0.4, r = (s + 1) * STEP - 0.4, m = (l + r) / 2, o = s * TP * 3;
      [[l, lo], [m, lo], [r, lo], [r, (lo + hi) / 2], [r, hi], [m, hi], [l, hi], [l, (lo + hi) / 2]].forEach(([h, t], i) => put(pts, o + i * 3, h, t));
      put(mid, s * 3, m, (lo + hi) / 2);
    }
    return { pts, mid };
  });
}
function hatch(color) {
  const c = document.createElement("canvas"); c.width = c.height = 16; const g = c.getContext("2d");
  g.strokeStyle = color; g.lineWidth = 2.5; g.beginPath(); for (const o of [-16, 0, 16]) { g.moveTo(o - 2, 18); g.lineTo(o + 18, -2); } g.stroke();
  return g.createPattern(c, "repeat");
}
const AX = new Float32Array(9), CAM = new Float32Array(TP * 3), SX = new Float32Array(TP * 2), SY = new Float32Array(TP * 2);
function drawTiles(cv, live, cov, tiles, look, recording) {
  const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }              // one canvas pixel per page pixel: cheap to fill while recording
  const g = cv.getContext("2d"); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
  if (!recording || !cov.p) return;
  // the picture is letterboxed inside the element (object-fit: contain)
  const vw = live.videoWidth || W, vh = live.videoHeight || H, k = Math.min(W / vw, H / vh), w = vw * k, h = vh * k, cx = W / 2, cy = H / 2, f = focalPx(w, h);
  g.save(); g.beginPath(); g.rect(cx - w / 2, cy - h / 2, w, h); g.clip();
  const m = cameraAxes(cov.p, screenAngle(), AX), lap = lapOf(cov);
  for (let b = 0; b < tiles.length; b++) {
    if (filled(cov, b) >= cov.plan.bands[b][3]) continue;                                 // a finished pass has nothing left to ask for
    const { pts, mid } = tiles[b], st = b === lap ? look.now : look.later;
    g.strokeStyle = st.line; g.lineWidth = b === lap ? 2 : 1;
    for (let s = 0; s < SECTORS; s++) {
      if (cov.cells[b][s] || m[6] * mid[s * 3] + m[7] * mid[s * 3 + 1] + m[8] * mid[s * 3 + 2] < 0.3) continue;
      for (let i = 0; i < TP; i++) { const o = (s * TP + i) * 3, x = pts[o], y = pts[o + 1], z = pts[o + 2]; for (let r = 0; r < 3; r++) CAM[i * 3 + r] = m[r * 3] * x + m[r * 3 + 1] * y + m[r * 3 + 2] * z; }
      let n = 0;                                                                          // cut the outline where it passes beside the camera
      for (let i = 0; i < TP; i++) {
        const a = i * 3, c = ((i + 1) % TP) * 3, za = CAM[a + 2], zc = CAM[c + 2];
        if (za >= NEAR) { SX[n] = cx + f * CAM[a] / za; SY[n++] = cy - f * CAM[a + 1] / za; }
        if ((za >= NEAR) !== (zc >= NEAR)) { const q = (NEAR - za) / (zc - za); SX[n] = cx + f * (CAM[a] + (CAM[c] - CAM[a]) * q) / NEAR; SY[n++] = cy - f * (CAM[a + 1] + (CAM[c + 1] - CAM[a + 1]) * q) / NEAR; }
      }
      if (n < 3) continue;
      g.beginPath(); g.moveTo(SX[0], SY[0]); for (let i = 1; i < n; i++) g.lineTo(SX[i], SY[i]); g.closePath();
      g.fillStyle = st.dim; g.fill();
      const ox = SX[0] % 16, oy = SY[0] % 16;                                             // stripes travel with their tile
      g.translate(ox, oy); g.fillStyle = st.stripes; g.fill(); g.translate(-ox, -oy); g.stroke();
    }
  }
  g.strokeStyle = "rgba(232,246,255,.9)"; g.lineWidth = 2; g.beginPath();                 // what counts is where the middle of the picture points
  g.moveTo(cx - 14, cy); g.lineTo(cx - 5, cy); g.moveTo(cx + 5, cy); g.lineTo(cx + 14, cy); g.moveTo(cx, cy - 14); g.lineTo(cx, cy - 5); g.moveTo(cx, cy + 5); g.lineTo(cx, cy + 14); g.stroke();
  g.restore();
}

/* ---- the map: heading-up rings, one per tilt band; lit segments are filmed ---- */
function drawMap(cv, cov, recording, { lit, dim, ok }) {
  const dpr = Math.min(devicePixelRatio || 1, 2), S = cv.clientWidth; if (!S) return;
  if (cv.width !== Math.round(S * dpr)) cv.width = cv.height = Math.round(S * dpr);
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, S, S);
  const c = S / 2, n = cov.plan.bands.length, w = [14, 10, 7][n - 1], sep = 3, step = 2 * Math.PI / SECTORS, gap = 0.05, head = (cov.head ?? 0) * RAD;
  // rings: the Down band inside, Level in the middle, Up outside (single band: one ring)
  const order = n > 1 ? cov.plan.bands.map((b, i) => [b[1], i]).sort((a, b) => a[0] - b[0]).map(x => x[1]) : [0];
  const here = cov.seen ? [bandNow(cov), sectorOf(cov.head ?? 0)] : null;
  order.forEach((b, ring) => {
    const r = S / 2 - 8 - w / 2 - (n - 1 - ring) * (w + sep), full = filled(cov, b) >= cov.plan.bands[b][3];
    for (let s = 0; s < SECTORS; s++) {
      const a0 = s * step - head - Math.PI / 2 + gap, a1 = (s + 1) * step - head - Math.PI / 2 - gap, on = cov.cells[b][s];
      g.beginPath(); g.arc(c, c, r, a0, a1); g.lineWidth = on ? w : 2; g.strokeStyle = on ? (full ? ok : lit) : dim; g.stroke();
    }
    if (here && here[0] === b) { g.beginPath(); g.arc(c, c, r, -Math.PI / 2 - step / 2 + gap, -Math.PI / 2 + step / 2 - gap); g.lineWidth = w + 6; g.strokeStyle = "rgba(232,246,255,.35)"; g.stroke(); }
  });
  g.fillStyle = recording ? "#ff8a96" : lit; g.beginPath(); g.moveTo(c, 2); g.lineTo(c - 6, 12); g.lineTo(c + 6, 12); g.closePath(); g.fill();   // the camera points up the page
}

/* ---- the voice: the person looks at the subject, not at the phone ---- */
const VOICE_KEY = "majja3d-voice";
function newVoice() {
  const synth = window.speechSynthesis && window.SpeechSynthesisUtterance ? window.speechSynthesis : null, heard = {};
  let on = true, at = -1e9, last = "", keep = null; try { on = localStorage.getItem(VOICE_KEY) !== "off"; } catch {}
  const talk = (text, t) => {
    const go = () => { if (!on || last !== text) return; try { keep = new SpeechSynthesisUtterance(text); keep.lang = "en-US"; keep.rate = 1.05; synth.speak(keep); } catch {} };      // kept: some browsers drop an utterance nothing refers to
    at = t; last = text; heard[text] = t;
    if (synth.speaking || synth.pending) { synth.cancel(); setTimeout(go, 60); } else go();
  };
  return {
    has: !!synth, get on() { return on && !!synth; },
    set(v) { on = v; try { localStorage.setItem(VOICE_KEY, v ? "on" : "off"); } catch {} if (!v && synth) { last = ""; synth.cancel(); } },
    now(text) { if (synth && on) talk(text, performance.now()); },
    // the prompt on screen: spoken when it is a different one, 3.5 s after the last at the soonest, and the same words only after a while
    prompt(a, t) { const text = a.say || a.main; if (!synth || !on || text === last || t - at < 3500 || t - (heard[text] ?? -1e9) < (a.tone === "warn" ? 6000 : 12000)) return; talk(text, t); },
    hush() { last = ""; if (synth) synth.cancel(); },
  };
}

const clock = s => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const canCapture = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
export const recorderType = () => ["video/mp4;codecs=avc1.42E01E", "video/webm;codecs=h264", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find(t => MediaRecorder.isTypeSupported(t)) || "";

/* Opens the camera. Resolves with a File (the recording) or null if the camera was closed without one.
   opts.stream: a ready MediaStream to use instead of the camera (for tests). opts.maxMB: stop before the file passes this size. */
export async function openCapture(kind, { maxMB = 46, stream: given = null } = {}) {
  const plan = PLANS[kind] || PLANS.object;
  const dlg = document.createElement("dialog"); dlg.className = "cap"; dlg.setAttribute("aria-label", "Camera: " + plan.title);
  dlg.innerHTML = `
    <video class="cap-live" playsinline muted autoplay></video>
    <canvas class="cap-tiles" id="capTiles" aria-hidden="true"></canvas>
    <div class="cap-top"><span class="cap-kind">${plan.title}</span><span class="cap-time" id="capTime">00:00 / ${clock(plan.maxSec)}</span><button class="b cap-voice" id="capVoice" type="button"></button><button class="b" id="capX" type="button">Close</button></div>
    <span class="cap-arrow" id="capArrow" aria-hidden="true"></span>
    <div class="cap-say" role="status" aria-live="polite"><b id="capMain">Starting the camera</b><span id="capSub"></span></div>
    <div class="cap-bot">
      <div class="cap-map-w"><canvas class="cap-map" id="capMap" aria-hidden="true"></canvas><span class="cap-pct" id="capPct">0%</span></div>
      <button class="cap-rec" id="capRec" type="button" aria-label="Start filming" disabled><i></i></button>
      <ol class="cap-intro" id="capIntro">${plan.intro.map(t => `<li>${t}</li>`).join("")}</ol>
    </div>
    <div class="cap-review" id="capReview" hidden>
      <video id="capPlay" playsinline controls loop muted></video>
      <dl class="rows tight" id="capFacts"></dl>
      <div class="btns"><button class="btn" id="capAgain" type="button">Film again</button><button class="btn primary" id="capUse" type="button">Use this video</button></div>
    </div>`;
  document.body.append(dlg); dlg.showModal();
  const $ = s => dlg.querySelector(s), live = $(".cap-live");
  let stream = given, rec = null, chunks = [], bytes = 0, recording = false, t0 = 0, raf = 0, wake = null, result = null, cov = newCoverage(plan), stopWhy = "", url = "", busy = false, hold = newHold(), lapWas = 0, drawn = 0, looked = 0, shown = "", shape = null, held = 0, endAt = 0, late = 0;
  const el = { main: $("#capMain"), sub: $("#capSub"), box: $(".cap-say"), arrow: $("#capArrow"), time: $("#capTime"), pct: $("#capPct"), mapW: $(".cap-map-w"), map: $("#capMap"), tiles: $("#capTiles"), voice: $("#capVoice") };
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const say = a => { const k = a.main + a.sub + a.tone + a.arrow; if (k === shown) return; shown = k; put(el.main, a.main); put(el.sub, a.sub); el.box.dataset.tone = a.tone || ""; el.arrow.dataset.dir = a.arrow || ""; };
  const css = getComputedStyle(dlg), tone = (n, d) => css.getPropertyValue(n).trim() || d, colors = { lit: tone("--accent", "#96cdff"), dim: tone("--frame", "rgba(150,205,255,.48)"), ok: tone("--ok", "#8ef0c8") };
  const tiles = plan.circle ? null : makeTiles(plan), look = tiles && { now: { dim: "rgba(2,5,11,.42)", stripes: hatch("rgba(150,205,255,.5)"), line: "rgba(232,246,255,.7)" }, later: { dim: "rgba(2,5,11,.2)", stripes: hatch("rgba(150,205,255,.16)"), line: "rgba(150,205,255,.25)" } };
  // a screen reader reads the prompts itself; while the page speaks them it stays quiet so they are not heard twice
  const voice = newVoice(), voiceUi = () => { el.voice.hidden = !voice.has; put(el.voice, voice.on ? "Voice on" : "Voice off"); el.voice.setAttribute("aria-pressed", voice.on); el.box.setAttribute("aria-live", recording && voice.on ? "off" : "polite"); };
  el.voice.onclick = () => { voice.set(!voice.on); voiceUi(); if (voice.on) voice.now("Voice on"); }; voiceUi();
  const onTilt = e => feed(cov, e.alpha, e.beta, e.gamma, performance.now(), recording && !held);
  const onMove = e => { const a = e.acceleration && e.acceleration.x != null ? e.acceleration : e.accelerationIncludingGravity; if (a) feedMotion(cov, a.x, a.y, a.z, performance.now(), recording && !held); };
  // Another app, a call or the lock screen: the camera stops there, so what was filmed is kept. Coming back, the picture may need a push.
  const onHide = () => { if (!document.hidden) live.play().catch(() => {}); else if (recording) { stopWhy = "This page was left while filming."; stop(); } };
  // The page turned while filming: a video file cannot change shape halfway (Chrome's mp4 is garbage from there on), so it pauses until the phone is back.
  const onTurn = () => {
    const vw = live.videoWidth, vh = live.videoHeight; if (!recording || !vw) return;
    const now = [vw > vh, screenAngle() % 180]; shape = shape || now;
    const off = now[0] !== shape[0] || now[1] !== shape[1], t = performance.now(); if (off === !!held) return;
    try { if (off) { held = t; rec.pause(); } else { t0 += t - held; held = 0; rec.resume(); } } catch {}
  };
  const small = document.createElement("canvas"); let smallG = null, lum = null;
  // a few times a second a stamp-sized copy of the frame is checked for light and for detail
  const checkPicture = t => {
    const vw = live.videoWidth, vh = live.videoHeight; if (!vw || live.readyState < 2) return;
    const k = 96 / Math.max(vw, vh), w = Math.max(16, Math.round(vw * k)), h = Math.max(16, Math.round(vh * k));
    if (!smallG || small.width !== w || small.height !== h) { small.width = w; small.height = h; smallG = small.getContext("2d", { willReadFrequently: true }); lum = new Uint8Array(w * h); }
    try { smallG.drawImage(live, 0, 0, w, h); notePicture(cov, lookAt(smallG.getImageData(0, 0, w, h).data, w, h, lum), t); } catch {}
  };
  const done = new Promise(res => dlg.addEventListener("close", () => {
    cancelAnimationFrame(raf); removeEventListener("deviceorientation", onTilt); removeEventListener("devicemotion", onMove); voice.hush();
    document.removeEventListener("visibilitychange", onHide); removeEventListener("orientationchange", onTurn); clearTimeout(late);
    try { if (rec) { rec.onstop = null; if (rec.state !== "inactive") rec.stop(); } } catch {}
    if (stream && !given) stream.getTracks().forEach(t => t.stop());
    if (wake) wake.release().catch(() => {});
    if (url) URL.revokeObjectURL(url);
    dlg.remove(); res(result);
  }, { once: true }));
  // Close, Esc and Android's back swipe: while filming they stop and keep the recording, so a slip of the thumb does not lose it
  const leave = () => { if (recording) stop(); else if (!late) dlg.close(); };
  $("#capX").onclick = leave; dlg.addEventListener("cancel", e => { e.preventDefault(); leave(); });

  const openCam = () => {
    // the pipeline works at 720 on the short side; the longer plans ask for no more than that, so the bit rate goes further
    const [w, h] = plan.maxSec <= 60 ? [1920, 1080] : [1280, 720];
    return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } } });
  };
  const noCam = e => {
    const n = e && e.name, denied = n === "NotAllowedError" || n === "SecurityError";
    if (!denied && n !== "NotFoundError" && n !== "OverconstrainedError") return say({ main: "Camera is busy", sub: "The camera would not start. Close other apps that use it, then open this again.", tone: "warn" });
    say({ main: denied ? "Camera not allowed" : "No camera found", sub: denied ? "Allow the camera for this site in the browser's site settings, then open this again. Or film with your phone's own camera app and choose the file." : "This device has no camera the browser can use. Film with a phone and choose the file.", tone: "warn" });
  };
  const show = () => {
    live.srcObject = stream;
    for (const k of stream.getVideoTracks()) k.onmute = () => setTimeout(() => { if (recording && k.muted) { stopWhy = "The camera was interrupted."; stop(); } }, 1500);
    return live.play().catch(() => {});
  };
  try { if (!stream) stream = await openCam(); } catch (e) { noCam(e); return done; }
  if (!dlg.open) { if (!given) stream.getTracks().forEach(t => t.stop()); return done; }
  show();
  const mime = recorderType();
  if (!mime) { say({ main: "Can't record here", sub: "This browser can't record video. Film with your phone's own camera app and choose the file.", tone: "warn" }); return done; }
  $("#capRec").disabled = false; say(advise(cov, false));

  const loop = () => {
    raf = requestAnimationFrame(loop);
    const t = performance.now(), sec = recording ? ((held || t) - t0) / 1000 : 0;
    if (busy || t - drawn < 48) return; drawn = t; onTurn();               // about 20 a second is plenty, and leaves the phone free for the recording
    if (recording) {
      put(el.time, `${clock(sec)} / ${clock(plan.maxSec)}`);
      if (sec >= plan.maxSec) { stopWhy = "Time is up."; return stop(); }
      if (bytes > maxMB * 1e6) { stopWhy = "The recording reached the upload limit."; return stop(); }
      if (t - looked > 330) { looked = t; checkPicture(t); }
    }
    let a = cov.seen ? advise(cov, recording) : recording ? pictureWarning(cov) || scripted(plan, sec) : advise(cov, false);
    const early = recording && sec < plan.minSec;
    if (early && a.tone === "ok") a = { main: "Keep going", sub: "A few more seconds, moving sideways.", arrow: "", tone: "" };
    if (held) a = { main: "Turn the phone back", sub: "Filming is paused. Hold the phone the way you started.", arrow: "", tone: "warn", urgent: true, say: "Paused. Turn the phone back the way it was." };
    if (recording) { a = settle(hold, a, t); voice.prompt(a, t); }
    say(a);
    const pct = cov.seen ? percent(cov) : Math.floor(100 * (scripted(plan, sec).frac || 0));
    put(el.pct, (early ? Math.min(99, pct) : pct) + "%"); el.mapW.hidden = !cov.seen && !recording;
    if (cov.seen) {
      const lap = lapOf(cov); if (recording && lap !== lapWas) { lapWas = lap; try { navigator.vibrate?.(lap < 0 ? [90, 80, 90] : 120); } catch {} }
      drawMap(el.map, cov, recording, colors); if (tiles) drawTiles(el.tiles, live, cov, tiles, look, recording);
    }
  };
  raf = requestAnimationFrame(loop);
  addEventListener("deviceorientation", onTilt); addEventListener("devicemotion", onMove);
  document.addEventListener("visibilitychange", onHide); live.addEventListener("resize", onTurn); addEventListener("orientationchange", onTurn);

  async function start() {
    if (busy) return; busy = true;
    // iOS lets a page speak, and asks for the motion sensors, only from a tap: all of it has to start here, before anything is waited for
    voice.now(plan.circle ? "Filming. Walk slowly round." : "Filming. Walk slowly along the wall.");
    const ask = E => { try { return E && E.requestPermission ? E.requestPermission().catch(() => {}) : null; } catch { return null; } };
    // one lock at a time: a second one would replace the first and leave the screen on for good
    if (!wake || wake.released) try { navigator.wakeLock?.request("screen").then(w => { if (dlg.open) wake = w; else w.release(); }).catch(() => {}); } catch {}
    await Promise.all([ask(window.DeviceOrientationEvent), ask(window.DeviceMotionEvent)]);
    if (dlg.open && !given && !stream.getVideoTracks().some(k => k.readyState === "live")) {      // another app took the camera since: open it again
      try { stream = await openCam(); } catch (e) { busy = false; cancelAnimationFrame(raf); voice.hush(); return noCam(e); }
      if (!dlg.open) stream.getTracks().forEach(k => k.stop()); else await Promise.race([show(), new Promise(r => setTimeout(r, 1000))]);
    }
    busy = false; if (!dlg.open) return;                       // closed while the permission question was up
    cov = newCoverage(plan); chunks = []; bytes = 0; stopWhy = ""; hold = newHold(); lapWas = 0; shape = null; held = 0;
    const bps = Math.round(Math.min(8e6, Math.max(2.5e6, (maxMB - 4) * 8e6 / plan.maxSec)));
    try {
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bps });
      rec.ondataavailable = e => { if (e.data.size) { chunks.push(e.data); bytes += e.data.size; } };
      rec.onstop = finish; rec.start(1000);
    } catch (e) { cancelAnimationFrame(raf); voice.hush(); return say({ main: "Can't record here", sub: "The recorder would not start. Film with your phone's own camera app and choose the file.", tone: "warn" }); }
    recording = true; t0 = performance.now(); voiceUi(); cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);      // a failed try before this one had stopped the loop
    dlg.classList.add("filming"); $("#capRec").setAttribute("aria-label", "Stop filming"); $("#capIntro").hidden = true;
  }
  function halt() { recording = false; endAt = held || performance.now(); held = 0; dlg.classList.remove("filming"); if (stopWhy) voice.now("Stopped. " + stopWhy); else voice.hush(); voiceUi(); if (tiles) drawTiles(el.tiles, live, cov, tiles, look, false); }
  // some recorders never say they have stopped: after five seconds what has arrived is taken as the recording
  function stop() { if (!recording) return; halt(); busy = true; late = setTimeout(finish, 5000); try { rec.stop(); } catch { finish(); } }
  function finish() {
    if (recording) { stopWhy = "The camera stopped by itself."; halt(); }      // ended by the device, not by the button
    busy = false; clearTimeout(late); late = 0; rec.onstop = null;
    const sec = (endAt - t0) / 1000, type = mime.split(";")[0], ext = type.includes("mp4") ? "mp4" : "webm";
    const now = new Date(), two = n => String(n).padStart(2, "0");      // the upload page turns the file's name into the scan's name
    const file = new File(chunks, `${plan.title} ${now.getDate()} ${now.toLocaleString("en", { month: "short" })} ${two(now.getHours())}-${two(now.getMinutes())}.${ext}`, { type });
    const short = sec < plan.minSec, pct = cov.seen ? Math.min(short ? 99 : 100, percent(cov)) : null, gaps = cov.seen ? missing(cov) : [], spot = cov.seen && stoodStill(cov);
    // for an object one good loop already makes a scan: the second only adds to it
    const poor = pct != null && pct < 60 && !(plan.circle && filled(cov, 0) >= plan.bands[0][3]);
    if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(file);
    $("#capPlay").src = url; $("#capReview").hidden = false; dlg.classList.add("review");
    $("#capFacts").innerHTML = `<div><dt>Length</dt><dd>${Math.round(sec)} s${short ? ' <span class="warn">· short</span>' : ""}</dd></div><div><dt>Size</dt><dd>${(file.size / 1e6).toFixed(1)} MB</dd></div>`
      + (pct == null ? "" : `<div><dt>Directions covered</dt><dd><span class="${pct >= 85 ? "ok" : "warn"}">${pct}%</span></dd></div>`)
      + (spot ? '<div><dt>Walking</dt><dd><span class="warn">hardly any felt</span></dd></div>' : "")
      + (stopWhy ? `<div><dt>Stopped</dt><dd>${stopWhy}</dd></div>` : "");
    const lost = gaps.length ? `Missing: ${gaps.join(", ")}.` : "", depth = spot ? "Hardly any walking was felt: filmed from one spot, a room has no depth." : "";
    say({ main: !file.size ? "Nothing was recorded" : short ? "Too short to use" : poor ? "Parts are missing" : "Recorded", arrow: "", tone: !file.size || short || poor || spot ? "warn" : "ok",
      sub: !file.size ? "The recorder gave back an empty video. Film again, or film with your phone's own camera app and choose the file." : short ? `Film for at least ${plan.minSec} seconds.` : lost || depth ? `${[lost, depth].filter(Boolean).join(" ")} Film again, or use it as it is.` : "Check the video, then use it or film again." });
    cancelAnimationFrame(raf); $("#capUse").disabled = short || !file.size;
    $("#capUse").onclick = () => { result = file; dlg.close(); };
    $("#capAgain").onclick = () => { $("#capReview").hidden = true; dlg.classList.remove("review"); const v = $("#capPlay"); v.pause(); v.removeAttribute("src"); v.load(); live.play().catch(() => {}); $("#capRec").setAttribute("aria-label", "Start filming"); $("#capIntro").hidden = false; $("#capTime").textContent = `00:00 / ${clock(plan.maxSec)}`; cov = newCoverage(plan); hold = newHold(); raf = requestAnimationFrame(loop); };
    ($("#capUse").disabled ? $("#capAgain") : $("#capUse")).focus();
  }
  $("#capRec").onclick = () => recording ? stop() : start();
  return done;
}
