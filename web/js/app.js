import { makeBackend, STATUS, STEPS, VARIANTS, hasVariant } from "./backend.js?v=20261231";
import { openViewer, newState, BGS } from "./viewer.js?v=20261231";
import { createPilot } from "./drone.js?v=20261231";
import { renderHome, PIPELINE } from "./home.js?v=20261231";
import { startFluid } from "./fluid.js?v=20261231";
import { shrinkVideo } from "./shrink.js?v=20261231";
import { openCapture, canCapture } from "./capture.js?v=20261231";
import { LIMITS, ADMIN_LOCK } from "./config.js?v=20261231";
import { adminUrl, fetchDashboard, dashboardHtml, reportCsv } from "./admin.js?v=20261231";

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const view = $("#view");
let api, poll = 0, viewers = [], stopLoop = () => {}, stopHome = () => {};

const CUBE = (w = 18) => `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l8.5 4.9v9.2L12 21.5l-8.5-4.9V7.4z"/><path d="M12 12l8.5-4.6M12 12L3.5 7.4M12 12v9.5"/></svg>`;
const UPLOAD = '<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/></svg>';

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
  $("#top").hidden = !u; $("#demopill").hidden = !(api.demo || api.demoData); $("#demopill").lastChild.textContent = api.demo ? "Demo mode" : "Uploads off";
  const img = $("#navAvatar"); $("#navName").textContent = u ? u.name : "";
  if (u && u.avatar) { img.src = u.avatar; img.hidden = false; } else img.hidden = true;
  const o = ownerOf(u); o.then(url => { if (owner.url === o) $("#navAdmin").hidden = !url; });
}
// The owner's dashboard exists only for the owner: its address opens with the owner's e-mail and nobody else's (admin.js).
let owner = { id: null, url: Promise.resolve(null) };
function ownerOf(u) {
  const id = u ? u.id + "|" + u.email : null;
  if (owner.id !== id) owner = { id, url: u ? adminUrl(u.email, ADMIN_LOCK) : Promise.resolve(null) };
  return owner.url;
}
/* dossier pieces (see DESIGN.md) */
const code = s => { let h = 0; for (const c of String(s.id || "")) h = (h * 31 + c.charCodeAt(0)) >>> 0; return ((s.title || "X").trim()[0] || "X").toUpperCase().replace(/[^A-Z0-9]/, "X") + "-" + String(h % 90 + 10); };
const rowsHtml = rows => `<dl class="rows">${rows.filter(Boolean).map(([k, v, cls]) => `<div${cls ? ` class="${cls}"` : ""}><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
const pips = (n, of = 3) => `<span class="pips" aria-label="${n} of ${of}">${Array.from({ length: of }, (_, i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</span>`;
const fidelity = psnr => !psnr ? 0 : psnr >= 30 ? 3 : psnr >= 26 ? 2 : 1;
const blocks = (frac, n = 12) => { const lit = frac > 0 ? Math.max(1, Math.round(frac * n)) : 0; return `<span class="blocks" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(frac * 100)}">${Array.from({ length: n }, (_, i) => `<i class="${i < lit ? "on" : ""}"></i>`).join("")}</span>`; };
const dmy = iso => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).toUpperCase();
const isRoom = s => s.settings?.subject === "room";
const subjOf = s => isRoom(s) ? "Room" : s.settings?.subject === "person" ? "Person" : s.settings?.values?.instances === "all" ? "Several objects" : "Object";
const outputsOf = s => isRoom(s) ? "Room clean · room" : "Alpha clean · alpha · RGB";
// a room has no cut-out: its two files are the whole room, with and without the cleanup
const variantName = (s, key, label) => isRoom(s) ? ({ alpha_clean: "Room clean", alpha: "Room" })[key] || label : label;
const qualOf = s => ({ quick: "Smoke test", fast: "Quick", balanced: "Standard", high: "High" })[s.settings?.quality || "balanced"] || s.settings?.quality;
const runsOn = s => (s.kaggle_name || "").startsWith("modal:") ? "Modal GPU" : s.kaggle_name ? "Kaggle GPU" : "Cloud GPU";
const panel = (title, body, { tag = "", cls = "", h = "h2" } = {}) => `<section class="panel ${cls}"><div class="p-hd"><${h}>${title}</${h}>${tag ? `<span class="p-tag">${tag}</span>` : ""}</div>${body}</section>`;
const pad2 = n => String(n).padStart(2, "0"), num = n => Number(n).toLocaleString("en-US");
const CURSOR = '<span class="cursor" aria-hidden="true">_</span>';
const LOADING = `<div class="wrap"><div class="boot" role="status"><p class="boot-t">Reading file${CURSOR}</p></div></div>`;
const notice = (title, text, tone = "") => `<div class="notice ${tone}" role="status"><h3><i class="led"></i>${esc(title)}</h3><p>${esc(text)}</p></div>`;

/* ---------------- live progress and holds ----------------
   While a scan runs, the GPU worker keeps metrics.progress current: { stage, index, of, step, steps, arm, at }.
   Older runs have no such report; they show the six coarse steps only. */
const liveOf = s => { const p = s.status === "running" && s.metrics && s.metrics.progress; return p && PIPELINE.some(x => x[0] === p.stage) ? p : null; };
const BASE = { uploading: .02, uploaded: .05, queued: .08, running: .1, fetching: .96, done: 1 };
function progressOf(s) {   // how far along the whole job is (0 to 1) and what to call this moment
  const st = STATUS[s.status] || STATUS.failed, p = liveOf(s);
  if (!p) return { frac: BASE[s.status] ?? 0, label: st.label, live: false, detail: "" };
  const i = PIPELINE.findIndex(x => x[0] === p.stage);
  let w = PIPELINE.slice(0, i).reduce((t, x) => t + x[3], 0), detail = "";
  if (p.stage === "train" && p.step != null) {   // two versions are trained one after the other: alpha, then RGB
    if (p.steps) w += PIPELINE[i][3] * Math.min(1, ((p.arm === 2 ? 1 : 0) + Math.min(1, p.step / p.steps)) / 2);
    detail = `${p.arm === 2 ? "RGB" : "Alpha"} version · step ${num(p.step)}${p.steps ? " of " + num(p.steps) : ""}`;
  }
  return { frac: BASE.running + (BASE.fetching - BASE.running) * Math.min(1, w), label: PIPELINE[i][1], live: true, index: i, detail, at: p.at };
}
const minsSince = iso => iso ? Math.max(0, (Date.now() - new Date(iso)) / 60000) : 0;
const span = m => m < 90 ? Math.round(m) + " min" : (m / 60).toFixed(m < 600 ? 1 : 0) + " h";
function holdOf(s) {   // a scan that has sat in one state for longer than it should: say so, and say what happens next
  const m = minsSince(s.updated_at || s.created_at), p = liveOf(s);
  if (s.status === "uploading" && m > 30) return { tag: "Upload stopped", title: "This upload did not finish", text: "The tab was closed or the connection dropped part-way. Delete this scan and upload the video again." };
  if (s.status === "uploaded" && m > 10) return { tag: "On hold", title: `Not picked up for ${span(m)}`, text: "New uploads are normally picked up within 2 minutes. A wait this long usually means the GPU service can't be reached, is paused, or is out of free credit. Your video is safe and the run starts by itself when the service is back, so there is no need to upload again." };
  if (s.status === "queued" && m > 15) return { tag: "On hold", title: `No GPU for ${span(m)}`, text: "A run was requested but no GPU has started it yet. It starts by itself when one is free." };
  if (s.status === "running" && p && p.at && minsSince(p.at) > 20) return { tag: "Quiet", title: `No report from the GPU for ${span(minsSince(p.at))}`, text: `The run last reported during "${PIPELINE.find(x => x[0] === p.stage)[1]}". A run that has died is marked failed within a few minutes; until then it may simply be on a slow step.` };
  if (s.status === "running" && !p && m > 200) return { tag: "Overdue", title: "Past the 3 hour limit", text: "This run should have ended by now. It is marked failed at the next check; then press Start again." };
  if (s.status === "fetching" && m > 20) return { tag: "On hold", title: `Saving for ${span(m)}`, text: "Saving normally takes a minute or two. If the run died here it is marked failed at the next check." };
  return null;
}
const sigOf = s => { const pr = progressOf(s), h = holdOf(s); return [s.status, s.title, Math.round(pr.frac * 100), pr.label, pr.detail, h ? h.title : "", s.error || "", s.thumb_path || "", pr.at ? Math.floor(minsSince(pr.at)) : ""].join("|"); };

function leaveViewer() { stopLoop(); for (const v of viewers) v && v.destroy(); viewers = []; document.body.classList.remove("viewer-open"); }

/* ---------------- a newer version of the site ----------------
   A tab left open, or one a phone brings back, keeps running the code it started with. Ask the server which version is current
   and reload when it is newer, but never while something would be lost: a chosen video, an upload, an open camera or a scan on screen. */
