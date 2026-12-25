// Everything heavy about a scan happens here, off the page: the download, the PLY decoding, the depth sort and "what is in front of the camera".
// A scan is shown while it loads: every batch of splats is sent to the page as soon as it is decoded. Trainers write splats in no spatial
// order, so the first tenth of the file is already the whole scene, only thinner.
// in:  {url} | {sort: mv, round} | {near: mv} | {pick: mv, x, y, id}      out: {head} {stats} {rows} {idx} {near} {progress} {done} {picked} {error}
const TSIZE = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
const READ = { char: "getInt8", int8: "getInt8", uchar: "getUint8", uint8: "getUint8", short: "getInt16", int16: "getInt16", ushort: "getUint16", uint16: "getUint16", int: "getInt32", int32: "getInt32", uint: "getUint32", uint32: "getUint32", float: "getFloat32", float32: "getFloat32", double: "getFloat64", float64: "getFloat64" };
const TEXW = 1024 * 3, C0 = 0.28209479177387814, FIRST = 6000, BATCH = 16384;
let n = 0, keep = 0, pos = null, al = null;                 // splats in the file, splats decoded so far, their places and opacities (0..255)

/* ---------------- the file ---------------- */
function readHead(u8, len) {
  const head = new TextDecoder("latin1").decode(u8.subarray(0, Math.min(len, 1 << 16)));
  if (len >= 3 && head.slice(0, 3) !== "ply") throw new Error("Not a PLY file");
  const he = head.indexOf("end_header"); if (he < 0 || len < he + 12) { if (len >= 1 << 16) throw new Error("Not a PLY file"); return null; }
  let off = he + 10; if (u8[off] === 13) off++; if (u8[off] === 10) off++;
  if (!/binary_little_endian/.test(head.slice(0, he))) throw new Error("Only binary little-endian PLY files are supported");
  let cnt = 0, inV = false; const props = [];
  for (const L of head.slice(0, he).split(/\r?\n/)) { const w = L.trim().split(/\s+/); if (w[0] === "element") { inV = w[1] === "vertex"; if (inV) cnt = +w[2]; else if (cnt) break; } else if (w[0] === "property" && inV) { if (w[1] === "list") throw new Error("Unsupported PLY"); props.push({ type: w[1], name: w[2] }); } }
  let stride = 0; for (const p of props) { p.off = stride; p.sz = TSIZE[p.type]; if (!p.sz) throw new Error("Unknown type " + p.type); stride += p.sz; }
  const at = nm => props.findIndex(p => p.name === nm);
  if (at("x") < 0 || at("y") < 0 || at("z") < 0) throw new Error("PLY has no x/y/z");
  if (!cnt) throw new Error("The scan is empty");
  return { off, cnt, props, stride, at };
}

async function load(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(`Could not load the scan (HTTP ${r.status}).`);
  const total = +r.headers.get("Content-Length") || 0, rd = r.body.getReader();
  let H = null, pre = new Uint8Array(0), body = null, got = 0, all = 0, told = 0, enc = null;
  for (;;) {
    const { done, value } = await rd.read();
    if (value) {
      all += value.length; let v = value;
      if (!H) {
        const j = new Uint8Array(pre.length + v.length); j.set(pre); j.set(v, pre.length); pre = j; H = readHead(pre, pre.length);
        if (H) {
          body = new Uint8Array(H.cnt * H.stride); enc = encoder(H, body); v = pre.subarray(H.off); pre = null;
        }
      }
      if (H) { const k = Math.min(v.length, body.length - got); body.set(k === v.length ? v : v.subarray(0, k), got); got += k; }
      const now = performance.now(); if (now - told > 60) { told = now; postMessage({ progress: total ? Math.min(1, all / total) : null, got: all }); }
    }
    if (H) enc.upTo(Math.floor(got / H.stride), done || got === body.length);
    if (done) break;
  }
  if (!H) throw new Error("Not a PLY file");
  if (got < body.length) throw new Error("File is truncated");
  postMessage({ done: true, progress: 1, got: all });
}

