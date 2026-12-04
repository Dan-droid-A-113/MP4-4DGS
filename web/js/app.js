import { makeBackend, STATUS, STEPS, VARIANTS, hasVariant } from "./backend.js";
import { openViewer } from "./viewer.js";
import { shrinkVideo } from "./shrink.js";
import { LIMITS } from "./config.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const view = $("#view");
let api, poll = 0, viewer = null;

const CUBE = (w = 18) => `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l8.5 4.9v9.2L12 21.5l-8.5-4.9V7.4z"/><path d="M12 12l8.5-4.6M12 12L3.5 7.4M12 12v9.5"/></svg>`;
const UPLOAD = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/></svg>';
const GOOGLE = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

/* ---------------- helpers ---------------- */
function toast(t, ms = 3200) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms); }
function confirmBox(title, text, yes) {
  const d = $("#confirm"); $("#cfTitle").textContent = title; $("#cfText").textContent = text; $("#cfYes").textContent = yes;
  d.showModal(); return new Promise(r => d.addEventListener("close", () => r(d.returnValue === "yes"), { once: true }));
}
const ago = iso => { const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago"; if (s < 86400) return Math.round(s / 3600) + " h ago"; return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); };
const mb = b => b ? (b / 1e6).toFixed(b > 1e8 ? 0 : 1) + " MB" : "0 MB";
const working = s => !["done", "failed"].includes(s.status);
const dotOf = s => s.status === "done" ? "ok" : s.status === "failed" ? "bad" : "run";
function setNav(name) { document.querySelectorAll("[data-nav]").forEach(a => a.dataset.nav === name ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")); }
function paintUser(u) {
  $("#top").hidden = !u; $("#demopill").hidden = !api.demo;
  const img = $("#navAvatar"); $("#navName").textContent = u ? u.name : "";
  if (u && u.avatar) { img.src = u.avatar; img.hidden = false; } else img.hidden = true;
}
function leaveViewer() { if (viewer) { viewer.destroy(); viewer = null; } document.body.classList.remove("viewer-open"); }
$("#theme").onclick = () => { const t = document.documentElement.dataset.theme === "light" ? "dark" : "light"; document.documentElement.dataset.theme = t; try { localStorage.setItem("majja3d-theme", t); } catch (e) {} };

/* ---------------- router ---------------- */
async function route() {
  clearInterval(poll); leaveViewer(); window.scrollTo(0, 0);
  const u = api.user(); paintUser(u);
  const [, page, id] = (location.hash || "#/scans").split("/");
  if (!u) return signin();
  try {
    if (page === "upload") return await upload();
    if (page === "profile") return await profile();
    if (page === "scan" && id) return await scan(decodeURIComponent(id));
    return await scans();
  } catch (e) { view.innerHTML = `<div class="wrap"><div class="empty"><h3>Something went wrong</h3><p>${esc(e.message || e)}</p></div></div>`; }
}
addEventListener("hashchange", route);

/* ---------------- sign in ---------------- */
function signin() {
  view.innerHTML = `
  <div class="wrap"><div class="signin">
    <div class="brand" style="margin-bottom:24px">${CUBE(22)}majja3d</div>
    <h1>Video in, 3D out.</h1>
    <p class="lead">Film a short loop around an object or a person. majja3d finds the camera path, cuts the subject out of every frame and trains an alpha-aware Gaussian splat. Your scans are private to your account.</p>
    <div class="card"><div class="bd">
      ${api.demo ? `<button class="btn primary big" id="go">Try the demo</button><div class="note">Demo mode: no account, one sample scan, and uploads are simulated.</div>`
        : `<button class="btn primary big" id="go"><span style="width:18px;height:18px;display:inline-flex">${GOOGLE}</span>Continue with Google</button><div class="note">Only your Google name, email and picture are used, to sign you in.</div>`}
    </div></div>
  </div></div>`;
  $("#go").onclick = async () => { try { await api.signIn(); if (api.demo) { location.hash = "#/scans"; route(); } } catch (e) { toast(e.message || "Sign-in failed"); } };
}

/* ---------------- scans (like the laptop app's Jobs tab) ---------------- */
async function scans() {
  setNav("scans");
  const all = await api.list();
  const inprog = all.filter(working), rest = all.filter(s => !working(s));
  view.innerHTML = `
  <div class="wrap">
    <h1>Scans</h1>
    <p class="lead">Everything you have scanned, newest first. Only you can see these.</p>
    ${all.length ? `
      ${inprog.length ? `<h2 class="sec-h">In progress</h2><div class="jobs" id="g1"></div>` : ""}
      ${rest.length ? `<h2 class="sec-h">${inprog.length ? "Finished" : ""}</h2><div class="jobs" id="g2"></div>` : ""}`
      : `<div class="empty"><h3>No scans yet</h3><p>Upload a 10 to 30 second video that circles one object or person.</p><a class="btn primary" href="#/upload">New scan</a></div>`}
  </div>`;
  for (const [gid, list] of [["#g1", inprog], ["#g2", rest]]) { const g = $(gid); if (g) for (const s of list) g.append(await card(s)); }
  if (inprog.length) poll = setInterval(async () => {
    const now = await api.list();
    if (now.map(x => x.id + x.status).join() !== all.map(x => x.id + x.status).join()) { clearInterval(poll); scans(); }
  }, api.demo ? 1500 : 12000);
}
async function card(s) {
  const c = document.createElement("div"); c.className = "card job";
  const thumb = s.thumb_path ? await api.thumbUrl(s) : "";
  const m = s.metrics || {}, st = STATUS[s.status] || STATUS.failed, href = "#/scan/" + encodeURIComponent(s.id);
  const kv = s.status === "done"
    ? `<div class="kv"><div><small>splats</small><span>${m.splats ? Number(m.splats).toLocaleString() : "–"}</span></div><div><small>core PSNR</small><span>${m.psnr_core ? Number(m.psnr_core).toFixed(2) + " dB" : "–"}</span></div><div><small>views</small><span>${esc(m.poses ? String(m.poses).replace(" frames", "") : "–")}</span></div></div>`
    : s.status === "failed" ? `<div class="sub" style="color:var(--red)">${esc(s.error || "The scan stopped.")}</div>`
    : `<div class="bar"><i style="width:${Math.max(8, (st.step + 1) / STEPS.length * 100)}%"></i></div>`;
  c.innerHTML = `
    <a class="img" href="${href}">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : esc(st.label)}</a>
    <div class="bd">
      <h3><span class="dot ${dotOf(s)}"></span><span>${esc(s.title || "Untitled scan")}</span><span class="sp"></span><span class="pill">${esc(st.label)}</span></h3>
      <div class="sub">${esc(ago(s.created_at))} · ${esc(s.settings?.subject === "person" ? "person" : "object")} · ${esc(s.settings?.quality || "balanced")}</div>
      ${kv}
      <div class="row">${s.status === "done" ? `<a class="btn sm primary" href="${href}">View 3D</a>` : `<a class="btn sm" href="${href}">Details</a>`}<span class="sp"></span><button class="btn sm danger" data-del>Delete</button></div>
    </div>`;
  c.querySelector("[data-del]").onclick = () => removeScan(s);
  return c;
}

/* ---------------- new scan (like the laptop app's Pipeline tab) ---------------- */
function upload() {
  setNav("upload");
  view.innerHTML = `
  <div class="wrap">
    <h1>Video in, 3D out.</h1>
    <p class="lead">Drop a video of an object or a person. majja3d finds the camera path, cuts the subject out of every frame and trains an alpha-aware Gaussian splat on a cloud GPU.</p>
    <div class="grid">
      <div class="stack">
        <label class="drop" id="drop">
          <div id="dropBody">${UPLOAD}<h3>Drop a video here</h3><p>mp4, mov or webm. It is stored in your private space; only you can see it.</p><span class="btn">Choose file</span></div>
          <input type="file" id="file" accept="video/*" hidden>
        </label>
        <div class="card">
          <div class="hd"><h2>Settings</h2></div>
          <div class="bd">
            <div class="lbl">Name</div>
            <input type="text" id="title" maxlength="60" placeholder="e.g. Desk mouse">
            <div class="lbl">What are you scanning?</div>
            <div class="seg" role="radiogroup" aria-label="Subject">
              <label><input type="radio" name="subject" value="auto" checked><span>An object</span></label>
              <label><input type="radio" name="subject" value="person"><span>A person</span></label>
            </div>
            <div class="lbl">Quality</div>
            <div class="seg" role="radiogroup" aria-label="Quality">
              <label><input type="radio" name="quality" value="quick"><span>Smoke test</span></label>
              <label><input type="radio" name="quality" value="balanced" checked><span>Balanced</span></label>
              <label><input type="radio" name="quality" value="high"><span>High quality</span></label>
            </div>
            <div class="note" id="qHint"></div>
            <div class="lbl">Tips</div>
            <ul class="tips"><li>Walk a full circle around the subject at a steady pace.</li><li>Keep the subject still; people should hold a pose, hands included.</li><li>10 to 30 seconds is plenty. Videos over 50 MB are shrunk before upload.</li></ul>
          </div>
        </div>
      </div>
      <div class="aside">
        <div class="card">
          <div class="hd"><h2>Run</h2></div>
          <div class="bd">
            <dl class="sum" id="sum"></dl>
            <div id="prog" hidden style="margin-top:14px"><div class="lbl" id="progLabel" style="margin-top:0">Uploading</div><div class="bar"><i id="progBar"></i></div></div>
            <div style="margin-top:14px"><button class="btn primary big" id="start" disabled>Start scan</button></div>
            <div class="note" id="runnote">Add a video to start.</div>
          </div>
        </div>
      </div>
    </div>
  </div>`;
  const hints = { quick: "About 20 minutes once a GPU is free. Checks that a video works.", balanced: "About 40 minutes once a GPU is free.", high: "About 60 minutes once a GPU is free. Sharpest result." };
  let file = null;
  const val = n => view.querySelector(`input[name="${n}"]:checked`).value;
  const sum = () => {
    $("#qHint").textContent = hints[val("quality")];
    const rows = [["Video", file ? file.name : "none"], ["Size", file ? mb(file.size) + (file.size > LIMITS.maxUploadMB * 1e6 ? " (will be shrunk)" : "") : "–"], ["Subject", val("subject") === "person" ? "person" : "object (auto)"], ["Quality", { quick: "smoke test", balanced: "balanced", high: "high" }[val("quality")]], ["Outputs", "alpha clean, alpha, rgb"], ["Runs on", "Kaggle GPU"]];
    $("#sum").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd title="${esc(v)}">${esc(v)}</dd>`).join("");
  };
  view.querySelectorAll('input[type="radio"]').forEach(r => r.onchange = sum); sum();
  const drop = $("#drop");
  const pick = f => {
    if (!f || !f.type.startsWith("video/")) { toast("Choose a video file."); return; }
    file = f; const u = URL.createObjectURL(f);
    $("#dropBody").innerHTML = `<video src="${u}" muted playsinline autoplay loop></video><div class="vid"><span class="nm">${esc(f.name)}</span><span class="meta">${mb(f.size)}</span></div><p style="margin:12px 0 0">Click or drop to choose another video.</p>`;
    if (!$("#title").value) $("#title").value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 60);
    $("#start").disabled = false; $("#runnote").textContent = "You can close the page after the upload; the scan keeps going."; sum();
  };
  $("#file").onchange = e => pick(e.target.files[0]);
  ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", e => pick(e.dataTransfer.files[0]));
  $("#start").onclick = async () => {
    if (!file) return;
    const btn = $("#start"), bar = $("#progBar"), lab = $("#progLabel"); btn.disabled = true; $("#prog").hidden = false;
    const settings = { subject: val("subject"), quality: val("quality") };
    try {
      let f = file;
      if (f.size > LIMITS.maxUploadMB * 1e6) {
        lab.textContent = "Shrinking the video to fit the upload limit. Keep this tab open.";
        f = await shrinkVideo(f, { maxMB: LIMITS.maxUploadMB - 5, onProgress: p => bar.style.width = Math.round(p * 100) + "%" });
      }
      lab.textContent = "Uploading"; bar.style.width = "0%";
      const id = await api.create({ title: $("#title").value.trim() || "Untitled scan", settings, file: f, onProgress: p => bar.style.width = Math.round(p * 100) + "%" });
      toast("Scan started.");
      location.hash = "#/scan/" + encodeURIComponent(id);
    } catch (err) { toast(err.message || String(err), 6000); btn.disabled = false; $("#prog").hidden = true; }
  };
}

/* ---------------- one scan ---------------- */
async function scan(id) {
  setNav("scans");
  const s = await api.get(id);
  if (!s) { view.innerHTML = `<div class="wrap"><div class="empty"><h3>Scan not found</h3><p>It may have been deleted, or it belongs to another account.</p><a class="btn" href="#/scans">Back to scans</a></div></div>`; return; }
  if (s.status !== "done") return workPage(s);

  document.body.classList.add("viewer-open");
  const m = s.metrics || {};
  const opts = VARIANTS.filter(([k]) => hasVariant(s, k));
  view.innerHTML = `
  <div id="stage"><canvas id="cv" aria-label="3D view of ${esc(s.title)}"></canvas></div>
  <div class="vbar">
    <a class="grp brand" href="#/scans" style="text-decoration:none" title="Back to scans">${CUBE(18)}majja3d</a>
    <div class="grp"><span class="vtitle">${esc(s.title)}</span><select id="variant" aria-label="Version">${opts.map(([k, label]) => `<option value="${k}">${label}</option>`).join("")}${VARIANTS.filter(([k]) => !hasVariant(s, k)).map(([k, label]) => `<option value="${k}" disabled>${label} (not made)</option>`).join("")}</select></div>
    <div class="grp">
      <button class="b" data-t="spin" aria-pressed="false" title="Turntable">Spin</button>
      <button class="b" data-t="flip" aria-pressed="false" title="Flip the up axis if the model loads upside down">Flip up</button>
      <button class="b" data-t="points" aria-pressed="false" title="Show every splat as a dot">Points</button>
    </div>
    <div class="grp">
      <button class="b" id="reset" title="Reset view">Reset</button>
      <a class="b" id="dl" download>Download</a>
      <button class="b danger" id="del">Delete</button>
    </div>
  </div>
  <div id="vmsg"><div><b id="ldTitle">Loading</b><span id="ldText"></span><div class="bar2"><i id="ldBar"></i></div></div></div>
  <div id="vhelp">Drag to orbit · right-drag or two fingers to pan · scroll or pinch to zoom</div>
  <div id="vinfo"></div>`;
  $("#del").onclick = () => removeScan(s);
  const info = key => {
    const n = m.counts?.[key] ?? (key === "alpha_clean" || !m.files ? m.splats : null);
    $("#vinfo").textContent = [n ? Number(n).toLocaleString() + " splats" : "", m.psnr_core ? `core PSNR ${Number(m.psnr_core).toFixed(2)} dB` : "", m.poses ? `${m.poses}` : ""].filter(Boolean).join(" · ");
  };
  const load = async key => {
    const keep = viewer ? { ...viewer.state } : null;
    if (viewer) { viewer.destroy(); viewer = null; }
    const old = $("#cv"), cv = old.cloneNode(false); old.replaceWith(cv);   // fresh canvas per model
    $("#vmsg").hidden = false; $("#ldTitle").textContent = "Loading " + (VARIANTS.find(v => v[0] === key) || [, key])[1];
    const url = await api.plyUrl(s, key); $("#dl").href = url; $("#dl").download = `${(s.title || "scan").replace(/[^\w-]+/g, "_")}_${key}.ply`;
    try {
      viewer = await openViewer(cv, url, { flip: !!(s.flip ?? m.flip), onProgress: (p, got) => { $("#ldBar").style.width = Math.round((p ?? 0.5) * 100) + "%"; $("#ldText").textContent = mb(got); } });
      if (keep) { Object.assign(viewer.state, { yaw: keep.yaw, pitch: keep.pitch, dist: keep.dist, panX: keep.panX, panY: keep.panY, spin: keep.spin, spinA: keep.spinA, flip: keep.flip, points: keep.points }); viewer.refresh(); }
      $("#vmsg").hidden = true; info(key);
      view.querySelectorAll("[data-t]").forEach(b => b.setAttribute("aria-pressed", String(!!viewer.state[b.dataset.t])));
    } catch (e) { $("#ldTitle").textContent = "Could not load the scan"; $("#ldText").textContent = e.message || String(e); }
  };
  view.querySelectorAll("[data-t]").forEach(b => b.onclick = () => viewer && b.setAttribute("aria-pressed", String(viewer.toggle(b.dataset.t))));
  $("#reset").onclick = () => viewer && viewer.reset();
  $("#variant").onchange = e => load(e.target.value);
  await load(opts.length ? opts[0][0] : "alpha");
}
function workPage(s) {
  const st = STATUS[s.status] || STATUS.failed, failed = s.status === "failed";
  const idx = failed ? -1 : st.step;
  view.innerHTML = `
  <div class="wrap">
    <h1>${esc(s.title || "Untitled scan")}</h1>
    <p class="lead">Started ${esc(ago(s.created_at))} · ${esc(s.settings?.subject === "person" ? "person" : "object")} · ${esc(s.settings?.quality || "balanced")}</p>
    <div class="grid">
      <div class="stack">
        <div class="card live">
          <div class="hd"><h2>${failed ? "Stopped" : "Live run"}</h2><span class="sp"></span><span class="pill"><span class="dot ${dotOf(s)}"></span>${esc(st.label)}</span></div>
          <div class="bd">
            <div class="track">${STEPS.map((n, i) => `<div class="stg ${i < idx ? "done" : i === idx ? "active" : ""}"><div class="c">${i + 1}</div><div class="t">${esc(n)}</div></div>`).join("")}</div>
            <div class="cap">${failed ? `<span style="color:var(--red)">${esc(s.error || "No reason was recorded.")}</span>` : esc(waitText(s.status))}</div>
          </div>
        </div>
      </div>
      <div class="aside"><div class="card"><div class="hd"><h2>Scan</h2></div><div class="bd">
        <dl class="sum"><dt>Status</dt><dd>${esc(st.label)}</dd><dt>Video</dt><dd>${mb(s.video_bytes)}</dd><dt>Outputs</dt><dd>alpha clean, alpha, rgb</dd><dt>Runs on</dt><dd>Kaggle GPU</dd></dl>
        <div style="margin-top:14px;display:grid;gap:8px">${failed ? `<button class="btn primary big" id="retry">Try again</button>` : ""}<a class="btn big" href="#/scans">Back to scans</a><button class="btn danger big" id="del">Delete scan</button></div>
      </div></div></div>
    </div>
  </div>`;
  $("#del").onclick = () => removeScan(s);
  const r = $("#retry"); if (r) r.onclick = async () => { await api.retry(s.id); toast("Started again."); route(); };
  if (!failed) poll = setInterval(async () => { const n = await api.get(s.id); if (!n || n.status !== s.status) { clearInterval(poll); route(); } }, api.demo ? 1000 : 10000);
}
function waitText(st) {
  return {
    uploading: "Uploading your video.",
    uploaded: "Your video is uploaded. The run starts within about 10 minutes.",
    queued: "Waiting for a free Kaggle GPU. At busy times this can take a while; you can close this page.",
    running: "Finding the camera path, cutting out the subject and training the splats (alpha and rgb). This takes 20 to 60 minutes.",
    fetching: "Almost done: saving the three versions of your scan.",
  }[st] || "";
}
async function removeScan(s) {
  if (!(await confirmBox("Delete this scan?", `"${s.title}" and its video are removed from your account. This can't be undone.`, "Delete scan"))) return;
  try { await api.remove(s); toast("Scan deleted."); if (location.hash === "#/scans") route(); else location.hash = "#/scans"; } catch (e) { toast(e.message || String(e)); }
}

/* ---------------- profile ---------------- */
async function profile() {
  setNav("profile");
  const u = api.user(), all = await api.list();
  const done = all.filter(s => s.status === "done").length, failed = all.filter(s => s.status === "failed").length;
  const used = all.reduce((t, s) => t + (s.ply_bytes || 0) + (s.video_bytes || 0), 0);
  view.innerHTML = `
  <div class="wrap" style="max-width:720px">
    <div class="who"><div class="avatar">${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : esc((u.name || "?")[0].toUpperCase())}</div><div><h1>${esc(u.name)}</h1><p>${esc(u.email)}</p></div></div>
    <div class="card"><div class="hd"><h2>Your scans</h2></div><div class="bd">
      <dl class="sum"><dt>Ready</dt><dd>${done}</dd><dt>In progress</dt><dd>${all.length - done - failed}</dd><dt>Failed</dt><dd>${failed}</dd><dt>Storage used</dt><dd>${mb(used)} of ${LIMITS.storageMB >= 1024 ? LIMITS.storageMB / 1024 + " GB" : LIMITS.storageMB + " MB"}</dd></dl>
      <div class="bar" style="margin-top:12px"><i style="width:${Math.min(100, used / (LIMITS.storageMB * 1e6) * 100).toFixed(1)}%"></i></div>
      <div class="note">Videos and the three versions of each scan count towards the space. Delete old scans to free it.</div>
    </div></div>
    <div class="row" style="margin-top:16px"><button class="btn" id="out">Sign out</button><span class="sp"></span>${all.length ? `<button class="btn danger" id="wipe">Delete all my scans</button>` : ""}</div>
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
  catch (e) { view.innerHTML = `<div class="wrap"><div class="empty"><h3>Could not start</h3><p>${esc(e.message || e)}</p></div></div>`; return; }
  api.onAuth(() => route());
  route();
})();