const BUILD = new URL(import.meta.url).searchParams.get("v");
let filmed = null;      // a recording whose upload page was left while it was being filmed (a swipe back, say): the page is opened again for it
let holding = false, busy = 0, askedAt = 0;      // holding: the upload page has a video in hand. busy: uploads and deletes still going, whatever page is open
async function freshen() {
  if (!BUILD || Date.now() - askedAt < 60000) return;
  askedAt = Date.now();
  try {
    const r = await fetch(location.pathname, { cache: "reload" }), now = r.ok && (await r.text()).match(/js\/app\.js\?v=(\w+)/)?.[1];      // "reload" also refreshes the browser's own copy
    if (!now || now === BUILD) return;
    if (holding || busy || filmed || document.querySelector("dialog[open]") || document.body.classList.contains("viewer-open")) { askedAt = 0; return; }
    if (sessionStorage.getItem("majja3d-tried") === now) return;      // reloaded for this one already: do not go round in circles
    sessionStorage.setItem("majja3d-tried", now); location.reload();
  } catch {}      // offline, or no session storage: carry on with what is here
}
let hidAt = 0;      // choosing a file or filming with the phone's own camera hides this page too: on the upload page only a long absence counts
addEventListener("visibilitychange", () => { if (document.hidden) hidAt = Date.now(); else if (!location.hash.startsWith("#/upload") || Date.now() - hidAt > 15 * 60000) freshen(); });

/* ---------------- router ---------------- */
let routed = 0, gen = 0;      // gen counts page renders: anything that finishes after the page changed checks it and stops
async function route() {
  const g = ++gen;
  await render(g);
  if (g !== gen) return;      // a newer navigation took over while this page was loading
  const t = view.querySelector("h1, .vtitle");
  document.title = (t && !document.body.classList.contains("home-open") ? t.textContent.trim() + " · " : "") + "majja3d";
  if (routed++) view.focus({ preventScroll: true });
}
async function render(g) {
  holding = false; clearInterval(poll); leaveViewer(); stopHome(); stopHome = () => {}; window.scrollTo(0, 0);
  const u = api.user(); paintUser(u);
  const [, page, id] = (location.hash || (u ? "#/scans" : "#/home")).split("/");
  bgFluid(!!u && page !== "home" && page !== "scan");
  if (!u || page === "home") return home(u);
  // the page paints once its data is in; if that takes a moment, say so instead of leaving the last page (or nothing) on screen
  const old = view.firstElementChild; if (old) old.setAttribute("data-old", "");
  const wait = setTimeout(() => { if (g === gen && (!view.firstElementChild || view.querySelector(":scope > [data-old]"))) view.innerHTML = LOADING; }, 250);
  try {
    if (page === "upload") return await upload(id);
    if (page === "profile") return await profile();
    if (page === "admin") return await admin();
    if (page === "scan" && id) return await scan(decodeURIComponent(id));
    return await scans();
  } catch (e) {
    if (g !== gen) return;
    view.innerHTML = `<div class="wrap"><div class="empty"><h1>Something went wrong</h1><p>${esc(e.message || e)}</p><button class="btn" id="again">Try again</button></div></div>`;
    $("#again").onclick = route;
  } finally { clearTimeout(wait); }
}
addEventListener("hashchange", () => { route(); freshen(); });

/* ---------------- fluid behind the app pages: the pointer stirs faint ink under the glass ---------------- */
let bgf = null, bgRaf = 0, bgPtr = null;
function bgFluid(on) {
  if (!on || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    if (bgf) { cancelAnimationFrame(bgRaf); bgf.destroy(); bgf = null; const c = $("#bgfluid"); c && c.remove(); }
    return;
  }
  if (bgf) return;
  const cv = document.createElement("canvas"); cv.id = "bgfluid"; cv.setAttribute("aria-hidden", "true"); document.body.prepend(cv);
  try { bgf = startFluid(cv); } catch (e) { bgf = null; }
  if (!bgf) { cv.remove(); return; }
  let last = performance.now();
  const loop = now => { bgRaf = requestAnimationFrame(loop); if (document.hidden) { last = now; return; } bgf.frame((now - last) / 1000); last = now; };
  bgRaf = requestAnimationFrame(loop);
}
addEventListener("pointermove", e => {
  if (!bgf) { bgPtr = null; return; }
  const x = e.clientX / innerWidth, y = 1 - e.clientY / innerHeight;
  if (bgPtr) { const vx = (x - bgPtr[0]) * 2600, vy = (y - bgPtr[1]) * 2600; if (Math.abs(vx) + Math.abs(vy) > 1) bgf.splat(x, y, vx, vy, 0.035); }
  bgPtr = [x, y];
}, { passive: true });

/* ---------------- landing (signed out, or #/home) ---------------- */
function home(u) {
  $("#top").hidden = true;
  const go = async () => {
    if (u) { location.hash = "#/scans"; return; }
    try { if (await api.signIn()) { location.hash = "#/scans"; route(); } } catch (e) { toast(e.message || "Sign-in failed"); }
  };
  stopHome = renderHome(view, { signedIn: !!u, start: go, demo: api.demo });
}

/* ---------------- scans: subjects on file ---------------- */
async function scans() {
  setNav("scans");
  const g = gen, all = await api.list();
  if (g !== gen) return;
  const inprog = all.filter(working), rest = all.filter(s => !working(s));
  view.innerHTML = `
  <div class="wrap">
    <div class="page-hd">
      <div><p class="eyebrow">Subjects on file · ${String(all.length).padStart(2, "0")}</p><h1>Scans</h1></div>
      ${all.length ? `<a class="btn primary" href="#/upload">New scan</a>` : ""}
    </div>
    ${all.length ? `
      ${inprog.length ? `<h2 class="group">In progress</h2><div class="files" id="g1"></div>` : ""}
      ${rest.length ? `<h2 class="group">On file</h2><div class="files" id="g2"></div>` : ""}`
      : panel("No subjects on file", api.canUpload === false
        ? `<div class="empty"><p>Nothing here yet. Uploads open once scan storage is connected; until then you can look through every setting on the New scan page.</p><a class="btn" href="#/upload">See the settings</a></div>`
        : `<div class="empty"><p>Walk slowly around an object or a person, or through a room, filming for 10 to 90 seconds. Then upload it here.</p><a class="btn primary" href="#/upload">Start a scan</a></div>`)}
  </div>`;
  const els = new Map(), sigs = new Map();
  for (const [gid, list] of [["#g1", inprog], ["#g2", rest]]) {
    const box = $(gid); if (!box) continue;
    for (const s of list) { const c = await card(s); if (g !== gen) return; box.append(c); els.set(s.id, c); sigs.set(s.id, sigOf(s)); }
  }
  // while anything is in progress: redraw only the cards that changed; rebuild the page when a scan changes group, appears or goes
  if (inprog.length) poll = setInterval(async () => {
    let now; try { now = await api.list(); } catch { return; }      // a dropped request: try again at the next tick
    if (g !== gen) return;
    if (now.length !== all.length || now.some((x, i) => x.id !== all[i].id || working(x) !== working(all[i]))) { clearInterval(poll); return scans(); }
    for (const s of now) {
      if (sigOf(s) === sigs.get(s.id)) continue;
      const c = await card(s); if (g !== gen) return;
      els.get(s.id).replaceWith(c); els.set(s.id, c); sigs.set(s.id, sigOf(s));
    }
  }, api.demo || api.demoData ? 1500 : 12000);
}
const SCOPE_WORD = { uploading: "Uplink", uploaded: "In line", queued: "GPU wait", running: "Building", fetching: "Saving" };
async function card(s) {
  const c = document.createElement("article"); c.className = "panel file";
  const thumb = s.thumb_path ? await api.thumbUrl(s) : "";
  const m = s.metrics || {}, st = STATUS[s.status] || STATUS.failed, href = "#/scan/" + encodeURIComponent(s.id);
  const f = fidelity(m.psnr_core), busy = working(s), pr = progressOf(s), hold = busy ? holdOf(s) : null;
  const body = s.status === "done" ? rowsHtml([
      ["Name", esc(s.title || "Untitled scan")],
      ["Captured", esc(dmy(s.created_at))],
      ["Splats", m.splats ? Number(m.splats).toLocaleString("en-US") : "–"],
      ["Core PSNR", m.psnr_core ? Number(m.psnr_core).toFixed(2) + " dB" : "–"],
      ["Fidelity", `<span title="From core PSNR: 30 dB and up is three, 26 dB and up is two">${pips(f)}</span>`],
    ])
    : s.status === "failed" ? rowsHtml([["Name", esc(s.title || "Untitled scan")], ["Started", esc(dmy(s.created_at))], ["Status", `<span class="bad">Stopped</span>`]]) + `<p class="file-err">${esc(whyOf(s) || "The scan stopped without a reason.")}</p>`
    : rowsHtml([["Name", esc(s.title || "Untitled scan")], ["Started", esc(ago(s.created_at))],
        ["Stage", pr.live ? `${esc(pr.label)}<small>${pr.index + 1} of ${PIPELINE.length}${pr.detail ? " · " + esc(pr.detail.split(" · ").pop()) : ""}</small>` : `${esc(st.label)}<small>step ${st.step + 1} of ${STEPS.length}</small>`],
        ["Progress", blocks(pr.frac, 10)]]);
  // no picture yet: a scope readout in its place (how far, which stage, or that the scan is on hold)
  const failed = s.status === "failed", cut = failed ? PIPELINE.find(x => x[0] === m.stopped_at) : null;
  const scope = () => `<a class="file-img scope${hold ? " hold" : failed ? " stop" : ""}" href="${href}" aria-label="Open ${esc(s.title || "scan")}">
      <span class="sc-c sc-tl">${failed ? "Run stopped" : pr.live ? `Stage ${pad2(pr.index + 1)}/${PIPELINE.length}` : `Step ${pad2(st.step + 1)}/${pad2(STEPS.length)}`}</span><span class="sc-c sc-tr">${esc(runsOn(s))}</span>
      <span class="sc-big">${failed ? "Stop" : hold ? "Hold" : pr.live ? `${Math.round(pr.frac * 100)}<i>%</i>` : esc(SCOPE_WORD[s.status] || st.label)}</span>
      <span class="sc-lbl">${failed ? (cut ? "At " + esc(cut[1]) : "No scan was made") : hold ? esc(hold.title) : esc(pr.label) + CURSOR}</span></a>`;
  c.innerHTML = `
    <div class="p-hd"><h3>Subject ${esc(code(s))}</h3><span class="p-tag ${s.status === "done" ? "ok" : s.status === "failed" ? "bad" : hold ? "warn" : "run"}"><i class="led"></i>${esc(hold ? hold.tag : st.label)}</span></div>
    ${busy || failed ? scope() : `<a class="file-img" href="${href}" aria-label="Open ${esc(s.title || "scan")}">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : `<span>${esc(st.label)}</span>`}</a>`}
    ${body}
    <div class="p-ft">${s.status === "done" ? `<a class="btn sm" href="${href}">View 3D</a>` : `<a class="btn sm" href="${href}">${s.status === "failed" ? "View details" : "View progress"}</a>`}<span class="sp"></span><button class="btn sm danger" data-del>Delete</button></div>`;
  c.querySelector("[data-del]").onclick = () => removeScan(s);
  return c;
}

