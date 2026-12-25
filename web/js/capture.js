// Guided filming: records a video with the device's camera while a coverage map, fed by the motion sensors, shows which
// directions have been filmed and a prompt says which way to turn or tilt next. Nothing leaves the device here: the
// finished recording is handed back as a File for the normal upload.
//
// What the sensors can and cannot tell: which way the camera POINTS (heading and tilt), and how fast it turns. They cannot
// tell where in the room the phone is, so walking (which is what gives a scan its depth) is asked for in words.

const SECTORS = 24;                                   // 15 degrees each
const FAST = 45;                                      // degrees per second: above this the frames blur
// One plan per kind of scan. bands: [name, lowest tilt, highest tilt, sectors needed]; tilt is the camera's angle above the horizon.
export const PLANS = {
  object: { title: "Object", maxSec: 60, minSec: 10, circle: true, bands: [["Loop", -90, 90, 22]],
    intro: ["Put it where you can walk all the way round.", "Keep it in the middle of the picture, filling most of it.", "One slow loop: about 30 seconds."] },
  person: { title: "Person", maxSec: 60, minSec: 10, circle: true, bands: [["Loop", -90, 90, 22]],
    intro: ["Ask them to stand still, arms slightly away from the body.", "Hold the phone upright so head and feet both fit.", "One slow loop: about 30 seconds."] },
  pair: { title: "Several objects", maxSec: 60, minSec: 10, circle: true, bands: [["Loop", -90, 90, 22]],
    intro: ["Set them close together, with space to walk all the way round.", "Keep the whole group in the picture.", "One slow loop: about 30 seconds."] },
  room: { title: "Room", maxSec: 100, minSec: 30, circle: false, bands: [["Level", -15, 15, 22], ["Up", 15, 90, 18], ["Down", -90, -15, 18]],
    intro: ["Lights on, curtains still, nobody walking through.", "Walk slowly along the walls, filming the far side. Standing on one spot gives no depth.", "Three passes: phone level, then tilted up to the ceiling line, then down to the floor."] },
};
const LAP_SAY = { Level: "Phone level", Up: "Tilt up to the ceiling line", Down: "Tilt down to the floor" };

