// Real-time 2D fluid (stable fluids: advection, vorticity, pressure projection) on the GPU with WebGL2.
// Blue ink (the site ramp) that the pointer stirs, plus an emitter the page can aim (the spark between the two fingertips).
// After Pavel Dobryakov's WebGL-Fluid-Simulation (MIT), rewritten small for this page.
const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
uniform vec2 texel;
out vec2 vUv, vL, vR, vT, vB;
void main(){ vUv=aPos*.5+.5; vL=vUv-vec2(texel.x,0.); vR=vUv+vec2(texel.x,0.); vT=vUv+vec2(0.,texel.y); vB=vUv-vec2(0.,texel.y); gl_Position=vec4(aPos,0.,1.); }`;
const H = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
`;
const FS = {
  splat: H + `uniform sampler2D uTarget; uniform float aspect, radius; uniform vec3 color; uniform vec2 point;
    void main(){ vec2 p=vUv-point; p.x*=aspect; o=vec4(texture(uTarget,vUv).xyz+exp(-dot(p,p)/radius)*color,1.); }`,
  advect: H + `uniform sampler2D uVelocity, uSource; uniform vec2 vTexel; uniform float dt, dissipation;
    void main(){ vec2 c=vUv-dt*texture(uVelocity,vUv).xy*vTexel; o=texture(uSource,c)/(1.+dissipation*dt); }`,
  divergence: H + `uniform sampler2D uVelocity;
    void main(){ float L=texture(uVelocity,vL).x,R=texture(uVelocity,vR).x,T=texture(uVelocity,vT).y,B=texture(uVelocity,vB).y; vec2 C=texture(uVelocity,vUv).xy;
      if(vL.x<0.)L=-C.x; if(vR.x>1.)R=-C.x; if(vT.y>1.)T=-C.y; if(vB.y<0.)B=-C.y; o=vec4(.5*(R-L+T-B),0.,0.,1.); }`,
  curl: H + `uniform sampler2D uVelocity;
    void main(){ float L=texture(uVelocity,vL).y,R=texture(uVelocity,vR).y,T=texture(uVelocity,vT).x,B=texture(uVelocity,vB).x; o=vec4(.5*(R-L-T+B),0.,0.,1.); }`,
  vorticity: H + `uniform sampler2D uVelocity, uCurl; uniform float curl, dt;
    void main(){ float L=texture(uCurl,vL).x,R=texture(uCurl,vR).x,T=texture(uCurl,vT).x,B=texture(uCurl,vB).x,C=texture(uCurl,vUv).x;
      vec2 f=.5*vec2(abs(T)-abs(B),abs(R)-abs(L)); f/=length(f)+1e-4; f*=curl*C; f.y*=-1.;
      o=vec4(clamp(texture(uVelocity,vUv).xy+f*dt,-1000.,1000.),0.,1.); }`,
  pressure: H + `uniform sampler2D uPressure, uDivergence;
    void main(){ float L=texture(uPressure,vL).x,R=texture(uPressure,vR).x,T=texture(uPressure,vT).x,B=texture(uPressure,vB).x;
      o=vec4((L+R+B+T-texture(uDivergence,vUv).x)*.25,0.,0.,1.); }`,
  gradient: H + `uniform sampler2D uPressure, uVelocity;
    void main(){ float L=texture(uPressure,vL).x,R=texture(uPressure,vR).x,T=texture(uPressure,vT).x,B=texture(uPressure,vB).x;
      o=vec4(texture(uVelocity,vUv).xy-vec2(R-L,T-B),0.,1.); }`,
  scale: H + `uniform sampler2D uTexture; uniform float value; void main(){ o=value*texture(uTexture,vUv); }`,
  // ink density -> the site's blue ramp (void, deep, electric, pale, white), output premultiplied
  display: H + `uniform sampler2D uTexture; uniform float gain;
    vec3 ramp(float t){ vec3 c0=vec3(.008,.02,.043),c1=vec3(.055,.157,.384),c2=vec3(.227,.463,.839),c3=vec3(.588,.804,1.),c4=vec3(.91,.965,1.);
      return t<.25?mix(c0,c1,t*4.):t<.5?mix(c1,c2,(t-.25)*4.):t<.75?mix(c2,c3,(t-.5)*4.):mix(c3,c4,(t-.75)*4.); }
    void main(){ vec3 c=min(texture(uTexture,vUv).rgb,vec3(1.)); float d=max(c.r,max(c.g,c.b)); float t=clamp(pow(d,.7)*gain,0.,1.);
      float a=smoothstep(0.,.35,t); o=vec4(ramp(t)*a,a); }`,
};

