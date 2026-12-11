import { startFluid } from "./fluid.js?v=20261211";
import { asciiHands } from "./ascii.js?v=20261211";
// Landing page: the phosphor hands with blue ink flowing between the fingertips, a scanner HUD, and a short dossier.

const STEPS = [
  ["Extract frames", "Keeps the sharpest frames of your clip, evenly spread along the path."],
  ["Pre-flight check", "Rejects blur, too little motion or too few frames before any GPU time is spent."],
  ["Camera poses", "Structure-from-motion works out where the phone was for every frame."],
  ["Subject hints", "A detector finds the object or person you filmed and marks it in a few frames."],
  ["Video matting", "CorridorKey cuts the subject out of every frame, hair and edges included."],
  ["Alpha frames", "Turns each matte into a transparency mask the trainer can learn from."],
  ["Build dataset", "Packs frames, masks and cameras into one training set."],
  ["Train splats", "Alpha-aware Gaussian splatting: the background is taught to stay empty."],
  ["Clean splats", "Drops invisible fog and stray floaters, never the object itself."],
  ["Report", "Scores each view and saves alpha clean, alpha and an RGB baseline."],
];
// measured on our own runs (research log): core PSNR, and share of the subject's mass the cleanup removed
const PSNR = [["Person · cloud GPU", 30.37], ["Mouse · cloud GPU", 28.16], ["Mouse · laptop", 27.66]];
const CLEAN = [["Mouse · old cleanup", 47.7], ["Person · old cleanup", 13.6], ["Person · new cleanup", 0.07], ["Mouse · new cleanup", 0.06]];

const bars = (list, max, unit, dp) => `<ul class="bars">${list.map(([k, v]) => `<li><span class="b-k">${k}</span><span class="b-t"><i style="width:${Math.max(0.6, v / max * 100).toFixed(2)}%"></i></span><span class="b-v">${v.toFixed(dp)}${unit}</span></li>`).join("")}</ul>`;