/* PLY records -> the texture rows the renderer reads. 12 words a splat: place, covariance, colour, colour band 1; bands 2 and 3 in a second texture. */
function encoder(H, body) {
  const np = H.props.length, plain = H.props.every(p => p.type === "float" || p.type === "float32");
  n = H.cnt; keep = 0; pos = new Float32Array(n * 3); al = new Uint8Array(n);
  const F = plain ? new Float32Array(body.buffer) : new Float32Array(n * np), dv = plain ? null : new DataView(body.buffer);
  const a = H.at, X = a("x"), Y = a("y"), Z = a("z"), S = a("scale_0"), S1 = a("scale_1"), S2 = a("scale_2"), Q = a("rot_0"), Q1 = a("rot_1"), Q2 = a("rot_2"), Q3 = a("rot_3"), O = a("opacity");
  const D = a("f_dc_0"), D1 = a("f_dc_1"), D2 = a("f_dc_2"), G = a("red"), G1 = a("green"), G2 = a("blue"), splat = S >= 0 && Q >= 0;
  const nr = H.props.filter(p => p.name.startsWith("f_rest_")).length / 3;
  const lo = nr >= 3 ? [0, 1, 2].flatMap(c => [0, 1, 2].map(k => a("f_rest_" + (c * nr + k)))) : null;
  const hi = nr >= 8 ? [0, 1, 2].flatMap(c => Array.from({ length: 12 }, (_, k) => 3 + k < nr ? a("f_rest_" + (c * nr + 3 + k)) : -1)) : null;
  const rows = Math.ceil(n / 1024), tex = new Uint32Array(TEXW * rows * 4), tf = new Float32Array(tex.buffer), hb = hi ? new Int8Array(TEXW * rows * 16) : null, h = new Int32Array(9);
  let next = 0, sent = 0, conv = 0, shR = 0, hiR = 0, statAt = 0;
  postMessage({ head: { n, rows, hi: !!hb, hasSH: D >= 0 } });
  // how far the colour numbers reach, without the odd outlier: sets the scale they are squeezed with
  const reach = (cols, m, take) => { if (!cols) return 0; const v = [], st = Math.max(1, Math.floor(m / take)); for (let i = 0; i < m; i += st) for (const c of cols) if (c >= 0) { const x = Math.abs(F[i * np + c]); if (x < Infinity) v.push(x); } const f = Float32Array.from(v).sort(); return f[Math.floor(f.length * 0.995)] || 0; };
  const cl = v => v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
  function encode(i0, i1) {
    for (let i = i0; i < i1; i++) {
      const o = i * np, x = F[o + X], y = F[o + Y], z = F[o + Z]; if (!(isFinite(x) && isFinite(y) && isFinite(z))) continue;
      let s0 = 0.01, s1 = 0.01, s2 = 0.01, w = 1, qx = 0, qy = 0, qz = 0;
      if (splat) { s0 = Math.exp(F[o + S]); s1 = Math.exp(F[o + S1]); s2 = Math.exp(F[o + S2]); w = F[o + Q]; qx = F[o + Q1]; qy = F[o + Q2]; qz = F[o + Q3]; const l = Math.sqrt(w * w + qx * qx + qy * qy + qz * qz) || 1; w /= l; qx /= l; qy /= l; qz /= l; if (!isFinite(s0 + s1 + s2)) continue; }
      const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - w * qz), r02 = 2 * (qx * qz + w * qy), r10 = 2 * (qx * qy + w * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - w * qx), r20 = 2 * (qx * qz - w * qy), r21 = 2 * (qy * qz + w * qx), r22 = 1 - 2 * (qx * qx + qy * qy);
      const a0 = s0 * s0, a1 = s1 * s1, a2 = s2 * s2, b = ((keep >> 10) * TEXW + (keep & 1023) * 3) * 4;
      tf[b] = x; tf[b + 1] = y; tf[b + 2] = z;
      tf[b + 3] = r00 * r00 * a0 + r01 * r01 * a1 + r02 * r02 * a2; tf[b + 4] = r00 * r10 * a0 + r01 * r11 * a1 + r02 * r12 * a2; tf[b + 5] = r00 * r20 * a0 + r01 * r21 * a1 + r02 * r22 * a2;
      tf[b + 6] = r10 * r10 * a0 + r11 * r11 * a1 + r12 * r12 * a2; tf[b + 7] = r10 * r20 * a0 + r11 * r21 * a1 + r12 * r22 * a2; tf[b + 8] = r20 * r20 * a0 + r21 * r21 * a1 + r22 * r22 * a2;
      const A = O >= 0 ? cl(1 / (1 + Math.exp(-F[o + O]))) : 255;
      const R = D >= 0 ? cl(0.5 + C0 * F[o + D]) : G >= 0 ? F[o + G] & 255 : 204, V = D >= 0 ? cl(0.5 + C0 * F[o + D1]) : G >= 0 ? F[o + G1] & 255 : 204, B = D >= 0 ? cl(0.5 + C0 * F[o + D2]) : G >= 0 ? F[o + G2] & 255 : 204;
      tex[b + 9] = (R | (V << 8) | (B << 16) | (A << 24)) >>> 0;
      if (shR) {
        for (let k = 0; k < 9; k++) { const q = (F[o + lo[k]] || 0) / shR; h[k] = Math.round((q > 1 ? 1 : q < -1 ? -1 : q) * 63) + 64; }
        tex[b + 10] = (h[0] | (h[1] << 7) | (h[2] << 14) | (h[3] << 21) | ((h[4] & 15) << 28)) >>> 0;
        tex[b + 11] = ((h[4] >> 4) | (h[5] << 3) | (h[6] << 10) | (h[7] << 17) | (h[8] << 24)) >>> 0;
      }
      if (hiR) for (let k = 0; k < 36; k++) if (hi[k] >= 0) { const q = (F[o + hi[k]] || 0) / hiR; hb[b * 4 + k] = Math.round((q > 1 ? 1 : q < -1 ? -1 : q) * 127); }
      const p = keep * 3; pos[p] = x; pos[p + 1] = y; pos[p + 2] = z; al[keep] = A; keep++;
    }
  }
  const send = from => {
    const r0 = from >> 10, r1 = Math.ceil(keep / 1024); if (r1 <= r0) return;
    const t = tex.slice(r0 * TEXW * 4, r1 * TEXW * 4), g = hb && hiR ? new Uint32Array(hb.buffer.slice(r0 * TEXW * 16, r1 * TEXW * 16)) : null;
    postMessage({ rows: { from: r0, count: r1 - r0, tex: t, hi: g, shR, hiR, avail: keep } }, g ? [t.buffer, g.buffer] : [t.buffer]);
  };
  return {
    upTo(have, last) {
      if (dv) for (; conv < have; conv++) for (let k = 0; k < np; k++) { const p = H.props[k]; F[conv * np + k] = dv[READ[p.type]](conv * H.stride + p.off, true); }
      if (next >= n || have <= next) return;
      if (!last && have - next < (next ? BATCH : FIRST) && !(next && have - next >= 2048 && performance.now() - sent > 300)) return;   // a slow line gets smaller steps
      sent = performance.now();
      if (!next) { shR = 1.1 * reach(lo, have, 20000); hiR = 1.1 * reach(hi, have, 5000); }     // from the first splats: the rest is still on its way
      const from = keep; encode(next, have); next = have;
      if (last && next === n) {                             // the whole file is here: was the guess right?
        const s = reach(lo, n, 20000), g = reach(hi, n, 5000);
        if ((shR && (s > 1.25 * shR || s < 0.4 * shR)) || (hiR && (g > 1.25 * hiR || g < 0.4 * hiR))) { shR = s; hiR = g; keep = 0; encode(0, n); send(0); stats(true); return; }
      }
      send(from);
      if (last && next === n) stats(true); else if (keep >= statAt) { statAt = keep * 2; stats(false); }
    },
  };
}

