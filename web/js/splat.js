// WebGL2 Gaussian-splat renderer (moved from ui/majja3d/viewer.html): PLY parsing, depth sort worker, instanced quads.
// Exports: M4, parsePly(arrayBuffer), Splats(canvas)
/* ---------------- small matrix helpers (column-major, OpenGL style) ---------------- */
const M4 = {
  ident: () => new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]),
  mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k*4+r] * b[c*4+k]; o[c*4+r] = s; } return o; },
  persp(fovy, asp, n, f) { const t = 1 / Math.tan(fovy / 2); return new Float32Array([t/asp,0,0,0, 0,t,0,0, 0,0,(f+n)/(n-f),-1, 0,0,2*f*n/(n-f),0]); },
  trans(x, y, z) { const m = M4.ident(); m[12] = x; m[13] = y; m[14] = z; return m; },
  scale(s) { const m = M4.ident(); m[0] = m[5] = m[10] = s; return m; },
  rotY(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]); },
  rotX180() { return new Float32Array([1,0,0,0, 0,-1,0,0, 0,0,-1,0, 0,0,0,1]); },
  lookAt(e, t, u) {
    let zx = e[0]-t[0], zy = e[1]-t[1], zz = e[2]-t[2], zl = Math.hypot(zx, zy, zz); zx /= zl; zy /= zl; zz /= zl;
    let xx = u[1]*zz - u[2]*zy, xy = u[2]*zx - u[0]*zz, xz = u[0]*zy - u[1]*zx, xl = Math.hypot(xx, xy, xz); xx /= xl; xy /= xl; xz /= xl;
    const yx = zy*xz - zz*xy, yy = zz*xx - zx*xz, yz = zx*xy - zy*xx;
    return new Float32Array([xx,yx,zx,0, xy,yy,zy,0, xz,yz,zz,0, -(xx*e[0]+xy*e[1]+xz*e[2]), -(yx*e[0]+yy*e[1]+yz*e[2]), -(zx*e[0]+zy*e[1]+zz*e[2]), 1]);
  },
};

