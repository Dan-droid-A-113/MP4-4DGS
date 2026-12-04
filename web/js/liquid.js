// Background: a slow, warped field of anisotropic gaussians (the same primitive a splat scene is made of).
// Renders at reduced resolution, pauses when hidden, draws a single still frame for reduced-motion users.
const FS = `precision mediump float;
uniform vec2 r; uniform float t;
// colours: graphite base, soft greys and one warm stone highlight; low contrast on purpose
vec3 C0=vec3(.067,.071,.075), C1=vec3(.165,.167,.173), C2=vec3(.118,.122,.129), C3=vec3(.090,.094,.100), C4=vec3(.300,.282,.250);
float g(vec2 p, vec2 c, vec2 s, float a){ p-=c; float ca=cos(a), sa=sin(a); p=vec2(ca*p.x+sa*p.y,-sa*p.x+ca*p.y); p/=s; return exp(-.5*dot(p,p)); }
void main(){
  vec2 uv=gl_FragCoord.xy/r; vec2 p=(gl_FragCoord.xy-.5*r)/min(r.x,r.y);
  // liquid warp
  float k=t*.035;
  p+=.18*vec2(sin(p.y*2.3+k*3.1+sin(p.x*1.7-k*2.)), cos(p.x*2.1-k*2.7+cos(p.y*1.3+k*1.9)));
  vec3 col=C0;
  col=mix(col,C3,g(p,vec2(-.55+.2*sin(k*1.3),.25+.15*cos(k*1.1)),vec2(.9,.45),k*.7)*.9);
  col=mix(col,C1,g(p,vec2(.45+.25*sin(k*.9+1.),-.15+.2*sin(k*1.4)),vec2(.55,.22),-.6+k*.5)*.85);
  col=mix(col,C2,g(p,vec2(-.2+.3*cos(k*.8+2.),-.45+.12*sin(k*1.7)),vec2(.42,.16),.9-k*.4)*.7);
  col=mix(col,C1,g(p,vec2(.9+.2*cos(k*1.2),.55+.2*sin(k*.6)),vec2(.35,.6),k*.3)*.55);
  col=mix(col,C2,g(p,vec2(-.95+.15*sin(k*1.5),-.1+.3*cos(k*.7)),vec2(.25,.5),-k*.6)*.45);
  col=mix(col,C4,g(p,vec2(.35+.3*sin(k*.5+4.),.45+.1*cos(k*1.3)),vec2(.5,.22),k*.4)*.35);
  // vignette keeps text areas calm
  col*=mix(.55,1.,smoothstep(1.25,.25,length((uv-.5)*vec2(1.2,1.))));
  gl_FragColor=vec4(col,1.);
}`;
const VS = `attribute vec2 a; void main(){ gl_Position=vec4(a,0.,1.); }`;

export function startLiquid(canvas) {
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, preserveDrawingBuffer: false });
  if (!gl) { canvas.style.background = "radial-gradient(60% 50% at 70% 40%, #2e2370, #0a0817)"; return { pause() {}, resume() {} }; }
  const sh = (ty, s) => { const o = gl.createShader(ty); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p); gl.useProgram(p);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(p, "a"); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const ur = gl.getUniformLocation(p, "r"), ut = gl.getUniformLocation(p, "t");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let paused = false, raf = 0; const t0 = performance.now() - 40000;
  const size = () => { const s = 0.5; const w = Math.max(2, Math.round(innerWidth * s)), h = Math.max(2, Math.round(innerHeight * s)); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } gl.viewport(0, 0, w, h); gl.uniform2f(ur, w, h); };
  const frame = now => { size(); gl.uniform1f(ut, (now - t0) / 1000); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); if (!still && !paused) raf = requestAnimationFrame(frame); };
  addEventListener("resize", () => { if (still || paused) frame(performance.now()); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancelAnimationFrame(raf); else if (!paused && !still) raf = requestAnimationFrame(frame); });
  raf = requestAnimationFrame(frame);
  return {
    pause() { paused = true; cancelAnimationFrame(raf); },
    resume() { if (!paused) return; paused = false; raf = requestAnimationFrame(frame); },
  };
}