/* ---- coverage: which (tilt band, heading sector) cells have been filmed ---- */
export function newCoverage(plan) {
  return { plan, cells: plan.bands.map(() => new Uint8Array(SECTORS)), head: null, tilt: 0, speed: 0, last: 0, dirv: null, seen: false };
}
// Where the back camera points, from the three angles a deviceorientation event carries (W3C: alpha about z, beta about x, gamma about y).
// Returns heading in degrees, clockwise seen from above (the zero is arbitrary), and tilt above the horizon.
export function pointing(alpha, beta, gamma) {
  const r = Math.PI / 180, cA = Math.cos(alpha * r), sA = Math.sin(alpha * r), cB = Math.cos(beta * r), sB = Math.sin(beta * r), cG = Math.cos(gamma * r), sG = Math.sin(gamma * r);
  const x = -(cG * sA * sB + cA * sG), y = -(sA * sG - cA * cG * sB), z = -cB * cG;      // the device's -Z axis (out of the back) in world axes: east, north, up
  // heading is compass-style: it grows as the camera turns to the right
  return { v: [x, y, z], heading: ((Math.atan2(x, y) / r) % 360 + 360) % 360, tilt: Math.asin(Math.max(-1, Math.min(1, z))) / r };
}
const bandOf = (plan, tilt) => { const i = plan.bands.findIndex(b => tilt >= b[1] && tilt < b[2]); return i < 0 ? (tilt >= 0 ? plan.bands.length - 1 : 0) : i; };
const sectorOf = heading => Math.floor(((heading % 360 + 360) % 360) / (360 / SECTORS)) % SECTORS;
export function feed(cov, alpha, beta, gamma, t, recording) {
  if (alpha == null || beta == null || gamma == null) return cov;
  const p = pointing(alpha, beta, gamma);
  if (cov.dirv && t > cov.last) {
    const dot = Math.max(-1, Math.min(1, p.v[0] * cov.dirv[0] + p.v[1] * cov.dirv[1] + p.v[2] * cov.dirv[2]));
    const inst = Math.acos(dot) * 180 / Math.PI / ((t - cov.last) / 1000);
    cov.speed = cov.speed * 0.8 + Math.min(inst, 400) * 0.2;
  }
  cov.dirv = p.v; cov.last = t; cov.head = p.heading; cov.tilt = p.tilt; cov.seen = true;
  // straight up or down the heading means nothing; too fast and the frame is a blur: neither counts as filmed
  if (recording && Math.abs(p.tilt) < 75 && cov.speed < FAST * 1.5) cov.cells[bandOf(cov.plan, p.tilt)][sectorOf(p.heading)] = 1;
  return cov;
}
export const filled = (cov, b) => cov.cells[b].reduce((n, v) => n + v, 0);
export function percent(cov) {
  const need = cov.plan.bands.reduce((n, b) => n + b[3], 0);
  return Math.min(100, Math.round(100 * cov.plan.bands.reduce((n, b, i) => n + Math.min(b[3], filled(cov, i)), 0) / need));
}
// The next thing to ask for: { main, sub, arrow: "left" | "right" | "up" | "down" | "", tone: "" | "warn" | "ok" }
export function advise(cov, recording) {
  const plan = cov.plan;
  if (!recording) return { main: "Ready", sub: "Press the round button to start filming.", arrow: "", tone: "" };
  if (cov.speed > FAST) return { main: "Slower", sub: "Fast turns blur the picture.", arrow: "", tone: "warn" };
  const lap = plan.bands.findIndex((b, i) => filled(cov, i) < b[3]);
  if (lap < 0) return { main: "All covered", sub: "Press the button to finish.", arrow: "", tone: "ok" };
  const [name, lo, hi] = plan.bands[lap];
  if (plan.bands.length > 1 && (cov.tilt < lo || cov.tilt >= hi)) {
    const up = cov.tilt < lo;
    return { main: name === "Level" ? "Level the phone" : LAP_SAY[name], sub: `Pass ${lap + 1} of ${plan.bands.length}.`, arrow: up ? "up" : "down", tone: "" };
  }
  // nearest heading not filmed yet in this pass
  const here = sectorOf(cov.head ?? 0); let best = 0;
  for (let k = 1; k <= SECTORS / 2; k++) {
    const r = !cov.cells[lap][(here + k) % SECTORS], l = !cov.cells[lap][(here - k + SECTORS) % SECTORS];
    if (r || l) { best = r && l ? (cov.turn || 1) * k : r ? k : -k; break; }
  }
  cov.turn = best >= 0 ? 1 : -1;                        // keep going the way we were going when both sides are open
  const right = best >= 0;
  if (plan.circle) {
    // circling a subject while facing it: stepping to your right swings the camera's heading to the left, and the other way round
    return { main: right ? "Step to your left" : "Step to your right", sub: "Keep circling. Keep the subject in the middle.", arrow: right ? "left" : "right", tone: "" };
  }
  return { main: right ? "Turn right" : "Turn left", sub: `${LAP_SAY[name]} · pass ${lap + 1} of ${plan.bands.length}. Keep walking along the wall as you turn.`, arrow: right ? "right" : "left", tone: "" };
}
// Without motion sensors (a laptop, or permission refused) the guide falls back to a timed script.
export function scripted(plan, sec) {
  if (plan.circle) return { main: "Walk slowly round", sub: "One full loop, keeping the subject in the middle.", arrow: "", tone: "", frac: Math.min(1, sec / 30) };
  const lap = Math.min(plan.bands.length - 1, Math.floor(sec / 30)), name = plan.bands[lap][0];
  return { main: LAP_SAY[name], sub: `Pass ${lap + 1} of ${plan.bands.length}: walk slowly all the way along the walls, filming the far side.`, arrow: "", tone: "", frac: Math.min(1, sec / (30 * plan.bands.length)) };
}

