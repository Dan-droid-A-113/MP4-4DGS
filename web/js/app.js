import { makeBackend, STATUS, STEPS, VARIANTS, hasVariant } from "./backend.js";
import { startLiquid } from "./liquid.js";
import { openViewer } from "./viewer.js";
import { shrinkVideo } from "./shrink.js";
import { LIMITS } from "./config.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const view = $("#view");
const liquid = startLiquid($("#liquid"));
let api, poll = 0, viewer = null;

const ICON = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg>',
  cube: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/></svg>',
  google: '<svg class="gmark" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>',
};

/* ---------------- helpers ---------------- */
function toast(t, ms = 3200) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms); }
function confirmBox(title, text, yes) {
  const d = $("#confirm"); $("#cfTitle").textContent = title; $("#cfText").textContent = text; $("#cfYes").textContent = yes;
  d.showModal(); return new Promise(r => d.addEventListener("close", () => r(d.returnValue === "yes"), { once: true }));
}
const ago = iso => { const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago"; if (s < 86400) return Math.round(s / 3600) + " h ago"; return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); };
const mb = b => b ? (b / 1e6).toFixed(b > 1e8 ? 0 : 1) + " MB" : "0 MB";
const working = s => !["done", "failed"].includes(s.status);
function statusPill(s) { const st = STATUS[s.status] || STATUS.failed; return `<span class="status ${st.tone}"><i></i>${esc(st.label)}</span>`; }
function setNav(name) {
  document.querySelectorAll("[data-nav]").forEach(a => a.dataset.nav === name ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
}
function paintUser(u) {
  $("#top").hidden = !u;
  const img = $("#navAvatar"), ini = $("#navInitial");
  if (u && u.avatar) { img.src = u.avatar; img.hidden = false; ini.hidden = true; } else { img.hidden = true; ini.hidden = false; ini.textContent = u ? (u.name || "?")[0].toUpperCase() : ""; }
}
function leaveViewer() { if (viewer) { viewer.destroy(); viewer = null; } document.body.classList.remove("viewer-open"); liquid.resume(); }

/* ---------------- router ---------------- */
async function route() {
  clearInterval(poll); leaveViewer();
  const u = api.user(); paintUser(u);
  const [, page, id] = (location.hash || "#/scans").split("/");
  if (!u) return signin();
  try {
    if (page === "upload") return upload();
    if (page === "profile") return profile();
    if (page === "scan" && id) return scan(decodeURIComponent(id));
    if (page === "progress") return scans("progress");
    return scans("all");
  } catch (e) { view.innerHTML = `<div class="notice err">${esc(e.message || e)}</div>`; }
}
addEventListener("hashchange", route);

/* ---------------- sign in ---------------- */
function signin() {
  setNav("");
  view.innerHTML = `
  <section class="signin">
    <div class="mark"><svg viewBox="0 0 40 40" aria-hidden="true"><ellipse cx="15" cy="17" rx="11" ry="7" transform="rotate(-25 15 17)" fill="var(--violet)"/><ellipse cx="24" cy="23" rx="10" ry="6" transform="rotate(30 24 23)" fill="var(--muted)" opacity=".9"/><ellipse cx="21" cy="12" rx="5" ry="3.2" transform="rotate(10 21 12)" fill="var(--ink-50)" opacity=".9"/></svg>majja3d</div>
    <h1>Walk around it. Get it in 3D.</h1>
    <p>Film a short loop around an object or a person. majja3d cuts it out of the background and builds a 3D scan you can spin, zoom and download. Your scans are private to your account.</p>
    <div class="row">
      ${api.demo ? `<button class="btn primary" id="go">Try the demo</button>` : `<button class="btn primary" id="go">${ICON.google}Continue with Google</button>`}
    </div>
    <p class="fine">${api.demo ? "Demo mode: no account, one sample scan, and uploads are simulated." : "We only use your Google name, email and picture to sign you in."}</p>
  </section>`;
  $("#go").onclick = async () => { try { await api.signIn(); if (api.demo) { location.hash = "#/scans"; route(); } } catch (e) { toast(e.message || "Sign-in failed"); } };
}

/* ---------------- scans ---------------- */
async function scans(tab) {
  setNav("scans");
  const all = await api.list();
  const inprog = all.filter(working), shown = tab === "progress" ? inprog : all;
  view.innerHTML = `
  <nav class="titles" aria-label="Scan lists">
    <a href="#/scans" ${tab === "all" ? 'aria-current="page"' : ""}>My scans${all.length ? `<span class="count">${all.length}</span>` : ""}</a>
    <a href="#/progress" ${tab === "progress" ? 'aria-current="page"' : ""}>In progress${inprog.length ? `<span class="count">${inprog.length}</span>` : ""}</a>
  </nav>
  ${shown.length ? `<div class="grid" id="grid"></div>` : empty(tab)}`;
  const g = $("#grid");
  if (g) for (const s of shown) g.append(await card(s));
  if (inprog.length) poll = setInterval(async () => {
    const now = await api.list();
    if (now.map(x => x.id + x.status).join() !== all.map(x => x.id + x.status).join()) { clearInterval(poll); scans(tab); }
  }, api.demo ? 1500 : 12000);
}
function empty(tab) {
  if (tab === "progress") return `<div class="empty"><h2>Nothing is processing</h2><p>Scans you start show up here until they're ready.</p><div class="row center"><a class="btn primary" href="#/upload">${ICON.upload}New scan</a></div></div>`;
  return `<div class="empty">
    <a class="drop" href="#/upload" aria-label="New scan"><span class="plus">${ICON.plus}</span></a>
    <h2>Make your first scan</h2>
    <p>Upload a 10 to 30 second video that circles one object or person.</p>
    <div class="row center"><a class="btn primary" href="#/upload">${ICON.upload}Upload a video</a></div>
  </div>`;
}
async function card(s) {
  const a = document.createElement("a"); a.className = "card"; a.href = "#/scan/" + encodeURIComponent(s.id);
  const thumb = s.thumb_path ? await api.thumbUrl(s) : "";
  const st = STATUS[s.status] || STATUS.failed;
  const sub = s.status === "done" ? `${ago(s.created_at)}${s.metrics?.splats ? " · " + Number(s.metrics.splats).toLocaleString() + " splats" : ""}` : s.status === "failed" ? "Open to see what went wrong" : `Started ${ago(s.created_at)}`;
  a.innerHTML = `${thumb ? `<img class="thumb" src="${esc(thumb)}" alt="" loading="lazy">` : `<div class="placeholder" style="background:radial-gradient(40% 30% at 35% 40%,rgba(123,92,255,.55),transparent),radial-gradient(35% 25% at 65% 60%,rgba(42,209,185,.4),transparent),var(--ink-2)"></div>`}
    <div class="shade"></div>${statusPill(s)}
    <div class="meta"><div class="name">${esc(s.title || "Untitled scan")}</div><div class="sub">${esc(sub)}</div>
    ${working(s) ? `<div class="bar"><b style="width:${Math.max(8, (st.step + 1) / STEPS.length * 100)}%"></b></div>` : ""}</div>`;
  return a;
}

/* ---------------- upload ---------------- */
function upload() {
  setNav("upload");
  view.innerHTML = `
  <div class="titles"><h1>New scan</h1></div>
  <div class="upload">
    <label class="dropzone" id="dz">
      <input type="file" id="file" accept="video/*">
      <div id="dzBody"><div class="plus" style="margin:0 auto 14px">${ICON.upload}</div><div class="big">Drop a video here</div><div class="small">or tap to choose one · MP4, MOV or WebM</div></div>
    </label>
    <form class="panel" id="form">
      <label class="field"><span>Name</span><input class="input" id="title" maxlength="60" placeholder="e.g. Desk mouse" required></label>
      <fieldset class="field" style="border:0;padding:0;margin:0"><legend style="font-weight:600;margin-bottom:8px">What are you scanning?</legend>
        <div class="seg">
          <label><input type="radio" name="subject" value="auto" checked><span>An object</span></label>
          <label><input type="radio" name="subject" value="person"><span>A person</span></label>
        </div>
        <small>For objects, majja3d finds the main thing in the video by itself.</small></fieldset>
      <fieldset class="field" style="border:0;padding:0;margin:0"><legend style="font-weight:600;margin-bottom:8px">Quality</legend>
        <div class="seg">
          <label><input type="radio" name="quality" value="quick"><span>Quick test</span></label>
          <label><input type="radio" name="quality" value="balanced" checked><span>Balanced</span></label>
          <label><input type="radio" name="quality" value="high"><span>High</span></label>
        </div>
        <small id="qHint">About 40 minutes once a GPU is free.</small></fieldset>
      <ul class="tips">
        <li>Walk a full circle around the subject at a steady pace.</li>
        <li>Keep the subject still. People should hold a pose, hands included.</li>
        <li>10 to 30 seconds is plenty. Longer clips are shrunk before upload.</li>
      </ul>
      <div class="field" id="prog" hidden><span id="progLabel">Uploading</span><div class="bar teal"><b id="progBar" style="width:0%"></b></div></div>
      <button class="btn primary" id="start" disabled>Start scan</button>
    </form>
  </div>`;
  const hints = { quick: "About 20 minutes once a GPU is free. Good for checking a video.", balanced: "About 40 minutes once a GPU is free.", high: "About 60 minutes once a GPU is free. Sharpest result." };
  view.querySelectorAll('input[name="quality"]').forEach(r => r.onchange = () => $("#qHint").textContent = hints[r.value]);
  let file = null; const dz = $("#dz");
  const pick = f => {
    if (!f || !f.type.startsWith("video/")) { toast("Choose a video file."); return; }
    file = f; const u = URL.createObjectURL(f);
    $("#dzBody").innerHTML = `<video src="${u}" muted playsinline autoplay loop></video><div class="small">${esc(f.name)} · ${mb(f.size)}${f.size > LIMITS.maxUploadMB * 1e6 ? " · will be shrunk to fit 50 MB" : ""}</div>`;
    if (!$("#title").value) $("#title").value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 60);
    $("#start").disabled = false;
  };
  $("#file").onchange = e => pick(e.target.files[0]);
  ["dragenter", "dragover"].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "drop"].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.remove("over"); }));
  dz.addEventListener("drop", e => pick(e.dataTransfer.files[0]));
  $("#form").onsubmit = async e => {
    e.preventDefault(); if (!file) return;
    const btn = $("#start"), bar = $("#progBar"), lab = $("#progLabel"); btn.disabled = true; $("#prog").hidden = false;
    const fd = new FormData(e.target);
    const settings = { subject: fd.get("subject"), quality: fd.get("quality") };
    try {
      let f = file;
      if (f.size > LIMITS.maxUploadMB * 1e6) {
        lab.textContent = "Shrinking the video to fit the upload limit. Keep this tab open.";
        f = await shrinkVideo(f, { maxMB: LIMITS.maxUploadMB - 5, onProgress: p => bar.style.width = Math.round(p * 100) + "%" });
      }
      lab.textContent = "Uploading"; bar.style.width = "0%";
      const id = await api.create({ title: $("#title").value.trim() || "Untitled scan", settings, file: f, onProgress: p => bar.style.width = Math.round(p * 100) + "%" });
      toast("Scan started. You can close this page; it keeps going.");
      location.hash = "#/scan/" + encodeURIComponent(id);
    } catch (err) { toast(err.message || String(err), 6000); btn.disabled = false; $("#prog").hidden = true; }
  };
}