/* ---------------- PLY parsing (binary little endian, any property order) ---------------- */
const TSIZE = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
function parsePly(buf) {
  const u8 = new Uint8Array(buf);
  const head = new TextDecoder("latin1").decode(u8.subarray(0, Math.min(u8.length, 1 << 16)));
  const he = head.indexOf("end_header"); if (he < 0) throw new Error("Not a PLY file");
  let off = he + 10; if (u8[off] === 13) off++; if (u8[off] === 10) off++;
  const lines = head.slice(0, he).split(/\r?\n/);
  if (!/binary_little_endian/.test(head.slice(0, he))) throw new Error("Only binary little-endian PLY files are supported");
  let n = 0, inV = false; const props = [];
  for (const L of lines) { const w = L.trim().split(/\s+/); if (w[0] === "element") { inV = w[1] === "vertex"; if (inV) n = +w[2]; else if (n) break; } else if (w[0] === "property" && inV) { if (w[1] === "list") throw new Error("Unsupported PLY"); props.push({ type: w[1], name: w[2] }); } }
  let stride = 0; for (const p of props) { p.off = stride; p.sz = TSIZE[p.type]; if (!p.sz) throw new Error("Unknown type " + p.type); stride += p.sz; }
  if (off + n * stride > u8.length) throw new Error("File is truncated");
  const dv = new DataView(buf, off); const by = {}; for (const p of props) by[p.name] = p;
  const get = nm => { const p = by[nm]; if (!p) return null; const o = p.off; switch (p.type) { case "float": case "float32": return i => dv.getFloat32(i * stride + o, true); case "double": case "float64": return i => dv.getFloat64(i * stride + o, true); case "uchar": case "uint8": return i => dv.getUint8(i * stride + o); case "char": case "int8": return i => dv.getInt8(i * stride + o); case "short": case "int16": return i => dv.getInt16(i * stride + o, true); case "ushort": case "uint16": return i => dv.getUint16(i * stride + o, true); case "int": case "int32": return i => dv.getInt32(i * stride + o, true); default: return i => dv.getUint32(i * stride + o, true); } };
  const gx = get("x"), gy = get("y"), gz = get("z"); if (!gx || !gy || !gz) throw new Error("PLY has no x/y/z");
  const gs = [get("scale_0"), get("scale_1"), get("scale_2")], gq = [get("rot_0"), get("rot_1"), get("rot_2"), get("rot_3")], go = get("opacity");
  const gd = [get("f_dc_0"), get("f_dc_1"), get("f_dc_2")], gc = [get("red"), get("green"), get("blue")];
  // view-dependent colour. Band 1: 3 numbers per channel, squeezed to 7 bits each into the two spare words of a splat.
  // Bands 2 and 3: 12 numbers per channel, 8 bits each, in a texture of their own that only exists when the file has them.
  const nr = props.filter(p => p.name.startsWith("f_rest_")).length / 3, gr = nr >= 3 ? [0, 1, 2].flatMap(c => [0, 1, 2].map(k => get("f_rest_" + (c * nr + k)))) : null;
  let shR = 0;
  if (gr) { const v = [], st = Math.max(1, Math.floor(n / 20000)); for (let i = 0; i < n; i += st) for (const g of gr) { const a = Math.abs(g(i)); if (isFinite(a)) v.push(a); } v.sort((p, q) => p - q); shR = v[Math.floor(v.length * 0.995)] || 0; }
  const hi = nr >= 8 ? [0, 1, 2].flatMap(c => Array.from({ length: 12 }, (_, k) => 3 + k < nr ? get("f_rest_" + (c * nr + 3 + k)) : null)) : null;
  let hiR = 0;
  if (hi) { const v = [], st = Math.max(1, Math.floor(n / 5000)); for (let i = 0; i < n; i += st) for (const g of hi) if (g) { const a = Math.abs(g(i)); if (isFinite(a)) v.push(a); } v.sort((p, q) => p - q); hiR = v[Math.floor(v.length * 0.995)] || 0; }
  const q7 = v => Math.round(Math.max(-1, Math.min(1, (v || 0) / shR)) * 63) + 64;
  const splat = !!(gs[0] && gq[0]);
  const TEXW = 1024 * 3, rows = Math.ceil(n / 1024), tex = new Uint32Array(TEXW * rows * 4), tf = new Float32Array(tex.buffer);
  const hb = hiR ? new Int8Array(TEXW * rows * 16) : null;
  const pos = new Float32Array(n * 3); let keep = 0; const C0 = 0.28209479177387814;
  for (let i = 0; i < n; i++) {
    const x = gx(i), y = gy(i), z = gz(i); if (!(isFinite(x) && isFinite(y) && isFinite(z))) continue;
    let s0 = 0.01, s1 = 0.01, s2 = 0.01, w = 1, qx = 0, qy = 0, qz = 0;
    if (splat) { s0 = Math.exp(gs[0](i)); s1 = Math.exp(gs[1](i)); s2 = Math.exp(gs[2](i)); w = gq[0](i); qx = gq[1](i); qy = gq[2](i); qz = gq[3](i); const l = Math.hypot(w, qx, qy, qz) || 1; w /= l; qx /= l; qy /= l; qz /= l; if (!(isFinite(s0 + s1 + s2))) continue; }
    const r00 = 1 - 2*(qy*qy + qz*qz), r01 = 2*(qx*qy - w*qz), r02 = 2*(qx*qz + w*qy), r10 = 2*(qx*qy + w*qz), r11 = 1 - 2*(qx*qx + qz*qz), r12 = 2*(qy*qz - w*qx), r20 = 2*(qx*qz - w*qy), r21 = 2*(qy*qz + w*qx), r22 = 1 - 2*(qx*qx + qy*qy);
    const a0 = s0*s0, a1 = s1*s1, a2 = s2*s2;
    const c00 = r00*r00*a0 + r01*r01*a1 + r02*r02*a2, c01 = r00*r10*a0 + r01*r11*a1 + r02*r12*a2, c02 = r00*r20*a0 + r01*r21*a1 + r02*r22*a2;
    const c11 = r10*r10*a0 + r11*r11*a1 + r12*r12*a2, c12 = r10*r20*a0 + r11*r21*a1 + r12*r22*a2, c22 = r20*r20*a0 + r21*r21*a1 + r22*r22*a2;
    let R, G, B, A = 1;
    if (gd[0]) { R = 0.5 + C0*gd[0](i); G = 0.5 + C0*gd[1](i); B = 0.5 + C0*gd[2](i); } else if (gc[0]) { R = gc[0](i)/255; G = gc[1](i)/255; B = gc[2](i)/255; } else { R = G = B = 0.8; }
    if (go) A = 1 / (1 + Math.exp(-go(i)));
    const cl = v => Math.max(0, Math.min(255, Math.round(v * 255)));
    const base = ((keep >> 10) * TEXW + (keep & 1023) * 3) * 4;
    tf[base] = x; tf[base+1] = y; tf[base+2] = z; tf[base+3] = c00; tf[base+4] = c01; tf[base+5] = c02; tf[base+6] = c11; tf[base+7] = c12; tf[base+8] = c22;
    tex[base+9] = (cl(R) | (cl(G) << 8) | (cl(B) << 16) | (cl(A) << 24)) >>> 0;
    if (shR) {
      const h = gr.map(g => q7(g(i)));
      tex[base+10] = (h[0] | (h[1] << 7) | (h[2] << 14) | (h[3] << 21) | ((h[4] & 15) << 28)) >>> 0;
      tex[base+11] = ((h[4] >> 4) | (h[5] << 3) | (h[6] << 10) | (h[7] << 17) | (h[8] << 24)) >>> 0;
    }
    if (hb) for (let k = 0; k < 36; k++) if (hi[k]) hb[base * 4 + k] = Math.round(Math.max(-1, Math.min(1, (hi[k](i) || 0) / hiR)) * 127);
    pos[keep*3] = x; pos[keep*3+1] = y; pos[keep*3+2] = z; keep++;
  }
  // robust framing: median centre, 90th percentile distance
  const sub = Math.max(1, Math.floor(keep / 20000)), xs = [], ys = [], zs = [];
  for (let i = 0; i < keep; i += sub) { xs.push(pos[i*3]); ys.push(pos[i*3+1]); zs.push(pos[i*3+2]); }
  const med = a => { a.sort((p, q) => p - q); return a[a.length >> 1] || 0; };
  const c = [med(xs), med(ys), med(zs)]; const ds = []; for (let i = 0; i < keep; i += sub) ds.push(Math.hypot(pos[i*3]-c[0], pos[i*3+1]-c[1], pos[i*3+2]-c[2]));
  ds.sort((p, q) => p - q); const radius = Math.max(1e-6, (ds[Math.floor(ds.length * 0.9)] || 1) * 1.4);
  return { n: keep, tex, rows, pos: pos.slice(0, keep * 3), center: c, radius, hasSH: !!gd[0], splat, shR, hiR, hi: hb && new Uint32Array(hb.buffer) };
}

