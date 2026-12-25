// WebGL2 Gaussian-splat renderer (moved from ui/majja3d/viewer.html): instanced quads, drawn back to front.
// Download, PLY decoding and depth sort run in splat-worker.js; what arrives from there is drawn at once, so a scan fills in while it loads.
// Exports: M4, Splats(canvas)
/* ---------------- small matrix helpers (column-major, OpenGL style) ---------------- */
const M4 = {
  ident: () => new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]),
  mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k*4+r] * b[c*4+k]; o[c*4+r] = s; } return o; },
  persp(fovy, asp, n, f) { const t = 1 / Math.tan(fovy / 2); return new Float32Array([t/asp,0,0,0, 0,t,0,0, 0,0,(f+n)/(n-f),-1, 0,0,2*f*n/(n-f),0]); },
  trans(x, y, z) { const m = M4.ident(); m[12] = x; m[13] = y; m[14] = z; return m; },
  scale(s) { const m = M4.ident(); m[0] = m[5] = m[10] = s; return m; },
  rotY(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]); },
  rotX(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]); },
  rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,s,0,0, -s,c,0,0, 0,0,1,0, 0,0,0,1]); },
  rotX180() { return new Float32Array([1,0,0,0, 0,-1,0,0, 0,0,-1,0, 0,0,0,1]); },
};

