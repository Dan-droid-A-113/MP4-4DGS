import { makeBackend, STATUS, STEPS, VARIANTS, hasVariant } from "./backend.js";
import { openViewer, newState, BGS } from "./viewer.js";
import { renderHome } from "./home.js";
import { shrinkVideo } from "./shrink.js";
import { LIMITS } from "./config.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const view = $("#view");
let api, poll = 0, viewers = [], stopLoop = () => {}, stopHome = () => {};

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
function leaveViewer() { stopLoop(); for (const v of viewers) v && v.destroy(); viewers = []; document.body.classList.remove("viewer-open"); }
$("#theme").onclick = () => { const t = document.documentElement.dataset.theme === "light" ? "dark" : "light"; document.documentElement.dataset.theme = t; try { localStorage.setItem("majja3d-theme", t); } catch (e) {} };

/* ---------------- router ---------------- */
async function route() {
  clearInterval(poll); leaveViewer(); stopHome(); stopHome = () => {}; window.scrollTo(0, 0);
  const u = api.user(); paintUser(u);
  const [, page, id] = (location.hash || (u ? "#/scans" : "#/home")).split("/");
  if (!u || page === "home") return home(u);
  try {
    if (page === "upload") return await upload();
    if (page === "profile") return await profile();
    if (page === "scan" && id) return await scan(decodeURIComponent(id));
    return await scans();
  } catch (e) { view.innerHTML = `<div class="wrap"><div class="empty"><h3>Something went wrong</h3><p>${esc(e.message || e)}</p></div></div>`; }
}
addEventListener("hashchange", route);