/* ---------------- the scan's middle, its size, and which way a standing person leans ---------------- */
function stats(final) {
  const st = Math.max(1, Math.floor(keep / 20000)), m = Math.ceil(keep / st), col = k => { const v = new Float32Array(m); for (let i = 0, j = 0; i < keep; i += st) v[j++] = pos[i * 3 + k]; return v.sort()[m >> 1] || 0; };
  const c = [col(0), col(1), col(2)], ds = new Float32Array(m);
  for (let i = 0, j = 0; i < keep; i += st) ds[j++] = Math.hypot(pos[i * 3] - c[0], pos[i * 3 + 1] - c[1], pos[i * 3 + 2] - c[2]);
  ds.sort(); const radius = Math.max(1e-6, (ds[Math.floor(m * 0.9)] || 1) * 1.4);
  postMessage({ stats: { center: c, radius, axis: longAxis(c, radius, st), final } });
}
// Scans made before the upright step (cloud/orient.py) lean as far as the phone was tilted. When such a cut-out is long and thin and already
// close to vertical it is a standing person: returns the direction of the body, or null for anything else, which is left alone.
function longAxis(mid, radius, st) {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], c = [0, 0, 0], pts = [];
  for (let i = 0; i < keep; i += st) { const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]; if (Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]) < radius) { pts.push(p); for (let k = 0; k < 3; k++) c[k] += p[k]; } }
  if (pts.length < 500) return null;
  for (let k = 0; k < 3; k++) c[k] /= pts.length;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; for (const p of pts) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += (p[i] - c[i]) * (p[j] - c[j]) / pts.length;
  const longest = M => { let v = [0.3, 0.9, 0.2]; for (let t = 0; t < 200; t++) { v = M.map(r => dot(r, v)); const l = Math.hypot(...v) || 1; v = v.map(x => x / l); } return [v, dot(v, M.map(r => dot(r, v)))]; };
  let [v, a] = longest(C); const b = longest(C.map((r, i) => r.map((x, j) => x - a * v[i] * v[j])))[1];
  if (v[1] < 0) v = v.map(x => -x);
  return a > 8 * b && v[1] > 0.82 ? v : null;               // 0.82: within 35 degrees of vertical
}