/* ---------------- WebGL2 splat renderer ---------------- */
const VS = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
uniform usampler2D u_tex; uniform usampler2D u_hi; uniform float u_hr; uniform mat4 u_mv; uniform mat4 u_proj; uniform vec2 u_vp; uniform vec2 u_focal; uniform float u_size; uniform float u_points; uniform float u_sh; uniform float u_near;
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
  if(u_near>0.) v_col.a*=smoothstep(.35*u_near,u_near,t);      // flying through a scan: what is about to hit the lens fades instead of filling the screen
  if(v_col.a<.004){gl_Position=vec4(0.,0.,2.,1.);return;}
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
  float trim=u_points>.5?1.:min(1.,sqrt(2.*log(max(v_col.a,.0041)/.004))/3.);      // a faint splat ends sooner: do not fill pixels that would be thrown away
  v_p=a_pos*trim;
  vec2 ndc=clip.xy/clip.w; vec2 off=(v_p.x*ax1+v_p.y*ax2)*2./u_vp;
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
    this.u = {}; for (const n of ["u_tex", "u_mv", "u_proj", "u_vp", "u_focal", "u_size", "u_points", "u_sh", "u_hi", "u_hr", "u_near"]) this.u[n] = gl.getUniformLocation(p, n);
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    const qb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-3,-3, 3,-3, -3,3, 3,3]), gl.STATIC_DRAW);
    const la = gl.getAttribLocation(p, "a_pos"); gl.enableVertexAttribArray(la); gl.vertexAttribPointer(la, 2, gl.FLOAT, false, 0, 0);
    this.ib = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.ib);
    const li = gl.getAttribLocation(p, "a_idx"); gl.enableVertexAttribArray(li); gl.vertexAttribIPointer(li, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(li, 1);
    this.tex = gl.createTexture(); this.hiTex = gl.createTexture(); this.worker = null; this.sorting = false; this.lastZ = null; this.lastRound = false; this.lastNear = 0; this.fresh = false;
    this.total = 0; this.avail = 0; this.count = 0; this.hasSH = false; this.shR = 0; this.hiR = 0; this.near = null; this.dirty = true; this.picks = new Map();
  }
  // on: { progress(share or null, bytes), stats({center, radius, axis, final}), ready() at the first picture, done(), error(message) }
  open(url, on) {
    const gl = this.gl, w = this.worker = new Worker(new URL("./splat-worker.js?v=20261231", import.meta.url));
    const make = (unit, t, W, H) => {
      gl.activeTexture(unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, W, H, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
    };
    const put = (unit, t, r, px) => { gl.activeTexture(unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r.from, 1024 * 3, r.count, gl.RGBA_INTEGER, gl.UNSIGNED_INT, px); };
    w.onerror = e => { e.preventDefault(); on.error("The viewer could not start."); };
    w.onmessage = ({ data: d }) => {
      if (d.head) { this.total = d.head.n; this.hasSH = d.head.hasSH; gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); make(gl.TEXTURE0, this.tex, 1024 * 3, d.head.rows); make(gl.TEXTURE1, this.hiTex, d.head.hi ? 1024 * 3 : 1, d.head.hi ? d.head.rows : 1); }
      else if (d.rows) { put(gl.TEXTURE0, this.tex, d.rows, d.rows.tex); if (d.rows.hi) put(gl.TEXTURE1, this.hiTex, d.rows, d.rows.hi); this.shR = d.rows.shR; this.hiR = d.rows.hi ? d.rows.hiR : 0; this.avail = d.rows.avail; this.fresh = this.dirty = true; }
      else if (d.idx) { this.sorting = false; gl.bindBuffer(gl.ARRAY_BUFFER, this.ib); gl.bufferData(gl.ARRAY_BUFFER, d.idx, gl.DYNAMIC_DRAW); const first = !this.count; this.count = d.idx.length; this.dirty = true; if (first) on.ready(); }
      else if ("near" in d) this.near = d.near;
      else if (d.stats) on.stats(d.stats);
      else if (d.picked) { const f = this.picks.get(d.picked); this.picks.delete(d.picked); if (f) f(d.depth); }
      else if (d.error) on.error(d.error);
      else { on.progress(d.progress, d.got); if (d.done) on.done(); }
    };
    w.postMessage({ url: new URL(url, location.href).href });
  }
  // distance to what is seen at one spot of the picture (slopes from its middle), or null
  pick(mv, x, y) { return new Promise(res => { const id = Math.random() + 1; this.picks.set(id, res); this.worker.postMessage({ pick: mv, x, y, id }); }); }
  close() { if (this.worker) this.worker.terminate(); this.worker = null; for (const f of this.picks.values()) f(null); const x = this.gl.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); }
  // round: a camera that turns on the spot (drone). Its draw order depends on where it is, not on where it looks.
  draw(mv, proj, W, H, focal, size, points, bg, near = 0, round = false) {
    const gl = this.gl, L = this.lastZ, s2 = mv[2] * mv[2] + mv[6] * mv[6] + mv[10] * mv[10], s = Math.sqrt(s2);
    let stale = this.fresh || !L || round !== this.lastRound, z;
    if (round) { z = [0, 1, 2].map(k => -(mv[k * 4] * mv[12] + mv[k * 4 + 1] * mv[13] + mv[k * 4 + 2] * mv[14]) / s2); stale = stale || Math.hypot(z[0] - L[0], z[1] - L[1], z[2] - L[2]) * s > 0.004; }
    else { z = [mv[2], mv[6], mv[10], mv[14]]; stale = stale || Math.abs(z[0] - L[0]) + Math.abs(z[1] - L[1]) + Math.abs(z[2] - L[2]) > 2e-3 * s || Math.abs(z[3] - L[3]) > 0.01; }
    if (this.worker && this.avail && !this.sorting && stale) { this.sorting = true; this.fresh = false; this.lastZ = z; this.lastRound = round; this.worker.postMessage({ sort: mv, round }); }
    if (round && this.worker && this.avail && performance.now() - this.lastNear > 120) { this.lastNear = performance.now(); this.worker.postMessage({ near: mv }); }
    gl.viewport(0, 0, W, H); gl.clearColor(bg[0] * this.clear, bg[1] * this.clear, bg[2] * this.clear, this.clear); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.count) return;
    gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.hiTex); gl.uniform1i(this.u.u_hi, 1); gl.uniform1f(this.u.u_hr, this.hiR);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.uniform1i(this.u.u_tex, 0);
    gl.uniformMatrix4fv(this.u.u_mv, false, mv); gl.uniformMatrix4fv(this.u.u_proj, false, proj);
    gl.uniform2f(this.u.u_vp, W, H); gl.uniform2f(this.u.u_focal, focal, focal); gl.uniform1f(this.u.u_size, size); gl.uniform1f(this.u.u_points, points ? 1 : 0); gl.uniform1f(this.u.u_sh, this.shR); gl.uniform1f(this.u.u_near, near);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
  }
}

export { M4, Splats };