/* ---------------- landing (signed out, or #/home) ---------------- */
function home(u) {
  $("#top").hidden = true;
  const go = async () => {
    if (u) { location.hash = "#/scans"; return; }
    try { await api.signIn(); if (api.demo) { location.hash = "#/scans"; route(); } } catch (e) { toast(e.message || "Sign-in failed"); }
  };
  stopHome = renderHome(view, { signedIn: !!u, start: go, demo: api.demo });
}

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
      <div class="btns">${s.status === "done" ? `<a class="btn sm primary" href="${href}">View 3D</a>` : `<a class="btn sm" href="${href}">Details</a>`}<span class="sp"></span><button class="btn sm danger" data-del>Delete</button></div>
    </div>`;
  c.querySelector("[data-del]").onclick = () => removeScan(s);
  return c;
}

/* ---------------- new scan (the laptop app's Pipeline tab, every option) ---------------- */
const el = (t, a = {}, ...kids) => { const e = t === "svg" ? document.createElementNS("http://www.w3.org/2000/svg", "svg") : document.createElement(t); for (const [k, v] of Object.entries(a)) { if (k === "class") e.setAttribute("class", v); else if (k === "html") e.innerHTML = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v); } for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c)); return e; };
const PRESETS = [
  { name: "Smoke test", v: { quick: true }, d: "120 frames, 3,000 steps. Checks that everything runs." },
  { name: "Object clip", v: { frames: 150, steps: 7000, eval: "strict" }, d: "The settings of our Objectron runs (E-011/E-012): 150 frames, 7,000 steps, strict evaluation." },
  { name: "Pair of objects", v: { frames: 150, steps: 7000, eval: "strict", instances: "all" }, d: "Same as Object clip, merging every detection so both objects are cut out." },
  { name: "Person", v: { target: "person" }, d: "Cuts out only the person (hands and hair included)." },
  { name: "High quality", v: { quality: "high" }, d: "400 frames, 30,000 steps, 600k splat cap. Long." },
];
const P = { schema: null, values: {} };
async function loadSchema() { if (!P.schema) { const r = await fetch("schema.json", { cache: "no-cache" }); if (!r.ok) throw new Error("Could not load the settings list."); P.schema = await r.json(); } return P.schema; }
const fields = () => P.schema.sections.flatMap(s => s.fields);
const defOf = f => f.default == null ? "" : f.default;
const isMod = f => { const v = P.values[f.key]; return f.type === "toggle" ? !!v !== !!f.default : String(v ?? "") !== String(defOf(f)); };
function resetValues() { P.values = {}; for (const f of fields()) P.values[f.key] = f.type === "toggle" ? !!f.default : defOf(f); }
function buildFlags(values) {   // same checks as server.build_flags; the worker runs the real one
  const flags = [];
  for (const f of fields()) {
    const v = values[f.key];
    if (f.type === "toggle") { if (v === true) flags.push(f.flag); continue; }
    if (v == null || v === "") continue;
    if (f.type === "select") { if (!f.options.includes(String(v))) throw new Error(`${f.label}: '${v}' is not one of ${f.options.join(", ")}`); if (String(v) !== String(f.default)) flags.push(`${f.flag}=${v}`); }
    else if (f.type === "number") {
      const n = Number(v); if (!isFinite(n) || (f.int && !Number.isInteger(n))) throw new Error(`${f.label}: '${v}' is not ${f.int ? "a whole number" : "a number"}`);
      if ((f.min != null && n < f.min) || (f.max != null && n > f.max)) throw new Error(`${f.label}: must be between ${f.min} and ${f.max}`);
      if (f.default == null || n !== Number(f.default)) flags.push(`${f.flag}=${n}`);
    } else { const s = String(v).trim(); if (s.length > 300) throw new Error(`${f.label}: at most 300 characters`); if (s && s !== String(f.default)) flags.push(`${f.flag}=${s}`); }
  }
  return flags;
}

/* tooltips */
const tip = $("#tip"); let tipTimer = null;
function tipHtml(kind, key) {
  if (kind === "stage") { const s = P.schema.stages.find(x => x.id === key); return `<div class="tt">${esc(s.label)} <code>${esc(s.id)}</code></div><p>${esc(s.info)}</p>`; }
  const f = fields().find(x => x.key === key), h = f.help || {};
  const rng = (f.min != null || f.max != null) ? ` · range ${f.min ?? ""}–${f.max ?? ""}` : (f.options ? ` · ${f.options.map(o => o || "none").join(" / ")}` : "");
  const def = f.type === "toggle" ? (f.default ? "on" : "off") : (f.default == null || f.default === "" ? "preset / auto" : f.default);
  return `<div class="tt">${esc(f.label)} <code>${esc(f.flag)}</code>${f.badge ? `<span class="badge">${esc(f.badge)}</span>` : ""}</div><p>${esc(h.what)}</p>` +
    (h.effect ? `<div class="ts"><i>What changes</i>${esc(h.effect)}</div>` : "") +
    (h.evidence ? `<div class="ts"><i>What we measured</i>${esc(h.evidence)}</div>` : "") +
    (f.locked ? `<div class="ts"><i>On this site</i>Always on: every scan also trains the RGB version so you can compare.</div>` : "") +
    `<div class="tf">default: ${esc(def)}${esc(rng)}</div>`;
}
function showTip(t) {
  if (!P.schema) return;
  tip.innerHTML = tipHtml(t.dataset.tk, t.dataset.tv);
  const r = t.getBoundingClientRect(), w = Math.min(340, innerWidth - 24); tip.style.width = w + "px";
  tip.style.visibility = "hidden"; tip.classList.add("on"); const h = tip.offsetHeight; tip.classList.remove("on"); tip.style.visibility = "";
  let x = r.right + 12; if (x + w > innerWidth - 12) x = Math.max(12, r.left - w - 12);
  if (x < 12 || (r.right + 12 + w > innerWidth - 12 && r.left - w - 12 < 12)) x = Math.max(12, Math.min(innerWidth - w - 12, r.left));
  let y = r.top + r.height / 2 - h / 2; y = Math.max(12, Math.min(innerHeight - h - 12, y));
  if (x < r.right && x + w > r.left && y < r.bottom && y + h > r.top) y = r.bottom + 10 + h < innerHeight ? r.bottom + 10 : Math.max(12, r.top - h - 10);
  tip.style.left = x + "px"; tip.style.top = y + "px"; tip.classList.add("on");
}
document.addEventListener("mouseover", e => { const t = e.target.closest("[data-tk]"); if (!t) return; clearTimeout(tipTimer); tipTimer = setTimeout(() => showTip(t), 90); });
document.addEventListener("mouseout", e => { if (e.target.closest("[data-tk]")) { clearTimeout(tipTimer); tip.classList.remove("on"); } });
document.addEventListener("focusin", e => { const t = e.target.closest("[data-tk]"); if (t) showTip(t); });
document.addEventListener("focusout", () => tip.classList.remove("on"));
addEventListener("scroll", () => tip.classList.remove("on"), true);
addEventListener("hashchange", () => tip.classList.remove("on"));
document.addEventListener("click", e => { const t = e.target.closest(".info[data-tk]"); if (t) { e.preventDefault(); showTip(t); } else tip.classList.remove("on"); });   // tap on phones

async function upload() {
  setNav("upload");
  await loadSchema(); resetValues();
  view.innerHTML = `
  <div class="wrap">
    <h1>Video in, 3D out.</h1>
    <p class="lead">Drop a video of an object or a person. majja3d finds the camera path, cuts the subject out of every frame and trains an alpha-aware Gaussian splat on a cloud GPU. Hover any <span class="info" style="vertical-align:-3px">i</span> to see what an option does and what we measured.</p>
    <div class="grid">
      <div class="stack">
        <label class="drop" id="drop">
          <div id="dropBody">${UPLOAD}<h3>Drop a video here</h3><p>mp4, mov or webm. It is stored in your private space; only you can see it.</p><span class="btn">Choose file</span></div>
          <input type="file" id="file" accept="video/*" hidden>
        </label>
        <div class="card"><div class="bd">
          <div class="lbl" style="margin-top:0">Name</div>
          <input type="text" id="title" maxlength="60" placeholder="e.g. Desk mouse">
          <div class="lbl">Presets</div>
          <div class="chips" id="presets"></div>
        </div></div>
        <div class="card"><div class="hd"><h2>Pipeline</h2><span class="sp"></span><span class="note" style="margin:0">Hover a step for what it does</span></div><div class="bd">
          <div class="track" id="track"></div>
        </div></div>
        <div id="sections" class="stack"></div>
      </div>
      <div class="aside">
        <div class="card">
          <div class="hd"><h2>Run</h2><span class="sp"></span><button class="btn sm" id="resetAll">Reset all</button></div>
          <div class="bd">
            <dl class="sum" id="sum"></dl>
            <div class="lbl">Command</div>
            <pre class="cmd" id="cmd"></pre>
            <div class="note" id="cmderr" hidden style="color:var(--red)"></div>
            <div id="prog" hidden style="margin-top:14px"><div class="lbl" id="progLabel" style="margin-top:0">Uploading</div><div class="bar"><i id="progBar"></i></div></div>
            <div style="margin-top:14px"><button class="btn primary big" id="start" disabled>Start scan</button></div>
            <div class="note" id="runnote">Add a video to start.</div>
          </div>
        </div>
      </div>
    </div>
  </div>`;
  let file = null, cmdOk = true;
  const setVal = (k, v) => { P.values[k] = v; refresh(); };
  function control(f) {
    const v = P.values[f.key];
    if (f.type === "toggle") return el("button", { class: "sw", type: "button", role: "switch", "aria-checked": String(!!v), "aria-label": f.label, disabled: !!f.locked, onclick: () => setVal(f.key, !P.values[f.key]) });
    if (f.type === "select") {
      if (f.options.length <= 3) return el("div", { class: "seg", role: "group", "aria-label": f.label }, f.options.map(o => el("button", { type: "button", "aria-pressed": String(String(v) === String(o)), onclick: () => setVal(f.key, o) }, o === "" ? "none" : o)));
      return el("select", { "aria-label": f.label, onchange: e => setVal(f.key, e.target.value) }, f.options.map(o => el("option", { value: o, selected: String(v) === String(o) }, o === "" ? "none" : o)));
    }
    if (f.type === "number") {
      const inp = el("input", { type: "number", value: v, min: f.min, max: f.max, step: f.step || (f.int ? 1 : "any"), placeholder: f.placeholder || "", "aria-label": f.label, oninput: e => { P.values[f.key] = e.target.value; light(); } });
      if (f.step && f.min != null && f.max != null && f.max - f.min <= 1.01) {
        const rg = el("input", { type: "range", min: f.min, max: f.max, step: f.step, value: v === "" ? defOf(f) : v, "aria-label": f.label + " slider", oninput: e => { P.values[f.key] = e.target.value; inp.value = e.target.value; light(); } });
        inp.addEventListener("input", () => { rg.value = inp.value; });
        return el("div", { class: "rng" }, rg, inp);
      }
      return inp;
    }
    return el("input", { type: "text", value: v, placeholder: f.placeholder || "", spellcheck: "false", "aria-label": f.label, oninput: e => { P.values[f.key] = e.target.value; light(); } });
  }
  const row = f => el("div", { class: "row" + (isMod(f) ? " chg" : ""), "data-key": f.key },
    el("div", { class: "rl" }, el("b", { "data-tk": "field", "data-tv": f.key }, f.label), el("button", { class: "info", type: "button", "data-tk": "field", "data-tv": f.key, "aria-label": "About " + f.label }, "i"),
      f.badge ? el("span", { class: "badge" }, f.badge) : null, f.locked ? el("span", { class: "badge", style: "color:var(--fg3);border-color:var(--line2)" }, "always on") : null,
      f.locked ? null : el("button", { class: "rst", type: "button", onclick: () => setVal(f.key, f.type === "toggle" ? !!f.default : defOf(f)) }, "Reset")),
    control(f));
  function buildSections() {
    const box = $("#sections"), open = {}; box.querySelectorAll("details").forEach(d => open[d.dataset.id] = d.open);
    box.replaceChildren(...P.schema.sections.map(sec => {
      const n = sec.fields.filter(isMod).length;
      return el("details", { class: "card sec", "data-id": sec.id, open: (open[sec.id] ?? sec.open) ? true : false },
        el("summary", {}, el("svg", { class: "chev", width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, html: '<path d="M9 6l6 6-6 6"/>' }),
          el("h2", {}, sec.title), el("p", {}, sec.desc), n ? el("span", { class: "mod" }, n + " changed") : null),
        ...sec.fields.map(row));
    }));
  }
  const buildTrack = () => $("#track").replaceChildren(...P.schema.stages.map((s, i) => el("div", { class: "stg", tabindex: "0", "data-tk": "stage", "data-tv": s.id, "aria-label": s.label }, el("div", { class: "c" }, String(i + 1)), el("div", { class: "t" }, s.label))));
  function summary() {
    const v = P.values, q = v.quality || "balanced", fr = v.frames || ({ fast: 150, balanced: 400, high: 400 }[q]), st = v.steps || ({ fast: 7000, balanced: 15000, high: 30000 }[q]);
    const rows = [["Video", file ? `${file.name} (${mb(file.size)}${file.size > LIMITS.maxUploadMB * 1e6 ? ", will be shrunk" : ""})` : "none"], ["Target", v.target || "auto"], ["Frames", v.quick ? "120" : fr], ["Steps", v.quick ? "3,000" : Number(st).toLocaleString()],
      ["Outputs", "alpha clean, alpha, rgb"], ["Evaluation", v.eval || "standard"], ["Runs on", "cloud GPU (Modal, else Kaggle)"]];
    $("#sum").replaceChildren(...rows.flatMap(([a, b]) => [el("dt", {}, a), el("dd", { title: String(b) }, String(b))]));
    let flags = []; try { flags = buildFlags(v); cmdOk = true; $("#cmderr").hidden = true; } catch (e) { cmdOk = false; $("#cmderr").hidden = false; $("#cmderr").textContent = e.message; }
    if (!flags.includes("--rgb-arm")) flags.push("--rgb-arm");
    $("#cmd").textContent = ["python tools/run_pipeline.py", file ? `"${file.name}"` : "<video>", ...flags].join(" ");
    $("#start").disabled = !file || !cmdOk;
  }
  function light() {   // typing in a box: update markers without rebuilding the inputs
    for (const f of fields()) { const r = view.querySelector(`.row[data-key="${f.key}"]`); r && r.classList.toggle("chg", isMod(f)); }
    view.querySelectorAll("details.sec").forEach(d => { const sec = P.schema.sections.find(s => s.id === d.dataset.id), n = sec.fields.filter(isMod).length, sm = d.querySelector("summary"); let m = sm.querySelector(".mod"); if (n && !m) { m = el("span", { class: "mod" }); sm.append(m); } if (m) { if (n) m.textContent = n + " changed"; else m.remove(); } });
    summary();
  }
  function refresh() { buildSections(); summary(); }
  $("#presets").replaceChildren(...PRESETS.map(p => el("button", { class: "chip", type: "button", title: p.d, onclick: () => { resetValues(); Object.assign(P.values, p.v); refresh(); toast(p.name + " applied"); } }, p.name)));
  $("#resetAll").onclick = () => { resetValues(); refresh(); toast("Settings reset"); };
  buildTrack(); refresh();

  const drop = $("#drop");
  const pick = f => {
    if (!f || !f.type.startsWith("video/")) { toast("Choose a video file."); return; }
    file = f; const u = URL.createObjectURL(f);
    $("#dropBody").innerHTML = `<video src="${u}" muted playsinline autoplay loop></video><div class="vid"><span class="nm">${esc(f.name)}</span><span class="meta">${mb(f.size)}</span></div><p style="margin:12px 0 0">Click or drop to choose another video.</p>`;
    if (!$("#title").value) $("#title").value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 60);
    $("#runnote").textContent = "You can close the page after the upload; the scan keeps going."; summary();
  };
  $("#file").onchange = e => pick(e.target.files[0]);
  ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", e => pick(e.dataTransfer.files[0]));
  $("#start").onclick = async () => {
    if (!file || !cmdOk) return;
    const btn = $("#start"), bar = $("#progBar"), lab = $("#progLabel"); btn.disabled = true; $("#prog").hidden = false;
    const v = { ...P.values };
    const settings = { values: v, quality: v.quick ? "quick" : (v.quality || "balanced"), subject: String(v.target || "auto").toLowerCase() === "person" ? "person" : "auto" };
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

/* ---------------- one scan (the laptop app's viewer, with Compare) ---------------- */
async function scan(id) {
  setNav("scans");
  const s = await api.get(id);
  if (!s) { view.innerHTML = `<div class="wrap"><div class="empty"><h3>Scan not found</h3><p>It may have been deleted, or it belongs to another account.</p><a class="btn" href="#/scans">Back to scans</a></div></div>`; return; }
  if (s.status !== "done") return workPage(s);

  document.body.classList.add("viewer-open");
  const m = s.metrics || {}, made = VARIANTS.filter(([k]) => hasVariant(s, k));
  const labelOf = k => (VARIANTS.find(v => v[0] === k) || [, k])[1];
  const opts = sel => VARIANTS.map(([k, label]) => `<option value="${k}"${k === sel ? " selected" : ""}${hasVariant(s, k) ? "" : " disabled"}>${label}${hasVariant(s, k) ? "" : " (not made)"}</option>`).join("");
  const first = made.length ? made[0][0] : "alpha", second = (made.find(([k]) => k !== first) || [first])[0];
  view.innerHTML = `
  <div id="stage"><div class="pane" id="p0"><canvas aria-label="3D view of ${esc(s.title)}"></canvas><span class="tag" id="t0"></span></div><div class="pane" id="p1" hidden><canvas aria-label="Second 3D view"></canvas><span class="tag" id="t1"></span></div></div>
  <div class="vbar">
    <a class="grp brand" href="#/scans" style="text-decoration:none" title="Back to scans">${CUBE(18)}majja3d</a>
    <div class="grp"><span class="vtitle">${esc(s.title)}</span><select id="f0" aria-label="Model">${opts(first)}</select><select id="f1" aria-label="Compare with" hidden>${opts(second)}</select></div>
    <div class="grp">
      <button class="b" id="cmp" aria-pressed="false" title="Show two versions side by side with one camera"${made.length < 2 ? " disabled" : ""}>Compare</button>
      <button class="b" data-t="spin" aria-pressed="false" title="Turntable">Spin</button>
      <button class="b" data-t="flip" aria-pressed="false" title="Flip the up axis if the model loads upside down">Flip up</button>
      <button class="b" data-t="points" aria-pressed="false" title="Show every splat as a dot">Points</button>
    </div>
    <div class="grp"><span class="vtitle" style="max-width:none">Size</span><input type="range" id="size" min="0.3" max="2.5" step="0.05" value="1" aria-label="Splat size"><button class="b" id="bg" title="Background">Black</button></div>
    <div class="grp">
      <button class="b" id="reset" title="Reset view">Reset</button>
      <button class="b" id="shot" title="Save a PNG of the view">Screenshot</button>
      <a class="b" id="dl" download>Download</a>
      <button class="b danger" id="del">Delete</button>
    </div>
  </div>
  <div id="vmsg"><div><b id="ldTitle">Loading</b><span id="ldText"></span><div class="bar2"><i id="ldBar"></i></div></div></div>
  <div id="vhelp">Drag to orbit · right-drag or two fingers to pan · scroll or pinch to zoom</div>
  <div id="vinfo"></div>`;
  const state = newState(!!(s.flip ?? m.flip)), V = [null, null], cur = [first, second];
  viewers = V;
  let alive = true; const loop = () => { if (!alive || !document.body.classList.contains("viewer-open")) return; if (state.spin) { state.spinA += 0.006; state.v++; } requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  stopLoop = () => { alive = false; };
  const comparing = () => !$("#p1").hidden;
  const info = () => {
    const n = k => m.counts?.[k] ?? (k === "alpha_clean" || !m.files ? m.splats : null);
    const parts = [0, 1].filter(i => i === 0 || comparing()).map(i => { const c = n(cur[i]); return c ? `${comparing() ? labelOf(cur[i]) + ": " : ""}${Number(c).toLocaleString()} splats` : ""; });
    const sh = V.some(v => v && v.hasSH) ? "" : " · colour without view-dependent shading";
    $("#vinfo").textContent = [...parts, m.psnr_core ? `core PSNR ${Number(m.psnr_core).toFixed(2)} dB` : "", m.poses ? `${m.poses}` : ""].filter(Boolean).join(" · ") + (V[0] ? sh : "");
    $("#t0").textContent = comparing() ? labelOf(cur[0]) : ""; $("#t1").textContent = labelOf(cur[1]);
    $("#t0").hidden = !comparing();
  };
  const load = async i => {
    const key = cur[i]; if (V[i]) { V[i].destroy(); V[i] = null; }
    const pane = $("#p" + i), old = pane.querySelector("canvas"), cv = old.cloneNode(false); old.replaceWith(cv);
    $("#vmsg").hidden = false; $("#ldTitle").textContent = "Loading " + labelOf(key); $("#ldBar").style.width = "0%";
    try {
      const url = await api.plyUrl(s, key);
      if (i === 0) { $("#dl").href = url; $("#dl").download = `${(s.title || "scan").replace(/[^\w-]+/g, "_")}_${key}.ply`; }
      const v = await openViewer(cv, url, { state, onProgress: (p, got) => { $("#ldBar").style.width = Math.round((p ?? 0.5) * 100) + "%"; $("#ldText").textContent = mb(got); } });
      if (!alive) return v.destroy();
      V[i] = v; $("#vmsg").hidden = true; info();
    } catch (e) { $("#ldTitle").textContent = "Could not load the scan"; $("#ldText").textContent = e.message || String(e); }
  };
  const press = () => view.querySelectorAll("[data-t]").forEach(b => b.setAttribute("aria-pressed", String(!!state[b.dataset.t])));
  view.querySelectorAll("[data-t]").forEach(b => b.onclick = () => { state[b.dataset.t] = !state[b.dataset.t]; state.v++; press(); });
  $("#size").oninput = e => { state.size = +e.target.value; state.v++; };
  $("#bg").onclick = () => { state.bg = (state.bg + 1) % BGS.length; state.v++; $("#bg").textContent = BGS[state.bg][0]; $("#stage").style.background = `rgb(${BGS[state.bg][1].map(c => Math.round(c * 255)).join(",")})`; };
  $("#reset").onclick = () => { Object.assign(state, { yaw: 0.6, pitch: 0.2, dist: 2.6, panX: 0, panY: 0, spinA: 0, size: 1 }); $("#size").value = 1; state.v++; };
  $("#shot").onclick = () => {
    const cvs = [...view.querySelectorAll("#stage .pane:not([hidden]) canvas")]; if (!cvs.length) return;
    const out = document.createElement("canvas"); out.width = cvs.reduce((t, c) => t + c.width, 0); out.height = Math.max(...cvs.map(c => c.height));
    const g = out.getContext("2d"); let x = 0; for (const c of cvs) { g.drawImage(c, x, 0); x += c.width; }
    out.toBlob(b => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = `majja3d-${(s.title || "scan").replace(/[^\w-]+/g, "_")}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }, "image/png");
  };
  $("#cmp").onclick = async () => {
    const on = !comparing(); $("#p1").hidden = !on; $("#f1").hidden = !on; $("#cmp").setAttribute("aria-pressed", String(on)); state.v++;
    if (on && !V[1]) await load(1); else if (!on && V[1]) { V[1].destroy(); V[1] = null; }
    info();
  };
  $("#f0").onchange = e => { cur[0] = e.target.value; load(0); };
  $("#f1").onchange = e => { cur[1] = e.target.value; load(1); };
  $("#del").onclick = () => removeScan(s);
  press(); await load(0);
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
        <dl class="sum"><dt>Status</dt><dd>${esc(st.label)}</dd><dt>Video</dt><dd>${mb(s.video_bytes)}</dd><dt>Outputs</dt><dd>alpha clean, alpha, rgb</dd><dt>Runs on</dt><dd>${(s.kaggle_name || "").startsWith("modal:") ? "Modal GPU" : s.kaggle_name ? "Kaggle GPU" : "cloud GPU"}</dd></dl>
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
    uploaded: "Your video is uploaded. The run starts within about 5 to 15 minutes.",
    queued: "Waiting for a GPU. On Modal this takes seconds; on Kaggle it can take a while at busy times. You can close this page.",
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
    <div class="btns" style="margin-top:16px"><button class="btn" id="out">Sign out</button><span class="sp"></span>${all.length ? `<button class="btn danger" id="wipe">Delete all my scans</button>` : ""}</div>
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