/* ---------------- depth: back-to-front counting sort, and the distance to what the camera looks at ---------------- */
const K = 65536, cnt = new Uint32Array(K + 1); let dep = new Float32Array(0), key = new Uint16Array(0);
// round: by distance from the eye instead of depth. That order does not change when the camera only turns, so looking round never waits for a sort.
function sort(m, round) {
  if (!keep) return;
  if (dep.length < keep) { dep = new Float32Array(n); key = new Uint16Array(n); }
  const a = m[2], b = m[6], c = m[10], d = m[14]; let mn = Infinity, mx = -Infinity;
  if (round) {
    const s2 = a * a + b * b + c * c, s = Math.sqrt(s2), at = k => -(m[k * 4] * m[12] + m[k * 4 + 1] * m[13] + m[k * 4 + 2] * m[14]) / s2, X = at(0), Y = at(1), Z = at(2);
    for (let i = 0, p = 0; i < keep; i++, p += 3) { const x = pos[p] - X, y = pos[p + 1] - Y, w = pos[p + 2] - Z, z = -s * Math.sqrt(x * x + y * y + w * w); dep[i] = z; if (z < mn) mn = z; if (z > mx) mx = z; }
  } else for (let i = 0, p = 0; i < keep; i++, p += 3) { const z = a * pos[p] + b * pos[p + 1] + c * pos[p + 2] + d; dep[i] = z; if (z < mn) mn = z; if (z > mx) mx = z; }
  if (mx > 0.05) mx = 0.05; if (mn >= mx) mn = mx - 1;       // everything behind the camera shares the last key: all the precision goes to what is seen
  cnt.fill(0); const sc = (K - 1) / (mx - mn);
  for (let i = 0; i < keep; i++) { const z = dep[i], k = z >= mx ? K - 1 : ((z - mn) * sc) | 0; key[i] = k; cnt[k + 1]++; }
  for (let k = 0; k < K; k++) cnt[k + 1] += cnt[k];
  const idx = new Uint32Array(keep); for (let i = 0; i < keep; i++) idx[cnt[key[i]]++] = i;
  postMessage({ idx }, [idx.buffer]); if (!round) near(m);
}
const near = m => postMessage({ near: keep ? depthAt(m, 0, 0, 0.18, Math.max(1, Math.floor(keep / 60000))) : null });
// distance to the nearest solid surface inside a cone round one direction (x, y: slopes from the middle of the picture), or null
function depthAt(m, x, y, r, st) {
  const v = [];
  for (let i = 0; i < keep; i += st) {
    if (al[i] < 90) continue; const p = i * 3, X = pos[p], Y = pos[p + 1], Z = pos[p + 2], t = -(m[2] * X + m[6] * Y + m[10] * Z + m[14]); if (t < 0.03) continue;
    const dx = (m[0] * X + m[4] * Y + m[8] * Z + m[12]) / t - x, dy = (m[1] * X + m[5] * Y + m[9] * Z + m[13]) / t - y; if (dx * dx + dy * dy < r * r) v.push(t);
  }
  return v.length < 6 ? null : Float32Array.from(v).sort()[Math.floor(v.length * 0.12)];   // the front, past the odd floater
}

onmessage = e => {
  const d = e.data;
  if (d.url) load(d.url).catch(x => postMessage({ error: x.message || String(x) }));
  else if (d.sort) sort(d.sort, d.round);
  else if (d.near) near(d.near);
  else if (d.pick) postMessage({ picked: d.id, depth: keep ? depthAt(d.pick, d.x, d.y, 0.02, 1) ?? depthAt(d.pick, d.x, d.y, 0.06, 1) : null });
};
