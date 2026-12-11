// Text-character pictures: the landing page hands, and the 3D viewer's ASCII mode.
export const RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
const STOPS = [[2, 5, 11], [14, 40, 98], [58, 118, 214], [150, 205, 255], [232, 246, 255]];   // the phosphor ramp in DESIGN.md
const VOID = "#02050b", FONT = "VT323, ui-monospace, monospace";

export const glyph = t => RAMP[Math.max(0, Math.min(RAMP.length - 1, Math.round(t * (RAMP.length - 1))))];
export function phosphor(t) {
  t = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(t)), f = t - i, a = STOPS[i], b = STOPS[i + 1];
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)})`;
}
const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
const sampler = () => { const c = document.createElement("canvas"); return [c, c.getContext("2d", { willReadFrequently: true })]; };
// the left hand: typed from assets/left_hand.jpg (a hand of tiny characters with stars and constellation lines)
// character cells packed tight: one glyph's advance wide, a little under the font size tall
export function cellSize(W) {
  const fs = Math.max(9, Math.round(W / 110)), m = document.createElement("canvas").getContext("2d");
  m.font = `${fs}px ${FONT}`;
  return [Math.max(4, m.measureText("M").width), Math.round(fs * 0.82), fs];
}

/* Landing: both hands typed out in characters. Cells inside the real hand go on a second canvas above the wordmark,
   so the hand still sits in front of the text. A few cells flicker, like a live terminal, unless motion is reduced. */
export function asciiHands(bgCanvas, fgCanvas, { still = false } = {}) {
  let src = null, mask = null, left = null, stars = [], rect = null, G = null, timer = 0, dead = false, lit = [];
  const [sc, sx] = sampler();
  Promise.all([loadImg("assets/bg.jpg"), loadImg("assets/hand_phos.png"), loadImg("assets/left_hand.jpg"), fetch("assets/left_stars.json").then(r => r.json()).catch(() => []), document.fonts ? document.fonts.load(`20px ${FONT}`).catch(() => 0) : 0])
    .then(([a, b, c, d]) => { src = a; mask = b; left = c; stars = d; draw(); }).catch(e => console.warn("ascii hands:", e));

  const grab = (img, cols, rows, cw, ch, solid, filter = "none") => {
    sc.width = cols; sc.height = rows; sx.clearRect(0, 0, cols, rows); sx.filter = filter;
    if (solid) { sx.fillStyle = "#000"; sx.fillRect(0, 0, cols, rows); }
    sx.imageSmoothingQuality = "high"; sx.drawImage(img, rect.x / cw, rect.y / ch, rect.w / cw, rect.h / ch);
    return sx.getImageData(0, 0, cols, rows).data;
  };
  function draw() {
    if (dead || !src || !rect) return;
    const W = bgCanvas.clientWidth, H = bgCanvas.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    const [cw, ch, fs] = cellSize(W), cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
    const L = grab(src, cols, rows, cw, ch, true), M = grab(mask, cols, rows, cw, ch, false);
    const Lb = grab(src, cols, rows, cw, ch, true, "blur(1.5px)");
    const Ll = grab(left, cols, rows, cw, ch, true);
    G = { cols, cw, ch, fs, t: new Float32Array(cols * rows), fg: new Uint8Array(cols * rows) };
    const lum = new Float32Array(cols * rows);
    const Y = (D, i) => (0.2126 * D[i * 4] + 0.7152 * D[i * 4 + 1] + 0.0722 * D[i * 4 + 2]) / 255;
    for (let i = 0; i < lum.length; i++) lum[i] = Y(L, i);
    const inside = i => { const x = (i % cols + 0.5) * cw, y = (Math.floor(i / cols) + 0.5) * ch; return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h; };
    const sorted = Float32Array.from(lum.filter((_, i) => inside(i))).sort(), q = f => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] || 0;
    // left hand: its own range; stars are cells much brighter than their surroundings
    const lv = []; for (let i = 0; i < lum.length; i++) { const v = Y(Ll, i); if (v > 0.03) lv.push(v); }
    lv.sort((a, b) => a - b);
    const llo = lv[Math.floor(lv.length * 0.45)] || 0, lhi = Math.max(llo + 0.05, lv[Math.floor(lv.length * 0.97)] || 1);   // drop the faint background texture
    // the real hand gets its own range and a little sharpening, so its shaded side keeps detail instead of going black
    const fgv = []; for (let i = 0; i < lum.length; i++) if (M[i * 4 + 3] > 128) fgv.push(lum[i] + 0.9 * (lum[i] - Y(Lb, i)));
    fgv.sort((a, b) => a - b);
    const flo = fgv[Math.floor(fgv.length * 0.02)] || 0, fhi = Math.max(flo + 0.05, fgv[Math.floor(fgv.length * 0.99)] || 1);
    for (let i = 0; i < lum.length; i++) {
      G.fg[i] = M[i * 4 + 3] > 128 ? 1 : 0;
      if (G.fg[i]) { const v = (lum[i] + 0.9 * (lum[i] - Y(Lb, i)) - flo) / (fhi - flo); G.t[i] = 0.2 + 0.8 * Math.pow(Math.max(0, Math.min(1, v)), 0.8); continue; }
      if (((i % cols + 0.5) * cw - rect.x) / rect.w > 0.495) { G.t[i] = 0; continue; }   // the real hand lives only on the front layer, so it can move on its own
      const v = Y(Ll, i);
      const n = Math.max(0, Math.min(1, (v - llo) / (lhi - llo)));
      const t = !inside(i) ? 0 : Math.pow(n, 0.95);          // dim inside, bright outline, like the picture
      G.t[i] = t < 0.07 ? 0 : t;
    }
    for (const cv of [bgCanvas, fgCanvas]) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    G.b = bgCanvas.getContext("2d"); G.f = fgCanvas.getContext("2d");
    for (const x of [G.b, G.f]) { x.setTransform(dpr, 0, 0, dpr, 0, 0); x.font = `${fs}px ${FONT}`; x.textBaseline = "top"; }
    G.b.fillStyle = VOID; G.b.fillRect(0, 0, W, H); G.f.clearRect(0, 0, W, H);
    for (let i = 0; i < G.t.length; i++) cell(i, 0, false);
    lit = [];
    G.under = [];                                       // cells around each star, repainted before each twinkle so glows don't pile up
    for (const [sx0, sy0] of stars) {
      const cx = Math.floor((rect.x + sx0 * rect.w) / cw), cy = Math.floor((rect.y + sy0 * rect.h) / ch);
      for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 3; x <= cx + 3; x++) if (x >= 0 && y >= 0 && x < cols && y < rows) G.under.push(y * cols + x);
    }
    drawStars();
  }
  // the stars of assets/left_stars.json (found in the picture), one glowing glyph each, twinkling a little
  function drawStars() {
    const c = G.b; c.save(); c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = "#f2faff"; c.shadowColor = "rgba(150,205,255,.95)";
    for (const [sx0, sy0, big] of stars) {
      const f = Math.round(G.fs * (big === 2 ? 3.4 : 1.9) * (still ? 1 : 0.85 + 0.3 * Math.random()));
      c.font = `${f}px ${FONT}`; c.shadowBlur = big === 2 ? 18 : 8;
      c.fillText(big === 2 ? "*" : "+", rect.x + sx0 * rect.w, rect.y + sy0 * rect.h);
    }
    c.restore();
  }
  function cell(i, jit, wipe) {
    const t = Math.max(0, Math.min(1, G.t[i] + jit)), x = (i % G.cols) * G.cw, y = Math.floor(i / G.cols) * G.ch, fg = G.fg[i];
    const c = fg ? G.f : G.b;
    if (fg || wipe) { c.fillStyle = VOID; c.fillRect(x, y, G.cw, G.ch); }   // hand cells are solid so the wordmark stays behind
    if (t < 0.035) return;
    c.fillStyle = phosphor(0.35 + 0.65 * t);
    c.fillText(glyph(t), x, y - (G.fs - G.ch) / 2);
  }
  if (!still) timer = setInterval(() => {
    if (!G || document.hidden) return;
    for (const i of lit) cell(i, 0, true);
    for (const i of G.under) cell(i, 0, true);
    drawStars();
    lit = [];
    const n = Math.max(8, Math.round(G.t.length * 0.003));
    for (let k = 0; k < n; k++) { const i = (Math.random() * G.t.length) | 0; if (G.t[i] > 0.08) { lit.push(i); cell(i, (Math.random() - 0.4) * 0.25, true); } }
  }, 110);
  return { place(r) { rect = r; draw(); }, destroy() { dead = true; clearInterval(timer); } };
}

/* 3D viewer: redraw what the WebGL canvas shows as coloured characters on an overlay canvas. */
export function asciiOverlay(glCanvas, ov) {
  const [sc, sx] = sampler();
  return function render(bg) {
    const W = glCanvas.clientWidth, H = glCanvas.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    const [cw, ch, fs] = cellSize(W), cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
    sc.width = cols; sc.height = rows; sx.imageSmoothingQuality = "high"; sx.drawImage(glCanvas, 0, 0, cols, rows);
    const d = sx.getImageData(0, 0, cols, rows).data;
    if (ov.width !== Math.round(W * dpr) || ov.height !== Math.round(H * dpr)) { ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr); }
    const c = ov.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const B = bg.map(v => v * 255), bl = (0.2126 * B[0] + 0.7152 * B[1] + 0.0722 * B[2]) / 255;
    c.fillStyle = `rgb(${B.join(",")})`; c.fillRect(0, 0, W, H);
    c.font = `${fs}px ${FONT}`; c.textBaseline = "top";
    for (let i = 0; i < cols * rows; i++) {
      const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const t = Math.min(1, Math.abs(l - bl) * 1.6); if (t < 0.04) continue;
      const k = bl < 0.5 ? 1 / Math.max(0.35, Math.max(r, g, b) / 255) : 1;     // on dark backgrounds, lift dim colours so the characters read
      c.fillStyle = `rgb(${Math.min(255, r * k) | 0},${Math.min(255, g * k) | 0},${Math.min(255, b * k) | 0})`;
      c.fillText(glyph(t), (i % cols) * cw, Math.floor(i / cols) * ch - (fs - ch) / 2);
    }
  };
}