/* ---------------- one scan ---------------- */
async function scan(id) {
  setNav("scans");
  const s = await api.get(id);
  if (!s) { view.innerHTML = `<div class="empty"><h2>Scan not found</h2><p>It may have been deleted, or it belongs to another account.</p><div class="row center"><a class="btn primary" href="#/scans">Back to my scans</a></div></div>`; return; }
  if (s.status !== "done") return workPage(s);

  document.body.classList.add("viewer-open"); liquid.pause();
  const m = s.metrics || {};
  view.innerHTML = `
  <div class="viewer"><canvas id="cv" aria-label="3D view of ${esc(s.title)}. Drag to orbit, scroll or pinch to zoom."></canvas></div>
  <div class="loading" id="ld"><div class="box"><div id="ldText">Loading the scan</div><div class="bar teal"><b id="ldBar" style="width:5%"></b></div></div></div>
  <div class="vtop">
    <div class="vtitle"><h1>${esc(s.title)}</h1><p>${esc(ago(s.created_at))}</p>
      <div class="metrics">${m.splats ? `<span><b>${Number(m.splats).toLocaleString()}</b> splats</span>` : ""}${m.psnr_core ? `<span>sharpness <b>${Number(m.psnr_core).toFixed(1)} dB</b></span>` : ""}${m.poses ? `<span>camera views <b>${esc(m.poses)}</b></span>` : ""}</div>
      <div class="variants" role="group" aria-label="Version">${VARIANTS.map(([k, label]) => `<button data-v="${k}" aria-pressed="false" ${hasVariant(s, k) ? "" : "disabled title=\"Not made for this scan\""}>${label}</button>`).join("")}</div>
      <p class="vhint" id="vhint"></p>
      ${s.note ? `<p class="vhint">${esc(s.note)}</p>` : ""}</div>
  </div>
  <div class="tools" role="toolbar" aria-label="View controls">
    <button data-t="spin" aria-pressed="false">Spin</button>
    <button data-t="flip" aria-pressed="false">Flip</button>
    <button data-t="points" aria-pressed="false">Points</button>
    <button id="reset">Reset view</button>
    <a id="dl" download="${esc((s.title || "scan").replace(/[^\w-]+/g, "_"))}.ply">Download</a>
    <button id="del">Delete</button>
  </div>`;
  $("#del").onclick = () => removeScan(s);
  const stateOf = () => viewer ? { ...viewer.state } : null;
  const load = async key => {
    view.querySelectorAll("[data-v]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === key)));
    $("#vhint").textContent = (VARIANTS.find(v => v[0] === key) || [])[2] || "";
    const keepView = stateOf();
    if (viewer) { viewer.destroy(); viewer = null; }
    const old = $("#cv"), cv = old.cloneNode(false); old.replaceWith(cv);   // a fresh canvas per model (WebGL contexts are not reused)
    let ld = $("#ld");
    if (!ld) { ld = document.createElement("div"); ld.className = "loading"; ld.id = "ld"; ld.innerHTML = '<div class="box"><div id="ldText">Loading</div><div class="bar teal"><b id="ldBar" style="width:5%"></b></div></div>'; view.append(ld); }
    const url = await api.plyUrl(s, key); $("#dl").href = url; $("#dl").download = `${(s.title || "scan").replace(/[^\w-]+/g, "_")}_${key}.ply`;
    try {
      viewer = await openViewer(cv, url, { flip: !!(s.flip ?? m.flip), onProgress: (p, got) => { $("#ldBar").style.width = Math.round((p ?? 0.5) * 100) + "%"; $("#ldText").textContent = `Loading ${key.replace("_", " ")} · ${mb(got)}`; } });
      if (keepView) { Object.assign(viewer.state, { yaw: keepView.yaw, pitch: keepView.pitch, dist: keepView.dist, panX: keepView.panX, panY: keepView.panY, spin: keepView.spin, spinA: keepView.spinA, flip: keepView.flip, points: keepView.points }); viewer.refresh(); }
      ld.remove();
      view.querySelectorAll("[data-t]").forEach(b => b.setAttribute("aria-pressed", String(!!viewer.state[b.dataset.t])));
    } catch (e) { $("#ldText").textContent = e.message || String(e); }
  };
  view.querySelectorAll("[data-t]").forEach(b => b.onclick = () => viewer && b.setAttribute("aria-pressed", String(viewer.toggle(b.dataset.t))));
  $("#reset").onclick = () => viewer && viewer.reset();
  view.querySelectorAll("[data-v]").forEach(b => b.onclick = () => !b.disabled && load(b.dataset.v));
  await load(hasVariant(s, "alpha_clean") ? "alpha_clean" : "alpha");
}
function workPage(s) {
  const st = STATUS[s.status] || STATUS.failed, failed = s.status === "failed";
  const idx = failed ? -1 : st.step;
  view.innerHTML = `
  <div class="titles"><h1>${esc(s.title || "Untitled scan")}</h1></div>
  <section class="work-panel">
    <div>${statusPill(s).replace('class="status', 'style="position:static" class="status')}</div>
    <ol class="steps" aria-label="Progress">${STEPS.map((n, i) => `<li class="${i < idx ? "ok" : i === idx ? "on" : ""}" ${i === idx ? 'aria-current="step"' : ""}>${esc(n)}</li>`).join("")}</ol>
    ${failed ? `<div class="notice err"><b>The scan stopped.</b> ${esc(s.error || "No reason was recorded.")}</div>` : `<p>${esc(waitText(s.status))}</p>`}
    <div class="row">
      ${failed ? `<button class="btn primary" id="retry">Try again</button>` : ""}
      <a class="btn" href="#/scans">Back to my scans</a>
      <button class="btn danger" id="del">Delete scan</button>
    </div>
  </section>`;
  $("#del").onclick = () => removeScan(s);
  const r = $("#retry"); if (r) r.onclick = async () => { await api.retry(s.id); toast("Started again."); route(); };
  if (!failed) poll = setInterval(async () => { const n = await api.get(s.id); if (!n || n.status !== s.status) { clearInterval(poll); route(); } }, api.demo ? 1000 : 10000);
}
function waitText(st) {
  return {
    uploading: "Uploading your video.",
    uploaded: "Your video is uploaded. The scan starts within about 10 minutes.",
    queued: "Waiting for a free GPU. At busy times this can take a while; you can close this page.",
    running: "Finding the camera path, cutting out the subject and training the 3D scan. This takes 15 to 50 minutes.",
    fetching: "Almost done: saving the scan to your account.",
  }[st] || "";
}
async function removeScan(s) {
  if (!(await confirmBox("Delete this scan?", `"${s.title}" and its video are removed from your account. This can't be undone.`, "Delete scan"))) return;
  try { await api.remove(s); toast("Scan deleted."); location.hash = "#/scans"; } catch (e) { toast(e.message || String(e)); }
}

/* ---------------- profile ---------------- */
async function profile() {
  setNav("profile");
  const u = api.user(), all = await api.list();
  const done = all.filter(s => s.status === "done").length;
  const used = all.reduce((t, s) => t + (s.ply_bytes || 0) + (s.video_bytes || 0), 0);
  view.innerHTML = `
  <section class="profile">
    <div class="avatar">${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : esc((u.name || "?")[0].toUpperCase())}</div>
    <div><h1>${esc(u.name)}</h1><div class="mail">${esc(u.email)}</div></div>
  </section>
  <section class="stats">
    <div class="stat"><span class="k">Scans</span><span class="v">${done}<small> ready</small></span></div>
    <div class="stat"><span class="k">In progress</span><span class="v">${all.length - done - all.filter(s => s.status === "failed").length}</span></div>
    <div class="stat"><span class="k">Storage used</span><span class="v">${mb(used)}</span><div class="bar teal"><b style="width:${Math.min(100, used / (LIMITS.storageMB * 1e6) * 100).toFixed(1)}%"></b></div><small style="color:var(--muted)">Videos and scans you keep. Delete old scans to free space.</small></div>
  </section>
  <div class="row">
    <button class="btn" id="out">Sign out</button>
    ${all.length ? `<button class="btn danger" id="wipe">Delete all my scans</button>` : ""}
  </div>`;
  $("#out").onclick = async () => { await api.signOut(); location.hash = "#/"; route(); };
  const w = $("#wipe"); if (w) w.onclick = async () => {
    if (!(await confirmBox("Delete all your scans?", `All ${all.length} scans and their videos are removed. This can't be undone.`, "Delete everything"))) return;
    for (const s of all) await api.remove(s);
    toast("All scans deleted."); profile();
  };
}

/* ---------------- boot ---------------- */
(async () => {
  try { api = await makeBackend(); }
  catch (e) { view.innerHTML = `<div class="notice err">Could not start: ${esc(e.message || e)}</div>`; return; }
  api.onAuth(() => route());
  route();
})();