export function startFluid(canvas, { gain = 1.25, dyeDiss = 1.6 } = {}) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null;
  const small = Math.min(innerWidth, innerHeight) < 700;
  const SIM = small ? 96 : 128, DYE = small ? 384 : 640, ITER = small ? 14 : 20;
  const P = { velocityDiss: 0.3, dyeDiss, pressure: 0.8, curl: 26, radius: 0.0022 };

  const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const vs = compile(gl.VERTEX_SHADER, VS);
  const prog = {};
  for (const [k, src] of Object.entries(FS)) {
    const p = gl.createProgram(); gl.attachShader(p, vs); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, src)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    prog[k] = { p, u };
  }
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(0);

  const fbo = (w, h) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return { t, f, w, h, tx: [1 / w, 1 / h] };
  };
  const dbl = (w, h) => { let a = fbo(w, h), b = fbo(w, h); return { get read() { return a; }, get write() { return b; }, swap() { [a, b] = [b, a]; }, w, h, tx: a.tx }; };
  const res = n => { const ar = canvas.clientWidth / Math.max(1, canvas.clientHeight); return ar >= 1 ? [Math.round(n * ar), n] : [n, Math.round(n / ar)]; };
  let vel, dye, div, curl, prs;
  const alloc = () => { const [sw, sh] = res(SIM), [dw, dh] = res(DYE); vel = dbl(sw, sh); dye = dbl(dw, dh); div = fbo(sw, sh); curl = fbo(sw, sh); prs = dbl(sw, sh); };

  const use = (k, texel) => { const pr = prog[k]; gl.useProgram(pr.p); if (pr.u.texel && texel) gl.uniform2f(pr.u.texel, texel[0], texel[1]); return pr.u; };
  let unit = 0; const tex = (loc, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc, unit++); };
  const draw = target => { if (target) { gl.bindFramebuffer(gl.FRAMEBUFFER, target.f); gl.viewport(0, 0, target.w, target.h); } else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight); } gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0); unit = 0; };

  const splat = (x, y, dx, dy, c) => {   // x, y in 0..1 (y up); dx, dy in sim units
    const ar = canvas.clientWidth / Math.max(1, canvas.clientHeight), r = P.radius * (ar > 1 ? ar : 1);
    let u = use("splat", vel.tx); tex(u.uTarget, vel.read.t); gl.uniform1f(u.aspect, ar); gl.uniform2f(u.point, x, y); gl.uniform3f(u.color, dx, dy, 0); gl.uniform1f(u.radius, r); draw(vel.write); vel.swap();
    u = use("splat", dye.tx); tex(u.uTarget, dye.read.t); gl.uniform1f(u.aspect, ar); gl.uniform2f(u.point, x, y); gl.uniform3f(u.color, c, c, c); gl.uniform1f(u.radius, r); draw(dye.write); dye.swap();
  };

  const step = dt => {
    gl.disable(gl.BLEND);
    let u = use("curl", vel.tx); tex(u.uVelocity, vel.read.t); draw(curl);
    u = use("vorticity", vel.tx); tex(u.uVelocity, vel.read.t); tex(u.uCurl, curl.t); gl.uniform1f(u.curl, P.curl); gl.uniform1f(u.dt, dt); draw(vel.write); vel.swap();
    u = use("divergence", vel.tx); tex(u.uVelocity, vel.read.t); draw(div);
    u = use("scale", vel.tx); tex(u.uTexture, prs.read.t); gl.uniform1f(u.value, P.pressure); draw(prs.write); prs.swap();
    u = use("pressure", vel.tx);
    for (let i = 0; i < ITER; i++) { tex(u.uDivergence, div.t); tex(u.uPressure, prs.read.t); draw(prs.write); prs.swap(); }
    u = use("gradient", vel.tx); tex(u.uPressure, prs.read.t); tex(u.uVelocity, vel.read.t); draw(vel.write); vel.swap();
    u = use("advect", vel.tx); gl.uniform2f(u.vTexel, vel.tx[0], vel.tx[1]); tex(u.uVelocity, vel.read.t); tex(u.uSource, vel.read.t); gl.uniform1f(u.dt, dt); gl.uniform1f(u.dissipation, P.velocityDiss); draw(vel.write); vel.swap();
    u = use("advect", dye.tx); gl.uniform2f(u.vTexel, vel.tx[0], vel.tx[1]); tex(u.uVelocity, vel.read.t); tex(u.uSource, dye.read.t); gl.uniform1f(u.dt, dt); gl.uniform1f(u.dissipation, P.dyeDiss); draw(dye.write); dye.swap();
  };
  const render = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.disable(gl.BLEND);
    const u = use("display", dye.tx); tex(u.uTexture, dye.read.t); gl.uniform1f(u.gain, gain); draw(null);
  };

  alloc();
  let lastW = canvas.clientWidth, lastH = canvas.clientHeight;
  return {
    splat,
    frame(dt) {
      if (Math.abs(canvas.clientWidth - lastW) > 40 || Math.abs(canvas.clientHeight - lastH) > 40) { lastW = canvas.clientWidth; lastH = canvas.clientHeight; alloc(); }
      step(Math.min(dt, 1 / 30)); render();
    },
    destroy() { const x = gl.getExtension("WEBGL_lose_context"); x && x.loseContext(); },
  };
}