/* ---------------- sorter (worker): back-to-front counting sort on view depth ---------------- */
const SORT_SRC = `let pos=null,n=0;
onmessage=e=>{const d=e.data;if(d.pos){pos=new Float32Array(d.pos);n=pos.length/3;return}
 const m=d.m;const dep=new Float32Array(n);let mn=Infinity,mx=-Infinity;
 for(let i=0;i<n;i++){const z=m[0]*pos[i*3]+m[1]*pos[i*3+1]+m[2]*pos[i*3+2]+m[3];dep[i]=z;if(z<mn)mn=z;if(z>mx)mx=z}
 const K=65536,cnt=new Uint32Array(K+1),sc=(K-1)/((mx-mn)||1);
 for(let i=0;i<n;i++){const k=((dep[i]-mn)*sc)|0;cnt[k+1]++}
 for(let k=0;k<K;k++)cnt[k+1]+=cnt[k];
 const out=new Uint32Array(n);for(let i=0;i<n;i++){const k=((dep[i]-mn)*sc)|0;out[cnt[k]++]=i}
 postMessage({idx:out},[out.buffer])}`;

/* ---------------- WebGL2 splat renderer ---------------- */
const VS = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
uniform usampler2D u_tex; uniform usampler2D u_hi; uniform float u_hr; uniform mat4 u_mv; uniform mat4 u_proj; uniform vec2 u_vp; uniform vec2 u_focal; uniform float u_size; uniform float u_points; uniform float u_sh;
in vec2 a_pos; in uint a_idx; out vec4 v_col; out vec2 v_p;
vec4 s8(uint v){ return vec4(int(v<<24)>>24,int(v<<16)>>24,int(v<<8)>>24,int(v)>>24)/127.; }   // four signed bytes
void main(){
  int col=int(a_idx&1023u)*3, row=int(a_idx>>10);
  uvec4 t0=texelFetch(u_tex,ivec2(col,row),0), t1=texelFetch(u_tex,ivec2(col+1,row),0), t2=texelFetch(u_tex,ivec2(col+2,row),0);
  vec4 cam=u_mv*vec4(uintBitsToFloat(t0.xyz),1.0);
  if(cam.z>-0.01){gl_Position=vec4(0.,0.,2.,1.);return;}
  vec4 clip=u_proj*cam; float lim=1.3*clip.w;
  if(abs(clip.x)>lim||abs(clip.y)>lim||clip.z>clip.w){gl_Position=vec4(0.,0.,2.,1.);return;}
  mat3 S=mat3(uintBitsToFloat(t0.w),uintBitsToFloat(t1.x),uintBitsToFloat(t1.y), uintBitsToFloat(t1.x),uintBitsToFloat(t1.z),uintBitsToFloat(t1.w), uintBitsToFloat(t1.y),uintBitsToFloat(t1.w),uintBitsToFloat(t2.x));
  float t=-cam.z;
  mat3 W=mat3(u_mv);
  // rows of J (pixel coords wrt camera xyz): u=fx*x/t, v=fy*y/t
  vec3 j0=vec3(u_focal.x/t,0.,u_focal.x*cam.x/(t*t)), j1=vec3(0.,u_focal.y/t,u_focal.y*cam.y/(t*t));
  mat3 Wt=transpose(W);
  vec3 a0=j0*W, a1=j1*W;            // rows of J*W  (row-vector times matrix)
  vec3 b0=S*a0, b1=S*a1;
  float c00=dot(a0,b0)+0.3, c01=dot(a0,b1), c11=dot(a1,b1)+0.3;
  float mid=0.5*(c00+c11), rad=length(vec2(0.5*(c00-c11),c01));
  float l1=mid+rad, l2=max(mid-rad,0.01);
  vec2 dir=normalize(abs(c01)<1e-9&&c00>=c11?vec2(1.,0.):(abs(c01)<1e-9?vec2(0.,1.):vec2(c01,l1-c00)));
  float k=u_size;
  vec2 ax1=min(sqrt(l1)*k,1024.)*dir, ax2=min(sqrt(l2)*k,1024.)*vec2(-dir.y,dir.x);
  if(u_points>0.5){ax1=vec2(2.5,0.);ax2=vec2(0.,2.5);}
  uint cc=t2.y; v_col=vec4(float(cc&255u),float((cc>>8)&255u),float((cc>>16)&255u),float((cc>>24)&255u))/255.;
  if(u_sh>0.){   // colour that changes with the direction you look from (band 1 of the trained harmonics)
    uint a=t2.z, b=t2.w; vec3 d=normalize(cam.xyz*W);   // the direction from the eye, in the file's own axes
    mat3 h=mat3(float(a&127u),float((a>>7)&127u),float((a>>14)&127u), float((a>>21)&127u),float((a>>28)|((b&7u)<<4)),float((b>>3)&127u), float((b>>10)&127u),float((b>>17)&127u),float((b>>24)&127u));
    v_col.rgb+=0.4886025*u_sh/63.*(vec3(-d.y,d.z,-d.x)*(h-mat3(64.,64.,64.,64.,64.,64.,64.,64.,64.)));
    if(u_hr>0.){   // bands 2 and 3
      uvec4 q0=texelFetch(u_hi,ivec2(col,row),0), q1=texelFetch(u_hi,ivec2(col+1,row),0), q2=texelFetch(u_hi,ivec2(col+2,row),0);
      float x=d.x, y=d.y, z=d.z, xx=x*x, yy=y*y, zz=z*z;
      vec4 e0=vec4(1.0925484*x*y,-1.0925484*y*z,.31539157*(2.*zz-xx-yy),-1.0925484*x*z);
      vec4 e1=vec4(.54627422*(xx-yy),-.59004359*y*(3.*xx-yy),2.8906114*x*y*z,-.4570458*y*(4.*zz-xx-yy));
      vec4 e2=vec4(.37317633*z*(2.*zz-3.*xx-3.*yy),-.4570458*x*(4.*zz-xx-yy),1.4453057*z*(xx-yy),-.59004359*x*(xx-3.*yy));
      v_col.rgb+=u_hr*vec3(dot(e0,s8(q0.x))+dot(e1,s8(q0.y))+dot(e2,s8(q0.z)),
                           dot(e0,s8(q0.w))+dot(e1,s8(q1.x))+dot(e2,s8(q1.y)),
                           dot(e0,s8(q1.z))+dot(e1,s8(q1.w))+dot(e2,s8(q2.x)));
    }
    v_col.rgb=clamp(v_col.rgb,0.,1.);
  }
  v_p=a_pos;
  vec2 ndc=clip.xy/clip.w; vec2 off=(a_pos.x*ax1+a_pos.y*ax2)*2./u_vp;
  gl_Position=vec4(ndc+off,clip.z/clip.w,1.);
}`;
const FS = `#version 300 es
precision highp float; uniform float u_points; in vec4 v_col; in vec2 v_p; out vec4 o;
void main(){ float d=dot(v_p,v_p); if(d>9.) discard; float a=(u_points>0.5?1.0:exp(-0.5*d))*v_col.a; if(a<0.004) discard; o=vec4(v_col.rgb,a); }`;

class Splats {
  constructor(canvas) {
    this.cv = canvas; this.clear = canvas.dataset.alpha === "1" ? 0 : 1; this.gl = canvas.getContext("webgl2", { antialias: false, alpha: this.clear === 0, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    if (!this.gl) throw new Error("WebGL 2 is not available in this browser");
    const gl = this.gl;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const p = this.prog = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.u = {}; for (const n of ["u_tex", "u_mv", "u_proj", "u_vp", "u_focal", "u_size", "u_points", "u_sh", "u_hi", "u_hr"]) this.u[n] = gl.getUniformLocation(p, n);
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    const qb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-3,-3, 3,-3, -3,3, 3,3]), gl.STATIC_DRAW);
    const la = gl.getAttribLocation(p, "a_pos"); gl.enableVertexAttribArray(la); gl.vertexAttribPointer(la, 2, gl.FLOAT, false, 0, 0);
    this.ib = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.ib);
    const li = gl.getAttribLocation(p, "a_idx"); gl.enableVertexAttribArray(li); gl.vertexAttribIPointer(li, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(li, 1);
    this.tex = gl.createTexture(); this.hiTex = gl.createTexture(); this.data = null; this.worker = null; this.sorting = false; this.lastZ = null; this.count = 0;
  }
  load(d) {
    const gl = this.gl; this.data = d; this.count = d.n;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.activeTexture(gl.TEXTURE0);
    for (const [t, w, h, px] of [[this.hiTex, d.hi ? 1024 * 3 : 1, d.hi ? d.rows : 1, d.hi || new Uint32Array(4)], [this.tex, 1024 * 3, d.rows, d.tex]]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, px);
    }
    if (this.worker) this.worker.terminate();
    this.worker = new Worker(URL.createObjectURL(new Blob([SORT_SRC], { type: "text/javascript" })));
    const pc = d.pos.slice(); this.worker.postMessage({ pos: pc.buffer }, [pc.buffer]);
    this.worker.onmessage = e => { this.sorting = false; const idx = e.data.idx; gl.bindBuffer(gl.ARRAY_BUFFER, this.ib); gl.bufferData(gl.ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW); this.ready = true; this.dirty = true; };
    this.ready = false; this.lastZ = null; this.dirty = true; this.sorting = false;
  }
  draw(mv, proj, W, H, focal, size, points, bg) {
    const gl = this.gl; if (!this.data) return;
    const z = [mv[2], mv[6], mv[10], mv[14]];
    if (!this.sorting && (!this.lastZ || Math.abs(z[0]-this.lastZ[0]) + Math.abs(z[1]-this.lastZ[1]) + Math.abs(z[2]-this.lastZ[2]) > 2e-3 * Math.hypot(...mv.slice(0,3)) || Math.abs(z[3]-this.lastZ[3]) > 0.01)) {
      this.sorting = true; this.lastZ = z; this.worker.postMessage({ m: new Float32Array(z) });
    }
    gl.viewport(0, 0, W, H); gl.clearColor(bg[0] * this.clear, bg[1] * this.clear, bg[2] * this.clear, this.clear); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.ready) return;
    gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.hiTex); gl.uniform1i(this.u.u_hi, 1); gl.uniform1f(this.u.u_hr, this.data.hiR || 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.uniform1i(this.u.u_tex, 0);
    gl.uniformMatrix4fv(this.u.u_mv, false, mv); gl.uniformMatrix4fv(this.u.u_proj, false, proj);
    gl.uniform2f(this.u.u_vp, W, H); gl.uniform2f(this.u.u_focal, focal, focal); gl.uniform1f(this.u.u_size, size); gl.uniform1f(this.u.u_points, points ? 1 : 0); gl.uniform1f(this.u.u_sh, this.data.shR || 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
  }
}

export { M4, parsePly, Splats };