/* ---- the map: heading-up rings, one per tilt band; lit segments are filmed ---- */
function drawMap(cv, cov, recording) {
  const dpr = Math.min(devicePixelRatio || 1, 2), S = cv.clientWidth; if (!S) return;
  if (cv.width !== Math.round(S * dpr)) cv.width = cv.height = Math.round(S * dpr);
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, S, S);
  const css = getComputedStyle(cv), lit = css.getPropertyValue("--accent").trim() || "#96cdff", dim = css.getPropertyValue("--frame").trim() || "rgba(150,205,255,.48)", ok = css.getPropertyValue("--ok").trim() || "#8ef0c8";
  const c = S / 2, n = cov.plan.bands.length, w = Math.min(14, (S / 2 - 18) / n - 4), step = 2 * Math.PI / SECTORS, gap = 0.05, head = (cov.head ?? 0) * Math.PI / 180;
  // rings: the Down band inside, Level in the middle, Up outside (single band: one ring)
  const order = n > 1 ? cov.plan.bands.map((b, i) => [b[1], i]).sort((a, b) => a[0] - b[0]).map(x => x[1]) : [0];
  const here = cov.seen ? [bandOf(cov.plan, cov.tilt), sectorOf(cov.head ?? 0)] : null;
  order.forEach((b, ring) => {
    const r = S / 2 - 8 - w / 2 - (n - 1 - ring) * (w + 4), full = filled(cov, b) >= cov.plan.bands[b][3];
    for (let s = 0; s < SECTORS; s++) {
      const a0 = s * step - head - Math.PI / 2 + gap, a1 = (s + 1) * step - head - Math.PI / 2 - gap, on = cov.cells[b][s];
      g.beginPath(); g.arc(c, c, r, a0, a1); g.lineWidth = on ? w : 2; g.strokeStyle = on ? (full ? ok : lit) : dim; g.stroke();
    }
    if (here && here[0] === b) { g.beginPath(); g.arc(c, c, r, -Math.PI / 2 - step / 2 + gap, -Math.PI / 2 + step / 2 - gap); g.lineWidth = w + 6; g.strokeStyle = "rgba(232,246,255,.35)"; g.stroke(); }
  });
  g.fillStyle = recording ? "#ff8a96" : lit; g.beginPath(); g.moveTo(c, 2); g.lineTo(c - 6, 12); g.lineTo(c + 6, 12); g.closePath(); g.fill();   // the camera points up the page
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
    <div class="cap-top"><span class="cap-kind">${plan.title}</span><span class="cap-time" id="capTime">00:00 / ${clock(plan.maxSec)}</span><button class="b" id="capX" type="button">Close</button></div>
    <span class="cap-arrow" id="capArrow" aria-hidden="true"></span>
    <div class="cap-say" role="status" aria-live="polite"><b id="capMain">Starting the camera</b><span id="capSub"></span></div>
    <div class="cap-bot">
      <div class="cap-map-w"><canvas class="cap-map" id="capMap" aria-hidden="true"></canvas><span class="cap-pct" id="capPct">0 %</span></div>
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
  let stream = given, rec = null, chunks = [], bytes = 0, recording = false, t0 = 0, raf = 0, wake = null, result = null, cov = newCoverage(plan), stopWhy = "", url = "";
  const say = a => { $("#capMain").textContent = a.main; $("#capSub").textContent = a.sub; $(".cap-say").dataset.tone = a.tone || ""; $("#capArrow").dataset.dir = a.arrow || ""; };
  const onTilt = e => feed(cov, e.alpha, e.beta, e.gamma, performance.now(), recording);
  const done = new Promise(res => dlg.addEventListener("close", () => {
    cancelAnimationFrame(raf); removeEventListener("deviceorientation", onTilt);
    try { if (rec && rec.state !== "inactive") { rec.onstop = null; rec.stop(); } } catch {}
    if (stream && !given) stream.getTracks().forEach(t => t.stop());
    if (wake) wake.release().catch(() => {});
    if (url) URL.revokeObjectURL(url);
    dlg.remove(); res(result);
  }, { once: true }));
  $("#capX").onclick = () => dlg.close();

  try {
    // the pipeline works at 720 on the short side; a room films for longer, so it asks for no more than that and the bit rate goes further
    const [w, h] = plan.circle ? [1920, 1080] : [1280, 720];
    if (!stream) stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } } });
  } catch (e) {
    const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
    say({ main: denied ? "Camera not allowed" : "No camera found", sub: denied ? "Allow the camera for this site in the browser's site settings, then open this again. Or film with your phone's own camera app and choose the file." : "This device has no camera the browser can use. Film with a phone and choose the file.", tone: "warn" });
    return done;
  }
  if (!dlg.open) { if (!given) stream.getTracks().forEach(t => t.stop()); return done; }
  live.srcObject = stream; live.play().catch(() => {});
  const mime = recorderType();
  if (!mime) { say({ main: "Can't record here", sub: "This browser can't record video. Film with your phone's own camera app and choose the file.", tone: "warn" }); return done; }
  $("#capRec").disabled = false; say(advise(cov, false));

  const loop = () => {
    raf = requestAnimationFrame(loop);
    const sec = recording ? (performance.now() - t0) / 1000 : 0;
    if (recording) {
      $("#capTime").textContent = `${clock(sec)} / ${clock(plan.maxSec)}`;
      if (sec >= plan.maxSec) { stopWhy = "Time is up."; return stop(); }
      if (bytes > maxMB * 1e6) { stopWhy = "The recording reached the upload limit."; return stop(); }
    }
    const a = cov.seen ? advise(cov, recording) : recording ? scripted(plan, sec) : advise(cov, false);
    if (recording && sec < plan.minSec && a.tone === "ok") { a.main = "Keep going"; a.sub = "A few more seconds, moving sideways."; a.tone = ""; }
    say(a);
    const pct = cov.seen ? percent(cov) : Math.round(100 * (a.frac || 0));
    $("#capPct").textContent = pct + " %"; $(".cap-map-w").hidden = !cov.seen && !recording;
    if (cov.seen) drawMap($("#capMap"), cov, recording);
  };
  raf = requestAnimationFrame(loop);
  addEventListener("deviceorientation", onTilt);

  async function start() {
    // iOS asks for the motion sensors once, and only from a tap
    try { if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission) await DeviceOrientationEvent.requestPermission(); } catch {}
    try { wake = await navigator.wakeLock?.request("screen"); } catch {}
    cov = newCoverage(plan); chunks = []; bytes = 0; stopWhy = "";
    const bps = Math.round(Math.min(8e6, Math.max(2.5e6, (maxMB - 4) * 8e6 / plan.maxSec)));
    try {
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bps });
      rec.ondataavailable = e => { if (e.data.size) { chunks.push(e.data); bytes += e.data.size; } };
      rec.onstop = finish; rec.start(1000);
    } catch (e) { cancelAnimationFrame(raf); return say({ main: "Can't record here", sub: "The recorder would not start. Film with your phone's own camera app and choose the file.", tone: "warn" }); }
    recording = true; t0 = performance.now();
    dlg.classList.add("filming"); $("#capRec").setAttribute("aria-label", "Stop filming"); $("#capIntro").hidden = true;
  }
  function stop() { if (!recording) return; recording = false; dlg.classList.remove("filming"); try { rec.stop(); } catch { finish(); } }
  function finish() {
    const sec = (performance.now() - t0) / 1000, type = mime.split(";")[0], ext = type.includes("mp4") ? "mp4" : "webm";
    const now = new Date(), two = n => String(n).padStart(2, "0");      // the upload page turns the file's name into the scan's name
    const file = new File(chunks, `${plan.title} ${now.getDate()} ${now.toLocaleString("en", { month: "short" })} ${two(now.getHours())}-${two(now.getMinutes())}.${ext}`, { type });
    const pct = cov.seen ? percent(cov) : null, short = sec < plan.minSec;
    if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(file);
    $("#capPlay").src = url; $("#capReview").hidden = false; dlg.classList.add("review");
    $("#capFacts").innerHTML = `<div><dt>Length</dt><dd>${Math.round(sec)} s${short ? ' <span class="warn">· short</span>' : ""}</dd></div><div><dt>Size</dt><dd>${(file.size / 1e6).toFixed(1)} MB</dd></div>`
      + (pct == null ? "" : `<div><dt>Directions covered</dt><dd><span class="${pct >= 85 ? "ok" : "warn"}">${pct} %</span></dd></div>`)
      + (stopWhy ? `<div><dt>Stopped</dt><dd>${stopWhy}</dd></div>` : "");
    say({ main: short ? "Too short to use" : pct != null && pct < 60 ? "Parts are missing" : "Recorded", sub: short ? `Film for at least ${plan.minSec} seconds.` : pct != null && pct < 60 ? "The dark parts of the ring were not filmed. Film again for a complete scan, or use it as it is." : "Check the video, then use it or film again.", tone: short || (pct != null && pct < 60) ? "warn" : "ok" });
    cancelAnimationFrame(raf); $("#capUse").disabled = short || !file.size;
    $("#capUse").onclick = () => { result = file; dlg.close(); };
    $("#capAgain").onclick = () => { $("#capReview").hidden = true; dlg.classList.remove("review"); $("#capPlay").removeAttribute("src"); $("#capRec").setAttribute("aria-label", "Start filming"); $("#capIntro").hidden = false; $("#capTime").textContent = `00:00 / ${clock(plan.maxSec)}`; cov = newCoverage(plan); raf = requestAnimationFrame(loop); };
    ($("#capUse").disabled ? $("#capAgain") : $("#capUse")).focus();
  }
  $("#capRec").onclick = () => recording ? stop() : start();
  return done;
}
