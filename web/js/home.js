// Landing page: the picture with the hand reaching over a giant wordmark, and an indexed one-page story.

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

const FACTS = [
  ["30.37 dB", "core PSNR on a person scan"],
  ["0.07 %", "of the subject touched by the cleanup"],
  ["3", "versions of every scan to compare"],
  ["₹0", "free cloud GPU per scan"],
];

const VERT = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const FRAG = `precision highp float;
uniform vec2 r;uniform float t;uniform vec2 m;uniform float sc;uniform vec3 k;uniform float e;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}
void main(){
 vec2 uv=(gl_FragCoord.xy-.5*r)/r.y;
 vec2 mp=m*vec2(r.x/r.y,1.);
 float dm=length(uv-mp);
 // the cursor pushes the fog away like a finger in smoke
 vec2 push=(uv-mp)/(dm+.001)*exp(-dm*dm*7.)*(.18+.25*e);
 // a click sends a ring through it
 float age=t-k.z; vec2 kp=k.xy*vec2(r.x/r.y,1.); float dk=length(uv-kp);
 float ring=exp(-pow((dk-age*.9)*9.,2.))*exp(-age*1.6)*step(0.,age);
 vec2 q=uv*1.3+push+(uv-kp)*ring*.35+vec2(0.,sc*.6);
 float w=fbm(q+vec2(fbm(q+t*.05),fbm(q-t*.04+3.1))*1.6);
 float band=smoothstep(.3,.68,w)*smoothstep(1.4,.45,length(uv-vec2(.15*sin(t*.07),-sc*.4)));
 vec3 ink=vec3(.012,.035,.035),fog=vec3(.56,.62,.61);
 vec3 c=mix(ink,fog,band*.95);
 c+=fog*(exp(-dm*dm*14.)*(.10+.18*e)+ring*.35);
 float g=h(gl_FragCoord.xy+fract(t*7.)*91.);
 c+=(g-.5)*.16;
 c*=1.-.35*dot(uv*.8,uv*.8);
 c*=1.-sc*.5;
 gl_FragColor=vec4(c,1.);
}`;

// Not mounted right now: the page has no background until a new one is chosen.
export function field(canvas, input) {
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false });
  if (!gl) return () => {};
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(pr); gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = n => gl.getUniformLocation(pr, n), uR = U("r"), uT = U("t"), uM = U("m"), uS = U("sc"), uK = U("k"), uE = U("e");
  let alive = true; const t0 = performance.now();
  const frame = () => {
    if (!alive) return; requestAnimationFrame(frame);
    const dpr = Math.min(devicePixelRatio || 1, 1.5), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    const t = input.still ? 12 : (performance.now() - t0) / 1000; input.t = t;
    gl.uniform2f(uR, w, h); gl.uniform1f(uT, t); gl.uniform2f(uM, input.mx, input.my); gl.uniform1f(uS, input.scroll);
    gl.uniform3f(uK, input.kx, input.ky, input.kt); gl.uniform1f(uE, input.energy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  requestAnimationFrame(frame);
  return () => { alive = false; };
}

export function renderHome(view, { signedIn, start, demo = false }) {
  document.body.classList.add("home-open");
  view.innerHTML = `
  <div class="hm">
    <section class="hm-hero" aria-label="majja3d">
      <div class="hm-bg" aria-hidden="true"></div>
      <div class="hm-corners">
        <a class="hm-mark" href="#/home" aria-label="majja3d home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 2.5l8.5 4.9v9.2L12 21.5l-8.5-4.9V7.4z"/><path d="M12 12l8.5-4.6M12 12L3.5 7.4M12 12v9.5"/></svg></a>
        <p class="hm-sm">majja3d<br>video to 3D</p>
        <p class="hm-sm hm-mid">Alpha-aware Gaussian splatting<br>from a 30-second phone video.<br><br>Film it. Upload it. Orbit it.</p>
        <button class="hm-sm hm-cta glass" data-start>${signedIn ? "Your scans" : "Start a scan"}</button>
      </div>
      <h1 class="hm-word" aria-label="majja3d">${[..."MAJJA3D"].map((c, i) => `<span style="--i:${i}">${c}</span>`).join("")}</h1>
      <div class="hm-fg" aria-hidden="true"></div>
      <p class="hm-sm hm-bl">(Scroll)</p><p class="hm-sm hm-br">/01</p>
    </section>

    <section class="hm-sec">
      <div class="hm-head"><p class="hm-sm hm-idx">/02</p><p class="hm-sm">Pipeline</p><p class="hm-sm hm-r">Ten steps, about 35 minutes on a cloud GPU</p></div>
      <ol class="hm-steps">${STEPS.map(([a, b], i) => `<li><span class="hm-n">${String(i + 1).padStart(2, "0")}</span><span class="hm-t">${a}</span><span class="hm-d">${b}</span></li>`).join("")}</ol>
    </section>

    <section class="hm-sec">
      <div class="hm-head"><p class="hm-sm hm-idx">/03</p><p class="hm-sm">Measured</p></div>
      <ul class="hm-facts">${FACTS.map(([a, b]) => `<li class="glass"><b>${a}</b><span class="hm-sm">${b}</span></li>`).join("")}</ul>
    </section>

    <section class="hm-sec hm-end">
      <p class="hm-sm hm-idx">/04</p>
      <h2 class="hm-big">Got something<br>to scan?</h2>
      <div class="hm-endrow"><button class="hm-btn glass" data-start>${signedIn ? "Open your scans" : demo ? "Try the demo" : "Sign in with Google"}</button>
      <a class="hm-sm hm-link" href="https://github.com/Dan-droid-A-113/MP4-4DGS" target="_blank" rel="noopener">Source on GitHub</a></div>
      <div class="hm-foot"><p class="hm-sm">majja3d · H R Dhanush</p><p class="hm-sm">CorridorKey matting + 3DGS</p><p class="hm-sm hm-r">${new Date().getFullYear()}</p></div>
    </section>
  </div>`;
  view.querySelectorAll("[data-start]").forEach(b => b.onclick = start);

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hero = view.querySelector(".hm-hero"), word = view.querySelector(".hm-word");
  const stop = () => {};   // background (fog shader: see field() above) comes back later
  let alive = true;
  const fit = () => { if (!alive) return; word.style.fontSize = ""; const w = word.scrollWidth, avail = hero.clientWidth * .96; if (w > avail) word.style.fontSize = parseFloat(getComputedStyle(word).fontSize) * avail / w + "px"; };
  document.fonts && document.fonts.ready.then(fit); addEventListener("resize", fit); fit();
  return () => { alive = false; stop(); removeEventListener("resize", fit); document.body.classList.remove("home-open"); };
}