export function renderHome(view, { signedIn, start, demo = false }) {
  document.body.classList.add("home-open");
  view.innerHTML = `
  <div class="hm">
    <section class="hm-hero" aria-label="majja3d">
      <canvas class="hm-bg" aria-hidden="true"></canvas>
      <canvas class="hm-fluid" aria-hidden="true"></canvas>
      <h1 class="hm-word" aria-label="majja3d">${[..."MAJJA3D"].map((c, i) => `<span style="--i:${i}">${c}</span>`).join("")}</h1>
      <canvas class="hm-fg" aria-hidden="true"></canvas>
      <div class="hud" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="hm-top">
        <a class="hm-mark" href="#/home" aria-label="majja3d home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 2.5l8.5 4.9v9.2L12 21.5l-8.5-4.9V7.4z"/><path d="M12 12l8.5-4.6M12 12L3.5 7.4M12 12v9.5"/></svg></a>
        <p class="hm-sm">majja3d<br>video to 3D</p>
        <p class="hm-sm hm-mid">Alpha-aware Gaussian splatting<br>from a 30-second phone video.</p>
        <button class="btn hm-cta" data-start>${signedIn ? "Your scans" : "Start a scan"}</button>
      </div>
      <div class="reticle" aria-hidden="true"><span class="rt-x"></span><span class="rt-l">Contact<br><b class="rt-c">—</b></span></div>
      <p class="hm-sm hm-bl">(Scroll)</p>
      <p class="hm-sm hm-bm" aria-hidden="true"><span class="ro">Ink · <b id="roInk">standby</b></span><span class="ro">X <b id="roX">0000</b> Y <b id="roY">0000</b></span></p>
      <p class="hm-sm hm-br">/01</p>
    </section>

    <section class="hm-sec">
      <div class="hm-head"><p class="hm-sm hm-idx">/02</p><h2 class="hm-h2">Pipeline</h2></div>
      <section class="panel">
        <div class="p-hd"><h3>Ten stages</h3><span class="p-tag">≈ 35 min on a cloud GPU</span></div>
        <ol class="steps">${STEPS.map(([a, b], i) => `<li><span class="s-n">${String(i + 1).padStart(2, "0")}</span><span class="s-t">${a}</span><span class="s-d">${b}</span></li>`).join("")}</ol>
      </section>
    </section>

    <section class="hm-sec">
      <div class="hm-head"><p class="hm-sm hm-idx">/03</p><h2 class="hm-h2">Measured</h2></div>
      <div class="hm-two">
        <section class="panel">
          <div class="p-hd"><h3>Fidelity · core PSNR</h3><span class="p-tag">dB, higher is sharper</span></div>
          ${bars(PSNR, 35, " dB", 2)}
        </section>
        <section class="panel">
          <div class="p-hd"><h3>Cleanup · subject removed</h3><span class="p-tag">% of mass, lower is better</span></div>
          ${bars(CLEAN, 50, " %", 2)}
        </section>
      </div>
      <section class="panel hm-strip">
        <dl class="rows four"><div><dt>Versions per scan</dt><dd>3</dd></div><div><dt>Alpha clean · alpha · RGB</dt><dd>Compare</dd></div><div><dt>GPU cost</dt><dd>₹0</dd></div><div><dt>Who can see it</dt><dd>Only you</dd></div></dl>
      </section>
    </section>

    <section class="hm-sec hm-end">
      <p class="hm-sm hm-idx">/04</p>
      <h2 class="hm-big">Got something<br>to scan?</h2>
      <div class="hm-endrow"><button class="btn primary big" data-start>${signedIn ? "Open your scans" : demo ? "Try the demo" : "Sign in with Google"}</button>
      <a class="hm-sm hm-link" href="https://github.com/Dan-droid-A-113/MP4-4DGS" target="_blank" rel="noopener">Source on GitHub</a></div>
      <div class="hm-foot"><p class="hm-sm">majja3d · H R Dhanush</p><p class="hm-sm">CorridorKey matting + 3DGS</p><p class="hm-sm hm-r">${new Date().getFullYear()}</p></div>
    </section>
  </div>`;
  view.querySelectorAll("[data-start]").forEach(b => b.onclick = start);

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hero = view.querySelector(".hm-hero"), word = view.querySelector(".hm-word");
  let alive = true;
  const fit = () => { if (!alive) return; word.style.fontSize = ""; const w = word.scrollWidth, avail = hero.clientWidth * .94; if (w > avail) word.style.fontSize = parseFloat(getComputedStyle(word).fontSize) * avail / w + "px"; };
  document.fonts && document.fonts.ready.then(fit); fit();

  // picture placement: cover on wide screens; on tall screens zoom out around the gap between the fingertips so both hands show
  const IMG = { w: 735, h: 490 }, REAL_TIP = [0.503, 0.495], DOT_TIP = [0.4585, 0.535];
  const art = asciiHands(view.querySelector(".hm-bg"), view.querySelector(".hm-fg"), { still });
  const ret = view.querySelector(".reticle"), retC = view.querySelector(".rt-c");
  let rect = { x: 0, y: 0, w: 1, h: 1 };
  const place = () => {
    const W = hero.clientWidth, Hh = hero.clientHeight;
    if (W / Hh >= 1.15) { const sc = Math.max(W / IMG.w, Hh / IMG.h); rect = { w: IMG.w * sc, h: IMG.h * sc }; rect.x = (W - rect.w) / 2; rect.y = (Hh - rect.h) / 2; }
    else { rect = { w: W * 2.3 }; rect.h = rect.w * IMG.h / IMG.w; rect.x = W * .5 - .48 * rect.w; rect.y = Hh * .44 - .515 * rect.h; }
    art.place(rect);
    const cx = rect.x + (REAL_TIP[0] + DOT_TIP[0]) / 2 * rect.w, cy = rect.y + (REAL_TIP[1] + DOT_TIP[1]) / 2 * rect.h;
    ret.style.left = cx + "px"; ret.style.top = cy + "px";
    retC.textContent = `${String(Math.round(cx)).padStart(4, "0")} · ${String(Math.round(cy)).padStart(4, "0")}`;
  };
  const onResize = () => { place(); fit(); };
  addEventListener("resize", onResize); place();

  // 3D: each hand turns a little toward the pointer (or the phone's tilt), pivoting where it leaves the picture,
  // the real hand more than the dotted one, so they sit at different depths
  const bgC = view.querySelector(".hm-bg"), fgC = view.querySelector(".hm-fg");
  const tilt = { x: 0, y: 0, tx: 0, ty: 0, lastInput: -1e9, raf: 0 };
  const pivots = () => {
    bgC.style.transformOrigin = `${rect.x}px ${rect.y + 0.42 * rect.h}px`;              // dotted hand: its wrist at the picture's left edge
    fgC.style.transformOrigin = `${rect.x + rect.w}px ${rect.y + 0.40 * rect.h}px`;     // real hand: its arm at the right edge
  };
  const aim = (nx, ny) => { tilt.tx = Math.max(-1, Math.min(1, nx)); tilt.ty = Math.max(-1, Math.min(1, ny)); tilt.lastInput = performance.now(); };
  const onTiltMove = e => { const r = hero.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom) return;
    aim((e.clientX - r.left) / r.width * 2 - 1, (e.clientY - r.top) / r.height * 2 - 1); };
  const onOrient = e => { if (e.gamma == null) return; aim(e.gamma / 30, (e.beta - 45) / 30); };
  const tiltLoop = now => {
    if (!alive) return; tilt.raf = requestAnimationFrame(tiltLoop);
    if (now - tilt.lastInput > 2500) { tilt.tx = Math.sin(now / 2600) * 0.45; tilt.ty = Math.sin(now / 3700) * 0.3; }   // idle: a slow drift
    tilt.x += (tilt.tx - tilt.x) * 0.07; tilt.y += (tilt.ty - tilt.y) * 0.07;
    const k = innerWidth < 720 ? 0.7 : 1;
    fgC.style.transform = `perspective(900px) rotateY(${(-tilt.x * 14 * k).toFixed(2)}deg) rotateX(${(tilt.y * 9 * k).toFixed(2)}deg) translate3d(${(tilt.x * 10).toFixed(1)}px, ${(tilt.y * 6).toFixed(1)}px, 0)`;
    bgC.style.transform = `perspective(900px) rotateY(${(-tilt.x * 9 * k).toFixed(2)}deg) rotateX(${(tilt.y * 6 * k).toFixed(2)}deg) translate3d(${(tilt.x * 4).toFixed(1)}px, ${(tilt.y * 3).toFixed(1)}px, 0)`;
  };
  if (!still) {
    pivots(); addEventListener("resize", pivots);
    addEventListener("pointermove", onTiltMove, { passive: true }); addEventListener("deviceorientation", onOrient);
    tilt.raf = requestAnimationFrame(tiltLoop);
  }

  // fluid: blue ink that your pointer stirs, and a thin current flowing from the real fingertip to the dotted one
  let fluid = null, raf = 0, visible = true, last = performance.now(), ptr = null, io = null;
  const cv = view.querySelector(".hm-fluid"), roX = view.querySelector("#roX"), roY = view.querySelector("#roY"), roInk = view.querySelector("#roInk");
  if (!still) { try { fluid = startFluid(cv, { gain: 1.35 }); } catch (e) { console.warn("fluid off:", e); fluid = null; } }
  roInk.textContent = fluid ? "follows pointer" : still ? "paused" : "off";
  if (fluid) {
    const loop = now => {
      if (!alive) return; raf = requestAnimationFrame(loop);
      if (!visible) { last = now; return; }
      const dt = (now - last) / 1000; last = now;
      fluid.frame(dt);
    };
    raf = requestAnimationFrame(loop);
    io = new IntersectionObserver(es => { visible = es[0].isIntersecting; }); io.observe(hero);
  }
  const onMove = e => {
    const r = hero.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom) { ptr = null; return; }
    roX.textContent = String(Math.round(e.clientX - r.left)).padStart(4, "0"); roY.textContent = String(Math.round(e.clientY - r.top)).padStart(4, "0");
    if (!fluid) return;
    const x = (e.clientX - r.left) / r.width, y = 1 - (e.clientY - r.top) / r.height;
    if (ptr) { const vx = (x - ptr[0]) * 3000, vy = (y - ptr[1]) * 3000; if (Math.abs(vx) + Math.abs(vy) > 1) fluid.splat(x, y, vx, vy, 0.045); }   // ink comes only from the pointer
    ptr = [x, y];
  };
  const onDown = e => { if (!fluid || e.target.closest("a,button")) return; const r = hero.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width, y = 1 - (e.clientY - r.top) / r.height;
    for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; fluid.splat(x, y, Math.cos(a) * 60, Math.sin(a) * 60, 0.08); } };
  addEventListener("pointermove", onMove, { passive: true }); hero.addEventListener("pointerdown", onDown);
  const stop = () => { cancelAnimationFrame(raf); io && io.disconnect(); fluid && fluid.destroy(); removeEventListener("pointermove", onMove); cancelAnimationFrame(tilt.raf); removeEventListener("pointermove", onTiltMove); removeEventListener("deviceorientation", onOrient); removeEventListener("resize", pivots); };
  return () => { alive = false; stop(); art.destroy(); removeEventListener("resize", onResize); document.body.classList.remove("home-open"); };
}