/* ---------------- new scan (the laptop app's Pipeline tab, every option) ---------------- */
const el = (t, a = {}, ...kids) => { const e = t === "svg" ? document.createElementNS("http://www.w3.org/2000/svg", "svg") : document.createElement(t); for (const [k, v] of Object.entries(a)) { if (k === "class") e.setAttribute("class", v); else if (k === "html") e.innerHTML = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v); } for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c)); return e; };
const TIERS = [
  { id: "fast", name: "Quick", frames: 150, steps: 7000, splats: "300k", time: "≈ 20 min", note: "Draft quality. Good for checking a clip." },
  { id: "balanced", name: "Standard", frames: 400, steps: 15000, splats: "400k", time: "≈ 35 min", note: "Sharp enough for most objects.", rec: true },
  { id: "high", name: "High", frames: 400, steps: 30000, splats: "600k", time: "≈ 60 min", note: "Twice the training. Best detail." },
];
// what each choice does to the run (how), how to film it (tips), and the page's opening line (lead)
const KINDS = [
  { id: "object", name: "Object", note: "Cut out on its own, background removed (alpha)", cam: "Film the object", eg: "Desk mouse",
    how: "One thing on a table or the floor, cut out from its surroundings. You get the object on its own (alpha), plus an uncut RGB version to compare it with.",
    lead: "Film two slow loops around an object, the second one from higher up. Upload it here and the scan builds on a cloud GPU while you do something else.",
    tips: [["Two slow loops", "All the way round, then again from higher up, looking down. Fast moves blur the frames."], ["Fill the frame", "Keep the object centred and large in the picture."],
           ["Same surroundings", "The camera path is worked out from the background, so leave it as it is."], ["Even light", "No flash. Shiny or see-through things scan poorly."]] },
  { id: "person", name: "Person", note: "Hair, hands and clothes included", cam: "Film the person", eg: "Standing portrait",
    how: "A person standing still, cut out from the room. Hair, hands and clothes are kept. They have to hold still for the whole loop.",
    lead: "Film one slow loop around a person standing still. Upload it here and the scan builds on a cloud GPU while you do something else.",
    tips: [["One slow loop", "Walk all the way round at the same distance."], ["Head to feet", "Hold the phone upright so the whole person fits."],
           ["Holding still", "Arms slightly away from the body, eyes on one point."], ["Even light", "No flash, and no strong light behind them."]] },
  { id: "room", name: "Room", note: "The whole room, nothing cut out", cam: "Film the room", eg: "Living room",
    how: "A whole room with everything in it: walls, floor, furniture. Nothing is cut out, so the cut-out options under Advanced settings are ignored. You get the room, and a cleaned copy.",
    lead: "Film a room from many places in it: along the walls, phone level, then tilted up, then down. The camera on this page shows which parts are still missing.",
    tips: [["Walk the room", "Move along the walls, filming the far side. Turning on one spot gives no depth."], ["Three passes", "Phone level, then tilted up to the ceiling line, then down to the floor."],
           ["Slow and steady", "About one step a second. Fast turns blur the frames."], ["Still and lit", "Lights on, nobody walking through. Mirrors and windows scan poorly."]] },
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

async function upload(want) {
  setNav("upload");
  const g = gen; await loadSchema(); if (g !== gen) return;
  resetValues();
  view.innerHTML = `
  <div class="wrap">
    <div class="page-hd">
      <div><p class="eyebrow">New subject</p><h1>New scan</h1></div>
      <p class="lead" id="upLead"></p>
    </div>
    <div class="grid">
      <div class="stack">
        <section class="panel">
          <div class="p-hd"><h2 id="kindLbl">01 · What are you scanning?</h2></div>
          <div class="pad">
            <div class="choices three" role="radiogroup" aria-labelledby="kindLbl" id="kinds"></div>
            <p class="help" id="kindHelp"></p>
            <div id="whatWrap">
              <label class="fl" for="what">Describe it <span class="opt">optional</span></label>
              <input type="text" id="what" maxlength="80" placeholder="red mug" autocomplete="off">
              <p class="help">Helps the detector find the right thing. Leave empty to pick the most prominent object.</p>
            </div>
          </div>
        </section>

        <section class="panel">
          <div class="p-hd"><h2>02 · Video</h2><span class="p-tag" id="vidTag"><i class="led"></i>Waiting</span></div>
          <label class="bay" id="drop">
            <input type="file" id="file" accept="video/*" class="vh">
            <span class="ret" aria-hidden="true"></span>
            <div class="bay-body" id="dropBody">
              ${UPLOAD}
              <p class="bay-title"><span class="idle">Drop a video here</span><span class="drag">Release to load</span></p>
              <p class="bay-note">mp4, mov or webm · 10 to 90 seconds works best · over ${LIMITS.maxUploadMB} MB is shrunk in your browser</p>
              <span class="btn">Choose file</span>
            </div>
          </label>
          <div class="bay-alt" id="camRow" hidden><button class="btn" id="cam" type="button"></button><p class="help">Opens this device's camera with a guide that tells you which way to go and what is still missing. Best on a phone.</p></div>
          <ol class="tips" aria-label="Filming notes" id="tips"></ol>
          <div class="pad name-row"><label class="fl" for="title">Name this scan</label>
            <input type="text" id="title" maxlength="60" placeholder="Desk mouse" autocomplete="off"></div>
        </section>

        <section class="panel">
          <div class="p-hd"><h2>03 · Quality</h2><span class="p-tag">Estimates, plus any queue</span></div>
          <div class="pad"><div class="choices three" role="radiogroup" aria-label="Quality" id="tiers"></div></div>
        </section>

        <details class="panel adv" id="adv">
          <summary class="p-hd"><span>04 · Advanced settings</span><span class="p-tag" id="advTag">25 options · defaults</span><svg class="chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></summary>
          <div class="pad adv-intro"><p class="help">Every pipeline option from the laptop app. The defaults worked on every clip we tried. Hover or tap <span class="info" aria-hidden="true">i</span> for what an option does and what we measured.</p><button class="btn sm" id="resetAll" type="button">Reset all</button></div>
          <div id="sections"></div>
          <div class="pad"><p class="fl">Command</p><pre class="cmd" id="cmd"></pre><p class="help bad" id="cmderr" hidden></p></div>
        </details>
      </div>

      <aside class="aside">
        <section class="panel sheet">
          <div class="p-hd"><h2>Run sheet</h2><span class="p-tag" id="sheetTag"><i class="led"></i>Not ready</span></div>
          <dl class="rows" id="sum"></dl>
          <div class="pad">
            <div id="prog" hidden><p class="fl" id="progLabel">Uploading</p><div id="progBar"></div></div>
            <button class="btn primary big" id="start" disabled>Start scan</button>
            <p class="help" id="runnote">Add a video to start.</p>
          </div>
        </section>
      </aside>
    </div>
  </div>`;
  let file = null, dur = 0, cmdOk = true, kind = KINDS.some(k => k.id === want) ? want : "object";      // #/upload/room opens with Room chosen
  const setVal = (k, v) => { P.values[k] = v; refresh(); };
  // segmented meter: drag it, click it, or use the arrow keys; the box beside it takes an exact number.
  // Wide ranges (frames, steps, splats) move on a log scale so the small values are not crammed into one block.
  const PRESET = { frames: t => t.frames, steps: t => t.steps, max_splats: t => parseInt(t.splats) * 1000 };
  function meter(f, inp) {
    const N = 24, log = f.min > 0 && f.max / f.min >= 20;
    const toT = x => Math.max(0, Math.min(1, log ? Math.log(x / f.min) / Math.log(f.max / f.min) : (x - f.min) / (f.max - f.min)));
    const fromT = t => {
      let x = log ? f.min * Math.pow(f.max / f.min, t) : f.min + t * (f.max - f.min);
      if (f.step) x = +(Math.round(x / f.step) * f.step).toFixed(4);
      else { const q = Math.pow(10, Math.max(0, Math.floor(Math.log10(Math.max(1, x))) - 1)); x = Math.round(x / q) * q; }
      return Math.min(f.max, Math.max(f.min, x));
    };
    const preset = () => { const t = TIERS.find(t => t.id === quality()) || TIERS[1]; return PRESET[f.key] ? PRESET[f.key](t) : (f.default === "" || f.default == null ? null : +f.default); };
    const bar = el("div", { class: "meter", role: "slider", tabindex: "0", "aria-label": f.label, "aria-valuemin": f.min, "aria-valuemax": f.max });
    const paint = () => {
      const raw = P.values[f.key], empty = raw === "" || raw == null, val = empty ? preset() : +raw, on = val == null ? 0 : Math.max(1, Math.round(toT(val) * N));
      bar.innerHTML = Array.from({ length: N }, (_, i) => `<i${i < on ? ' class="on"' : ""}></i>`).join("");
      bar.classList.toggle("pre", empty);
      bar.setAttribute("aria-valuenow", val ?? f.min); bar.setAttribute("aria-valuetext", empty ? `preset${val != null ? ", " + val : ""}` : String(val));
    };
    const set = x => { P.values[f.key] = String(x); inp.value = x; paint(); light(); };
    const cur = () => { const raw = P.values[f.key]; return raw === "" || raw == null ? (preset() ?? f.min) : +raw; };
    const at = e => { const r = bar.getBoundingClientRect(); set(fromT((e.clientX - r.left) / r.width)); };
    bar.addEventListener("pointerdown", e => { bar.setPointerCapture(e.pointerId); bar.focus(); at(e); });
    bar.addEventListener("pointermove", e => { if (bar.hasPointerCapture(e.pointerId)) at(e); });
    bar.addEventListener("keydown", e => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 }[e.key];
      if (d) { e.preventDefault(); const t = toT(cur()), n = fromT(Math.max(0, Math.min(1, t + d / N))); set(n === cur() ? fromT(Math.max(0, Math.min(1, t + 2 * d / N))) : n); }
      else if (e.key === "Home" || e.key === "End") { e.preventDefault(); set(e.key === "Home" ? f.min : f.max); }
    });
    inp.oninput = e => { P.values[f.key] = e.target.value; paint(); light(); };
    paint();
    return bar;
  }
  function control(f) {
    const v = P.values[f.key];
    if (f.type === "toggle") return el("button", { class: "sw", type: "button", role: "switch", "aria-checked": String(!!v), "aria-label": f.label, disabled: !!f.locked, onclick: () => setVal(f.key, !P.values[f.key]) }, el("span", {}, v ? "On" : "Off"));
    if (f.type === "select") {
      if (f.options.length <= 3) return el("div", { class: "seg", role: "group", "aria-label": f.label }, f.options.map(o => el("button", { type: "button", "aria-pressed": String(String(v) === String(o)), onclick: () => setVal(f.key, o) }, o === "" ? "none" : o)));
      return el("select", { "aria-label": f.label, onchange: e => setVal(f.key, e.target.value) }, f.options.map(o => el("option", { value: o, selected: String(v) === String(o) }, o === "" ? "none" : o)));
    }
    if (f.type === "number") {
      const inp = el("input", { type: "number", value: v, min: f.min, max: f.max, step: f.step || (f.int ? 1 : "any"), placeholder: f.placeholder || "preset", "aria-label": f.label + " value" });
      if (f.min == null || f.max == null) { inp.oninput = e => { P.values[f.key] = e.target.value; light(); }; return inp; }
      return el("div", { class: "rng" }, meter(f, inp), inp);
    }
    return el("input", { type: "text", value: v, placeholder: f.placeholder || "", spellcheck: "false", "aria-label": f.label, oninput: e => { P.values[f.key] = e.target.value; light(); } });
  }
  const row = f => el("div", { class: "row" + (isMod(f) ? " chg" : ""), "data-key": f.key },
    el("div", { class: "rl" }, el("span", { class: "rn", "data-tk": "field", "data-tv": f.key }, f.label), el("button", { class: "info", type: "button", "data-tk": "field", "data-tv": f.key, "aria-label": "About " + f.label, "aria-describedby": "tip" }, "i"),
      f.badge ? el("span", { class: "badge" }, f.badge) : null, f.locked ? el("span", { class: "badge" }, "always on") : null,
      f.locked ? null : el("button", { class: "rst", type: "button", "aria-label": "Reset " + f.label, onclick: () => setVal(f.key, f.type === "toggle" ? !!f.default : defOf(f)) }, "Reset")),
    control(f));
  function buildSections() {
    const box = $("#sections"), open = {}; box.querySelectorAll("details").forEach(d => open[d.dataset.id] = d.open);
    box.replaceChildren(...P.schema.sections.map(sec => {
      const n = sec.fields.filter(isMod).length;
      return el("details", { class: "sec", "data-id": sec.id, open: (open[sec.id] ?? false) ? true : false },
        el("summary", {}, el("svg", { class: "chev", "aria-hidden": "true", width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, html: '<path d="M9 6l6 6-6 6"/>' }),
          el("span", { class: "sec-t" }, sec.title), el("span", { class: "sec-d" }, sec.desc), n ? el("span", { class: "mod" }, n + " changed") : null),
        ...sec.fields.map(row));
    }));
  }
  // one tab stop per group; arrow keys move the choice (the radio-group pattern)
  const choice = (list, cur, name, on) => list.map((t, i) => el("button", { type: "button", class: "choice" + (t.rec ? " rec" : ""), role: "radio", "aria-checked": String(cur === t.id), tabindex: cur === t.id ? "0" : "-1", "data-id": t.id, onclick: () => on(t.id),
      onkeydown: e => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); on(list[(i + d + list.length) % list.length].id); } },
    el("span", { class: "ch-top" }, el("i", { class: "mark", "aria-hidden": "true" }), el("span", { class: "ch-name" }, t.name), t.rec ? el("span", { class: "ch-rec" }, "Recommended") : null),
    t.time ? el("span", { class: "ch-big" }, t.time) : null,
    t.frames ? el("span", { class: "ch-meta" }, `${t.frames} frames · ${t.steps.toLocaleString("en-US")} steps · ${t.splats} splats`) : null,
    el("span", { class: "ch-note" }, t.note)));
  const quality = () => P.values.quick ? "quick" : (P.values.quality || "balanced");
  function paintChoices() {
    $("#tiers").replaceChildren(...choice(TIERS, quality(), "tier", id => { P.values.quick = false; P.values.quality = id; refresh(); }));
    $("#kinds").replaceChildren(...choice(KINDS, kind, "kind", id => { kind = id; applyKind(); refresh(); }));
    const k = KINDS.find(x => x.id === kind);
    $("#whatWrap").hidden = kind === "person" || kind === "room";
    $("#cam").textContent = k.cam; $("#title").placeholder = k.eg; $("#kindHelp").textContent = k.how; $("#upLead").textContent = k.lead;
    $("#tips").innerHTML = k.tips.map(([b, t]) => `<li><b>${esc(b)}</b><span>${esc(t)}</span></li>`).join("");
  }
  function applyKind() {
    const what = $("#what").value.trim();
    if (kind === "person") { P.values.target = "person"; P.values.instances = "best"; }
    else if (kind === "room") { P.values.target = "auto"; P.values.instances = "best"; }
    else { P.values.target = what || "auto"; P.values.instances = "best"; }
  }
  // the worker drops the cut-out options for a room and adds --scene=room (cloud/supabase_worker.py args_for); show the same command here
  const ROOM_DROP = ["--target", "--instances", "--hint-engine", "--min-detect", "--hint-quality", "--matte-scale", "--despill", "--crop", "--rgb-arm", "--keep-bad"];
  const flagsFor = v => { let f = buildFlags(v); if (kind === "room") f = f.filter(x => !ROOM_DROP.includes(x.split("=")[0])).concat("--scene=room"); else if (!f.includes("--rgb-arm")) f.push("--rgb-arm"); return f; };
  $("#what").addEventListener("input", () => { P.values.target = $("#what").value.trim() || "auto"; light(); });      // leaves Instances as set under Advanced
  function summary() {
    const v = P.values, q = v.quality || "balanced", fr = v.frames || ({ fast: 150, balanced: 400, high: 400 }[q]), st = v.steps || ({ fast: 7000, balanced: 15000, high: 30000 }[q]);
    const tier = TIERS.find(t => t.id === q);
    const rows = [
      ["Video", file ? `${esc(file.name)}<small>${mb(file.size)}${dur ? " · " + Math.round(dur) + " s" : ""}${file.size > LIMITS.maxUploadMB * 1e6 ? " · will be shrunk" : ""}</small>` : `<span class="dim">None yet</span>`],
      ["Subject", esc(KINDS.find(k => k.id === kind).name + (kind !== "person" && v.target && v.target !== "auto" ? " · " + v.target : ""))],
      ["Quality", esc(v.quick ? "Smoke test" : tier ? tier.name : q)],
      ["Frames", esc(String(v.quick ? 120 : fr))],
      ["Steps", esc(v.quick ? "3,000" : Number(st).toLocaleString("en-US"))],
      ["Outputs", kind === "room" ? "Room clean · room" : "Alpha clean · alpha · RGB"],
      ["Time", esc(v.quick ? "≈ 15 min" : tier ? tier.time : "–")],
      ["Runs on", "Cloud GPU"],
    ];
    $("#sum").innerHTML = rows.map(([k, val]) => `<div><dt>${k}</dt><dd>${val}</dd></div>`).join("");
    let flags = []; try { flags = flagsFor(v); cmdOk = true; $("#cmderr").hidden = true; } catch (e) { cmdOk = false; $("#cmderr").hidden = false; $("#cmderr").textContent = e.message; }
    $("#cmd").textContent = ["python tools/run_pipeline.py", file ? `"${file.name}"` : "<video>", ...flags].join(" ");
    const ready = !!file && cmdOk && api.canUpload !== false;
    if (api.canUpload === false) $("#runnote").textContent = "Uploads are off until scan storage is connected. Every setting can still be tried.";
    $("#start").disabled = !ready;
    $("#sheetTag").className = "p-tag " + (ready ? "ok" : "");
    $("#sheetTag").innerHTML = `<i class="led"></i>${ready ? "Ready" : api.canUpload === false ? "Uploads off" : file ? "Check settings" : "Not ready"}`;
    const n = fields().filter(isMod).filter(f => !["quality", "quick", "target"].includes(f.key)).length;
    $("#advTag").textContent = `25 options · ${n ? n + " changed" : "defaults"}`;
  }
  function light() {   // typing in a box: update markers without rebuilding the inputs
    for (const f of fields()) { const r = view.querySelector(`.row[data-key="${f.key}"]`); r && r.classList.toggle("chg", isMod(f)); }
    view.querySelectorAll("details.sec").forEach(d => { const sec = P.schema.sections.find(s => s.id === d.dataset.id), n = sec.fields.filter(isMod).length, sm = d.querySelector("summary"); let m = sm.querySelector(".mod"); if (n && !m) { m = el("span", { class: "mod" }); sm.append(m); } if (m) { if (n) m.textContent = n + " changed"; else m.remove(); } });
    summary();
  }
  // controls are rebuilt on every change; put keyboard focus back on the same control afterwards
  function keepFocus(fn) {
    const a = document.activeElement, r = a && a !== document.body && a.closest ? a.closest(".row[data-key], details.sec, #tiers, #kinds") : null;
    if (!r) return fn();
    const key = r.matches(".row") ? `.row[data-key="${r.dataset.key}"]` : r.matches(".sec") ? `details.sec[data-id="${r.dataset.id}"]` : "#" + r.id;
    const lab = a.getAttribute("aria-label"), seg = a.closest(".seg"), segI = seg ? [...seg.children].indexOf(a) : -1, isSum = a.tagName === "SUMMARY";
    fn();
    const n = view.querySelector(key); if (!n) return;
    let t = r.matches("#tiers, #kinds") ? n.querySelector('[aria-checked="true"]')
      : isSum ? n.querySelector(":scope > summary")
      : lab ? n.querySelector(`[aria-label="${CSS.escape(lab)}"]`)
      : seg ? n.querySelector(".seg")?.children[segI] : null;
    if (!t || !t.getClientRects().length) t = n.querySelector("select, input, .sw, .seg button, summary");
    t && t.focus();
  }
  function refresh() { keepFocus(() => { buildSections(); paintChoices(); summary(); }); }
  $("#resetAll").onclick = () => { resetValues(); $("#what").value = ""; applyKind(); refresh(); toast("Settings reset."); };
  applyKind(); refresh();

  const drop = $("#drop");
  const pick = f => {
    if (!f) return;
    if (!f.type.startsWith("video/")) { drop.classList.add("err"); $("#vidTag").innerHTML = '<i class="led"></i>Not a video'; $("#vidTag").className = "p-tag bad"; toast("That file isn't a video. Choose an mp4, mov or webm."); return; }
    drop.classList.remove("err");
    holding = true; file = f; dur = 0; const u = URL.createObjectURL(f);
    $("#dropBody").innerHTML = `<div class="rec"><video src="${u}" muted playsinline autoplay loop></video><span class="rec-l"><i class="led"></i>REC</span><span class="rec-r" id="recDur">--:--</span></div>
      <dl class="rows tight"><div><dt>File</dt><dd>${esc(f.name)}</dd></div><div><dt>Size</dt><dd>${mb(f.size)}</dd></div><div><dt>Length</dt><dd id="lenCheck">Reading…</dd></div></dl>
      <p class="bay-note">Click or drop to choose another video.</p>`;
    const vid = $("#dropBody video");
    vid.addEventListener("loadedmetadata", () => {
      dur = vid.duration || 0; const mm = Math.floor(dur / 60), ss = Math.round(dur % 60);
      $("#recDur").textContent = `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
      const lc = $("#lenCheck");
      if (dur && dur < 8) { lc.innerHTML = `<span class="warn">${Math.round(dur)} s · short, may give few views</span>`; }
      else if (dur > 120) { lc.innerHTML = `<span class="warn">${Math.round(dur)} s · long, upload takes a while</span>`; }
      else lc.innerHTML = `<span class="ok">${Math.round(dur)} s · good</span>`;
      summary();
    }, { once: true });
    $("#vidTag").innerHTML = '<i class="led"></i>Loaded'; $("#vidTag").className = "p-tag ok";
    if (!$("#title").value) $("#title").value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 60);
    $("#runnote").textContent = "You can close this tab once the upload finishes. The scan keeps going."; summary();
  };
  $("#file").onchange = e => pick(e.target.files[0]);
  // the guided camera: only where the browser can open a camera and record from it
  $("#camRow").hidden = !canCapture();
  $("#cam").onclick = async () => {
    const f = await openCapture(kind, { maxMB: LIMITS.maxUploadMB - 4 });
    if (!f) return;
    if (g === gen) return added(f);
    filmed = { f, kind }; const to = "#/upload/" + kind;
    if (location.hash === to) route(); else location.hash = to;
  };
  const added = f => { pick(f); toast("Recording added. Check the name, then start the scan."); };
  if (filmed) { const { f } = filmed; added(f); filmed = null; }
  ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", e => pick(e.dataTransfer.files[0]));
  $("#start").onclick = async () => {
    if (!file || !cmdOk) return;
    busy++;
    const btn = $("#start"), lab = $("#progLabel"), bar = $("#progBar"); btn.disabled = true; $("#prog").hidden = false;
    const setP = p => { bar.innerHTML = blocks(p, 16); btn.textContent = `${lab.dataset.v} ${Math.round(p * 100)} %`; };
    const v = { ...P.values };
    const settings = { values: v, quality: v.quick ? "quick" : (v.quality || "balanced"), subject: kind === "room" ? "room" : String(v.target || "auto").toLowerCase() === "person" ? "person" : "auto" };
    try {
      let f = file;
      if (f.size > LIMITS.maxUploadMB * 1e6) {
        lab.dataset.v = "Shrinking"; lab.textContent = "Shrinking the video to fit the upload limit. Keep this tab open."; setP(0);
        f = await shrinkVideo(f, { maxMB: LIMITS.maxUploadMB - 5, onProgress: setP });
      }
      lab.dataset.v = "Uploading"; lab.textContent = "Uploading to your private space"; setP(0);
      const id = await api.create({ title: $("#title").value.trim() || "Untitled scan", settings, file: f, onProgress: setP });
      toast("Scan started.");
      location.hash = "#/scan/" + encodeURIComponent(id);
    } catch (err) { toast(err.message || String(err), 6000); btn.disabled = false; btn.textContent = "Start scan"; const pr = $("#prog"); if (pr) pr.hidden = true; }
    finally { busy--; }
  };
}

/* ---------------- one scan (the laptop app's viewer, with Compare) ---------------- */
async function scan(id) {
  setNav("scans");
  const g = gen, s = await api.get(id);
  if (g !== gen) return;
  if (!s) { view.innerHTML = `<div class="wrap"><div class="empty"><h1>Scan not found</h1><p>It may have been deleted, or it belongs to another account.</p><a class="btn" href="#/scans">Back to scans</a></div></div>`; return; }
  if (s.status !== "done") return workPage(s);

  document.body.classList.add("viewer-open");
  const m = s.metrics || {}, made = VARIANTS.filter(([k]) => hasVariant(s, k));
  const room = isRoom(s), labelOf = k => variantName(s, k, (VARIANTS.find(v => v[0] === k) || [, k])[1]);
  const opts = sel => VARIANTS.filter(([k]) => !room || hasVariant(s, k)).map(([k, label]) => `<option value="${k}"${k === sel ? " selected" : ""}${hasVariant(s, k) ? "" : " disabled"}>${variantName(s, k, label)}${hasVariant(s, k) ? "" : " (not made)"}</option>`).join("");
  const first = made.length ? made[0][0] : "alpha", second = (made.find(([k]) => k !== first) || [first])[0];
  view.innerHTML = `
  <div id="stage"><div class="pane" id="p0"><canvas aria-label="3D view of ${esc(s.title)}"></canvas><span class="tag" id="t0"></span></div><div class="pane" id="p1" hidden><canvas aria-label="Second 3D view"></canvas><span class="tag" id="t1"></span></div></div>
  <div class="vbar">
    <a class="grp brand" href="#/scans" title="Back to scans">${CUBE(18)}<span>MAJJA3D</span></a>
    <div class="grp"><span class="vtitle">${esc(s.title)}</span><select id="f0" aria-label="Model">${opts(first)}</select><select id="f1" aria-label="Compare with" hidden>${opts(second)}</select></div>
    <div class="grp vmore-t"><button class="b" id="more" aria-expanded="false" aria-controls="vmore">More</button></div>
    <div class="vmore" id="vmore">
    <div class="grp">
      <button class="b" id="cmp" aria-pressed="false" title="Show two versions side by side with one camera"${made.length < 2 ? " disabled" : ""}>Compare</button>
      <button class="b" data-t="spin" aria-pressed="false" title="Turntable">Spin</button>
      <button class="b" data-t="points" aria-pressed="false" title="Show every splat as a dot">Points</button>
      <button class="b" data-t="ascii" aria-pressed="false" title="Draw the model as text characters">ASCII</button>
    </div>
    <div class="grp"><span class="vtitle" style="max-width:none">Size</span><input type="range" id="size" min="0.3" max="2.5" step="0.05" value="1" aria-label="Splat size"><button class="b" id="bg" title="Background">Black</button></div>
    <div class="grp">
      <button class="b" id="reset" title="Back to upright and the first view">Reset</button>
      <button class="b" id="shot" title="Save a PNG of the view">Screenshot</button>
      <a class="b" id="dl" download>Download</a>
      <button class="b danger" id="del">Delete</button>
    </div>
    </div>
  </div>
  <div id="vmsg"><div><b id="ldTitle">Loading</b><span id="ldText"></span><div id="ldBar">${blocks(0, 16)}</div></div></div>
  <div id="fly" hidden>
    <div id="stick" role="img" aria-label="Fly: push forward, back, left or right"><i></i></div>
    <div id="lift"><button class="b" id="liftUp">Up</button><button class="b" id="liftDown">Down</button></div>
  </div>
  <div id="vmode" role="group" aria-label="Camera">
    <button class="b" id="mOrbit" aria-pressed="true" title="Turn the scan in front of you">Orbit</button><button class="b" id="mDrone" aria-pressed="false" title="Fly through the scan (or just press W, A, S or D)">Drone</button><button class="b" id="mLook" aria-pressed="false" hidden title="Look round by just moving the mouse, no button held (L). Click or Esc gives the cursor back">Mouse look</button><button class="b" id="mRate" hidden title="How fast the drone flies (+ and -)">Speed 1×</button>
  </div>
  <div id="vhelp"></div>
  <div id="vinfo"></div>
  <div id="vload" role="progressbar" aria-label="Loading the rest of the scan" hidden><i></i></div>`;
  $("#more").onclick = () => { const open = $("#vmore").classList.toggle("open"); $("#more").setAttribute("aria-expanded", String(open)); $("#more").textContent = open ? "Less" : "More"; };
  const state = newState(room && !m.view ? 0.45 : 2.6, m.view, !m.upright && !room), V = [null, null], cur = [first, second];   // a room is entered, not circled
  viewers = V;
  let alive = true; const loop = () => { if (!alive || !document.body.classList.contains("viewer-open")) return; if (state.spin) { state.spinA += 0.006; state.v++; } requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  const touch = matchMedia("(pointer: coarse)").matches;
  const HELP = { orbit: touch ? "Drag to turn · two fingers to move, zoom and tilt" : "Drag to turn · scroll to zoom · right-drag to move · Alt-drag to tilt",
    drone: touch ? "Stick to fly · drag to look · double-tap to go there" : "WASD to fly · E up · Q down · drag to look · L for mouse look · Shift faster · double-click to go" };
  let flew = false;
  const pilot = createPilot(state, { stick: $("#stick"), knob: $("#stick i"), up: $("#liftUp"), down: $("#liftDown") }, {
    onMode(mode) { const fly = mode === "drone"; $("#mOrbit").setAttribute("aria-pressed", String(!fly)); $("#mDrone").setAttribute("aria-pressed", String(fly)); $("#mRate").hidden = !fly; $("#mLook").hidden = !fly || touch; $("#fly").hidden = !fly; $("#vhelp").textContent = HELP[mode]; document.body.classList.toggle("flying", fly);
      if (fly && state.spin) { state.spin = false; press(); }      // nobody flies through a turning scan
      if (fly && touch && !flew) { flew = true; toast(HELP.drone, 5000); } },
    canvas: () => $("#p0 canvas:not(.ascii-ov)"),
    onLock(on) { $("#mLook").setAttribute("aria-pressed", String(on)); $("#vhelp").textContent = on ? "Move the mouse to look · WASD to fly · click or Esc to get the cursor back" : HELP[state.mode]; },
    onRate(r) { $("#mRate").textContent = `Speed ${r}×`; },
  });
  $("#vhelp").textContent = HELP.orbit;
  $("#mOrbit").onclick = e => { pilot.leave(); e.currentTarget.blur(); }; $("#mDrone").onclick = e => { pilot.enter(); e.currentTarget.blur(); }; $("#mLook").onclick = e => { e.currentTarget.blur(); pilot.freeLook(); }; $("#mRate").onclick = () => pilot.nextRate();
  if (room) pilot.enter();                                 // a room is something to be in, not to turn
  stopLoop = () => { alive = false; pilot.destroy(); document.body.classList.remove("flying"); };
  const comparing = () => !$("#p1").hidden;
  const info = () => {
    const n = k => m.counts?.[k] ?? (k === "alpha_clean" || !m.files ? m.splats : null);
    const parts = [0, 1].filter(i => i === 0 || comparing()).map(i => { const c = n(cur[i]); return c ? `${comparing() ? labelOf(cur[i]) + ": " : ""}${Number(c).toLocaleString()} splats` : ""; });
    const sh = V.some(v => v && v.hasSH) ? "" : " · colour without view-dependent shading";
    $("#vinfo").textContent = [...parts, m.psnr_core ? `core PSNR ${Number(m.psnr_core).toFixed(2)} dB` : "", m.poses ? `${m.poses}` : ""].filter(Boolean).join(" · ") + (V[0] ? sh : "");
    $("#t0").textContent = comparing() ? labelOf(cur[0]) : ""; $("#t1").textContent = labelOf(cur[1]);
    $("#t0").hidden = !comparing();
  };
  const loads = [null, null];
  const load = async i => {
    const key = cur[i]; if (V[i]) { V[i].destroy(); V[i] = null; }
    const pane = $("#p" + i), old = pane.querySelector("canvas"), cv = old.cloneNode(false); old.replaceWith(cv);
    $("#vmsg").hidden = false; $("#ldTitle").textContent = "Loading " + labelOf(key); $("#ldText").textContent = ""; $("#ldBar").innerHTML = blocks(0, 16);
    try {
      const url = await api.plyUrl(s, key);
      if (i === 0) { $("#dl").href = url; $("#dl").download = `${(s.title || "scan").replace(/[^\w-]+/g, "_")}_${key}.ply`; }
      const mine = loads[i] = {}, bar = p => { const b = $("#vload"); if (alive && b && loads[i] === mine) { b.hidden = p === null; b.firstChild.style.width = `${(p || 0) * 100}%`; } };
      const v = await openViewer(cv, url, { state, whole: room || key === "rgb",
        onProgress: (p, got) => { if (!alive) return; if ($("#vmsg").hidden) bar(p ?? 0.5); else { $("#ldBar").innerHTML = blocks(p ?? 0.5, 16); $("#ldText").textContent = mb(got); } },
        onDone: () => bar(null), onError: msg => { bar(null); if (alive) toast(`Only part of the scan could be loaded: ${msg}`, 6000); } });
      if (!alive || loads[i] !== mine) return v.destroy();
      V[i] = v; $("#vmsg").hidden = true; info();
    } catch (e) { $("#ldTitle").textContent = "Could not load the scan"; $("#ldText").textContent = e.message || String(e); }
  };
  const press = () => view.querySelectorAll("[data-t]").forEach(b => b.setAttribute("aria-pressed", String(!!state[b.dataset.t])));
  view.querySelectorAll("[data-t]").forEach(b => b.onclick = () => { state[b.dataset.t] = !state[b.dataset.t]; if (state.spin && b.dataset.t === "spin") pilot.leave(); state.v++; press(); });
  $("#size").oninput = e => { state.size = +e.target.value; state.v++; };
  $("#bg").onclick = () => { state.bg = (state.bg + 1) % BGS.length; state.v++; $("#bg").textContent = BGS[state.bg][0]; $("#stage").style.background = `rgb(${BGS[state.bg][1].map(c => Math.round(c * 255)).join(",")})`; };
  $("#reset").onclick = () => { state.size = 1; $("#size").value = 1; pilot.reset(); };
  $("#shot").onclick = () => {
    const cvs = [...view.querySelectorAll(`#stage .pane:not([hidden]) canvas${state.ascii ? ".ascii-ov" : ":not(.ascii-ov)"}`)]; if (!cvs.length) return;
    const out = document.createElement("canvas"); out.width = cvs.reduce((t, c) => t + c.width, 0); out.height = Math.max(...cvs.map(c => c.height));
    const g = out.getContext("2d"); let x = 0; for (const c of cvs) { g.drawImage(c, x, 0); x += c.width; }
    out.toBlob(b => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = `majja3d-${(s.title || "scan").replace(/[^\w-]+/g, "_")}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }, "image/png");
  };
  $("#cmp").onclick = async () => {
    const on = !comparing(); $("#p1").hidden = !on; $("#f1").hidden = !on; $("#cmp").setAttribute("aria-pressed", String(on)); state.v++;
    if (on && !V[1]) await load(1); else if (!on && V[1]) { V[1].destroy(); V[1] = null; }
    info();
  };
  $("#f0").onchange = e => { e.target.blur(); cur[0] = e.target.value; load(0); };
  $("#f1").onchange = e => { e.target.blur(); cur[1] = e.target.value; load(1); };
  $("#del").onclick = () => removeScan(s);
  press(); await load(0);
}
const LEAD = {
  uploading: "Your video is on its way to your private space. Keep this tab open until the upload finishes.",
  uploaded: "Your video is uploaded and in line for a cloud GPU. You can close this tab; the scan shows up in Scans when it's ready.",
  queued: "A GPU has been asked for. You can close this tab; the scan shows up in Scans when it's ready.",
  running: "Building on a cloud GPU. You can close this tab; the scan keeps going and shows up in Scans when it's ready.",
  fetching: "The run is finished and the versions of your scan are being saved.",
  failed: "This scan stopped. You can start it again with the same video and settings.",
  reshoot: "This video can't be turned into a scan. Starting it again would stop at the same place: film it again and upload the new video.",
};
// A run that stops while reading or checking the video fails the same way every time: the fix is a new video, not another try.
const reshootOf = s => s.status === "failed" && (["extract", "preflight"].includes((s.metrics || {}).stopped_at) || /pre-?flight|can't be used/i.test(s.error || ""));
// Scans that failed before the worker wrote plain reasons still carry a raw log line.
const whyOf = s => /pre-flight check failed/i.test(s.error || "") ? "This video didn't pass the check that runs before the slow stages: the camera moved too fast between frames, or hardly moved at all. Film it again, moving slowly and smoothly around the subject."
  : (s.error || "").replace(/^\[\d\d:\d\d:\d\d\]\s*/, "");
function workPage(s) {
  const g = gen, t0 = new Date(s.created_at).getTime();
  view.innerHTML = `
  <div class="wrap">
    <div class="page-hd">
      <div><p class="eyebrow">Subject ${esc(code(s))} · ${esc(subjOf(s))} · ${esc(qualOf(s))}</p><h1>${esc(s.title || "Untitled scan")}</h1></div>
      <p class="lead" id="wkLead"></p>
    </div>
    <div class="grid"><div class="stack" id="wkLog"></div><aside class="aside" id="wkSheet"></aside></div>
  </div>`;
  const tick = () => { const e = $("#elapsed"); if (!e) return; const d = Math.max(0, (Date.now() - t0) / 1000); e.textContent = [d / 3600, d / 60 % 60, d % 60].map(x => String(Math.floor(x)).padStart(2, "0")).join(":"); };
  // everything that can change while the page is open is drawn here, so a new report from the GPU updates the page in place
  const paint = () => {
    const st = STATUS[s.status] || STATUS.failed, failed = s.status === "failed", idx = failed ? -1 : st.step;
    const pr = progressOf(s), hold = failed ? null : holdOf(s), pct = Math.round(pr.frac * 100);
    // a failed run that got as far as the pipeline records the stage it stopped in (metrics.stopped_at)
    const cut = failed ? PIPELINE.find(x => x[0] === (s.metrics || {}).stopped_at) : null, done = cut ? 3 : idx;
    const step = (n, i) => `<li class="${i < done ? "done" : cut && i === 3 ? "stop" : i === idx ? "now" : ""}"><span class="lm" aria-hidden="true"></span><span class="ln">${pad2(i + 1)}</span><span class="lt">${esc(n)}</span><span class="ls">${i < done ? "Done" : cut && i === 3 ? "Stopped at " + esc(cut[1]) : i === idx ? "Now" + CURSOR : ""}</span></li>`;
    const pipe = () => `<li class="sub"><ol class="pipe" aria-label="Pipeline stages">${PIPELINE.map(([, name], i) => `<li class="${i < pr.index ? "done" : i === pr.index ? "now" : ""}"><span class="lm" aria-hidden="true"></span><span class="lt">${esc(name)}</span><span class="ls">${i < pr.index ? "Done" : i === pr.index ? esc(pr.detail || "Now") + CURSOR : ""}</span></li>`).join("")}</ol></li>`;
    const reshoot = reshootOf(s);
    const word = failed ? notice("Why it stopped", whyOf(s) || "No reason was recorded.", "bad") : s.error ? notice(hold ? hold.title : "Waiting", s.error) : hold ? notice(hold.title, hold.text) : "";
    $("#wkLead").textContent = reshoot ? LEAD.reshoot : LEAD[s.status] || LEAD.running;
    $("#wkLog").innerHTML = panel(failed ? "Run log · stopped" : "Run log", `
      ${word}
      <ol class="log">${STEPS.map((n, i) => step(n, i) + (i === 3 && pr.live ? pipe() : "")).join("")}</ol>
      <div class="pad">${reshoot ? `<p class="help">The filming notes on the New scan page list what the check looks for: a slow, steady walk around the subject, with the subject filling the frame.</p>` : failed ? `<p class="help">Start again re-runs it with the same video and settings. To change a setting, upload the video as a new scan.</p>` :`${blocks(pr.frac, 24)}<p class="help">${esc(waitText(s, pr))}</p>`}</div>`,
      { tag: failed ? `<span class="bad">Stopped</span>` : `<span id="elapsed">00:00:00</span>` });
    $("#wkSheet").innerHTML = panel("Run sheet", rowsHtml([
      ["Status", `<span class="${failed ? "bad" : hold ? "warn" : "run"}">${esc(hold ? hold.tag : st.label)}</span>`],
      failed ? null : ["Progress", `${pct} %`],
      pr.live ? ["Stage", `${esc(pr.label)}<small>${pr.index + 1} of ${PIPELINE.length}</small>`] : null,
      pr.at ? ["Last report", esc(ago(pr.at))] : null,
      ["Started", esc(dmy(s.created_at))],
      ["Video", mb(s.video_bytes)],
      ["Subject", esc(subjOf(s))],
      ["Quality", esc(qualOf(s))],
      ["Outputs", outputsOf(s)],
      ["Runs on", esc(runsOn(s))],
    ]) + `<div class="pad btn-col">${reshoot ? `<a class="btn primary big" href="#/upload">New scan</a>` : failed ? `<button class="btn primary big" id="retry">Start again</button>` : ""}<a class="btn" href="#/scans">Back to scans</a><button class="btn danger" id="del">Delete scan</button></div>`, { cls: "sheet" });
    $("#del").onclick = () => removeScan(s);
    const r = $("#retry"); if (r) r.onclick = async () => { try { await api.retry(s.id); toast("Started again."); route(); } catch (e) { toast(e.message || String(e), 6000); } };
    tick();
  };
  paint();
  if (s.status === "failed") return;
  const tk = setInterval(() => { if (g !== gen) return clearInterval(tk); tick(); }, 1000);
  poll = setInterval(async () => {
    let n; try { n = await api.get(s.id); } catch { return; }       // a dropped request: try again at the next tick
    if (g !== gen) return;
    if (!n || n.status === "done" || n.status === "failed") { clearInterval(poll); if (n && n.status === "done") toast("Scan ready."); return route(); }
    if (sigOf(n) !== sigOf(s)) { s = n; paint(); }
  }, api.demo || api.demoData ? 1000 : 10000);
}
function waitText(s, pr) {
  if (pr.live) return `${PIPELINE[pr.index][2]} Stage ${pr.index + 1} of ${PIPELINE.length}; a whole run takes 20 to 60 minutes.`;
  return {
    uploading: "Uploading your video.",
    uploaded: "Your video is uploaded. New uploads are picked up within about 2 minutes.",
    queued: "Waiting for a GPU. On Modal this takes seconds; on Kaggle it can take a while at busy times.",
    running: isRoom(s) ? "Finding the camera path and training the splats on the whole picture. This takes 20 to 60 minutes." : "Finding the camera path, cutting out the subject and training the splats. This takes 20 to 60 minutes.",
    fetching: "Almost done: saving the versions of your scan.",
  }[s.status] || "";
}
async function removeScan(s) {
  if (!(await confirmBox("Delete this scan?", `"${s.title}" and its video are removed from your account. This can't be undone.`, "Delete scan"))) return;
  try { await api.remove(s); toast("Scan deleted."); if (location.hash === "#/scans") route(); else location.hash = "#/scans"; } catch (e) { toast(e.message || String(e)); }
}

/* ---------------- profile: operator file ---------------- */
async function profile() {
  setNav("profile");
  const g = gen, u = api.user(), all = await api.list();
  if (g !== gen) return;
  const done = all.filter(s => s.status === "done").length, failed = all.filter(s => s.status === "failed").length;
  const used = all.reduce((t, s) => t + (s.ply_bytes || 0) + (s.video_bytes || 0), 0), cap = LIMITS.storageMB * 1e6;
  view.innerHTML = `
  <div class="wrap narrow">
    <div class="page-hd"><div><p class="eyebrow">Operator file</p><h1>Profile</h1></div></div>
    ${panel("Operator", `<div class="op-card"><div class="op-pic">${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : `<span>${esc((u.name || "?")[0].toUpperCase())}</span>`}</div>
      ${rowsHtml([["Name", esc(u.name)], ["Email", esc(u.email || "–")], ["Signed in with", api.demo ? "Demo" : "Google"]])}</div>`)}
    ${panel("Subjects", rowsHtml([
      ["Ready", String(done)], ["In progress", String(all.length - done - failed)], ["Failed", String(failed)],
      ["Storage", `${mb(used)} of ${LIMITS.storageMB >= 1024 ? LIMITS.storageMB / 1024 + " GB" : LIMITS.storageMB + " MB"}`],
    ]) + `<div class="pad">${blocks(Math.min(1, used / cap), 24)}<p class="help">Videos and the three versions of each scan count towards the space. Delete old scans to free it.</p><p class="help">The site's owner can see your Gmail, the length and settings of your scans, the GPU credit they used and the space they take.</p></div>`)}
    <div class="btns"><button class="btn" id="out">Sign out</button><span class="sp"></span>${all.length ? `<button class="btn danger" id="wipe">Delete all my scans</button>` : ""}</div>
  </div>`;
  $("#out").onclick = async () => { await api.signOut(); location.hash = "#/"; route(); };
  const w = $("#wipe"); if (w) w.onclick = async () => {
    if (!(await confirmBox("Delete all your scans?", `All ${all.length} scans and their videos are removed. This can't be undone.`, "Delete everything"))) return;
    busy++;
    try { for (const s of all) await api.remove(s); } finally { busy--; }
    toast("All scans deleted."); profile();
  };
}

/* ---------------- owner's dashboard ---------------- */
async function admin() {
  const g = gen, url = await ownerOf(api.user());
  if (g !== gen) return;
  if (!url) { location.replace("#/scans"); return; }      // not the owner: there is no such page
  setNav("admin");
  view.innerHTML = `
  <div class="wrap">
    <div class="page-hd">
      <div><p class="eyebrow">Owner only</p><h1>Dashboard</h1></div>
      <p class="lead">Who has used how much credit and storage, and how well the GPU backend does. Only your Google account can open this page.</p>
    </div>
    <div class="dash-bar"><span class="p-tag" id="dAt"><i class="led"></i>Reading</span><span class="sp"></span><button class="btn sm" id="dRefresh">Refresh</button></div>
    <div class="stack" id="dTop"></div>
    <div class="grid"><div class="stack" id="dMain"><div class="boot" role="status"><p class="boot-t">Reading${CURSOR}</p></div></div><aside class="aside" id="dSide"></aside></div>
    <div id="dWide"></div>
  </div>`;
  const load = async fresh => {
    const at = $("#dAt"), btn = $("#dRefresh"); btn.disabled = true; at.className = "p-tag run"; at.lastChild.textContent = "Reading";
    try {
      const [d, schema] = await Promise.all([api.idToken ? api.idToken().then(t => fetchDashboard(url, t, fresh)) : fetchDashboard(url, null, fresh), loadSchema().catch(() => null)]);
      if (g !== gen) return;
      const h = dashboardHtml(d, { esc, panel, rowsHtml, blocks, notice, schema });
      $("#dTop").innerHTML = h.top; $("#dMain").innerHTML = h.main; $("#dSide").innerHTML = h.side; $("#dWide").innerHTML = h.wide;
      const csv = $("#dCsv"), more = $("#dAll");
      if (csv) csv.onclick = () => {
        const a = el("a", { href: URL.createObjectURL(new Blob([reportCsv(d, schema)], { type: "text/csv;charset=utf-8" })), download: `majja3d-report-${String(d.at).slice(0, 10)}.csv` });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      };
      if (more) {
        const extra = [...view.querySelectorAll(".tbl.runs tbody tr[hidden]")];
        more.onclick = () => { const open = more.getAttribute("aria-expanded") !== "true"; for (const r of extra) r.hidden = !open; more.setAttribute("aria-expanded", open); more.textContent = open ? more.dataset.less : more.dataset.more; };
      }
      at.className = "p-tag ok"; at.lastChild.textContent = "As of " + new Date(d.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const tip = $("#barsTip"), idle = tip && tip.textContent;
      for (const b of view.querySelectorAll(".bar[data-tip]")) {
        b.onpointerenter = b.onfocus = () => { tip.textContent = b.dataset.tip; };
        b.onpointerleave = b.onblur = () => { tip.textContent = idle; };
      }
    } catch (e) {
      if (g !== gen) return;
      at.className = "p-tag bad"; at.lastChild.textContent = "Not loaded";
      $("#dMain").innerHTML = panel("Dashboard", notice("Could not load", e.message || String(e), "bad")); $("#dTop").innerHTML = $("#dSide").innerHTML = $("#dWide").innerHTML = "";
    } finally { if (g === gen) btn.disabled = false; }
  };
  $("#dRefresh").onclick = () => load(true);
  await load(false);
}

/* ---------------- boot ---------------- */
(async () => {
  try { api = await makeBackend(); }
  catch (e) { view.innerHTML = `<div class="wrap"><div class="empty"><h1>Could not start</h1><p>${esc(e.message || e)}</p><p>Reload the page. If this keeps happening, check the backend settings in config.js.</p><button class="btn" onclick="location.reload()">Reload</button></div></div>`; return; }
  api.onAuth(() => route());
  route(); freshen();
})();
