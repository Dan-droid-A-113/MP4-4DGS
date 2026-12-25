// The owner's dashboard: Modal usage this month, what each Google account has used, and a report on how well the GPU backend does.
// The numbers come from a small Modal web app (cloud/admin_stats.py) that answers only the owner's Google sign-in.
// Its address is stored encrypted in config.js (ADMIN_LOCK); the key is made from the owner's e-mail, so for every
// other visitor the lock does not open and this page does not exist.
const SALT = "majja3d-admin-v1", ROUNDS = 150000;      // the same two values are in cloud/make_admin_lock.py
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));

export async function adminUrl(email, lock) {
  if (!email || !lock || !(globalThis.crypto && crypto.subtle)) return null;
  try {
    const enc = new TextEncoder(), raw = unb64(lock);
    const base = await crypto.subtle.importKey("raw", enc.encode(email.trim().toLowerCase()), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(SALT), iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const url = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, key, raw.slice(12)));
    return /^https?:\/\//.test(url) ? url : null;
  } catch { return null; }                            // not the owner: the lock stays shut
}

export async function fetchDashboard(url, token, fresh = false) {
  let r;
  try { r = await fetch(url + (fresh ? "?fresh=1" : ""), { headers: token ? { Authorization: "Bearer " + token } : {}, cache: "no-store" }); }
  catch { throw new Error("The dashboard service could not be reached. It starts on demand, so try once more in a few seconds."); }
  if (r.status === 401 || r.status === 403) throw new Error("This page is only for the site's owner, signed in with the owner's Google account.");
  if (!r.ok) throw new Error(`The dashboard service answered with an error (HTTP ${r.status}).`);
  return r.json();
}

const usd = (v, d = 2) => v == null ? "–" : v > 0 && v < .005 && d === 2 ? "< $0.01" : "$" + Number(v).toFixed(d);
const dayLabel = iso => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const mins = m => m == null ? "–" : m > 0 && m < .5 ? "< 1 min" : m < 90 ? Math.round(m) + " min" : (m / 60).toFixed(1) + " h";
const megs = v => v == null ? "–" : v >= 1000 ? (v / 1000).toFixed(1) + " GB" : Number(v).toFixed(v < 10 && v > 0 ? 1 : 0) + " MB";
const length = s => { if (s == null) return "–"; const t = Math.round(s); return t < 60 ? t + "s" : Math.floor(t / 60) + "m" + (t % 60 ? ` ${t % 60}s` : ""); };
const RES = { CPU: "CPU", Memory: "Memory", "Network Egress": "Network" };
const QUALITY = { quick: "Smoke test", fast: "Quick", balanced: "Standard", high: "High" };
const SUBJECT = { object: "Object", person: "Person", pair: "Several objects", room: "Room" };
const FIRST = 25;                                     // runs shown before "Show all"

/* ---- settings of one run: only the options that differ from their default, named as on the upload page ---- */
// quality and subject are shown on their own; a room ignores the cut-out options (cloud/supabase_worker.py args_for)
const OWN = ["quality", "quick", "target"], ROOM_IGNORES = ["instances", "hint_engine", "min_detect", "hint_quality", "matte_scale", "despill", "crop", "rgb_arm", "keep_bad"];
function changedOf(run, schema) {
  if (!schema) return [];
  const values = run.values || {}, known = new Map(schema.sections.flatMap(s => s.fields).map(f => [f.key, f])), out = [];
  for (const key of new Set([...known.keys(), ...Object.keys(values)])) {
    const v = values[key], f = known.get(key);
    if (v == null || v === "" || OWN.includes(key) || (f && f.type === "text")) continue;
    if (run.subject === "room" && ROOM_IGNORES.includes(key) || run.subject === "pair" && key === "instances") continue;
    if (!f) { out.push({ key, text: `${key.replace(/_/g, " ")} ${v}` }); continue; }          // an option the site no longer has
    if (f.type === "toggle") { if (!!v !== !!f.default) out.push({ key, text: `${f.label} ${v ? "on" : "off"}` }); continue; }
    if (f.type === "number" ? f.default == null || Number(v) !== Number(f.default) : String(v) !== String(f.default)) out.push({ key, text: `${f.label} ${f.int ? Number(v).toLocaleString("en-US") : v}` });
  }
  return out;
}
const what = r => SUBJECT[r.subject] || r.subject || "Object", quality = r => QUALITY[r.quality] || r.quality || "Standard";

/* ---- the report as a file for Excel ---- */
const cellCsv = v => {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s;         // a cell that starts like a formula would be run by the spreadsheet
  return /[",;\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const orNull = v => v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
export function reportCsv(d, schema) {
  const head = ["Date (UTC)", "Gmail", "Status", "Video seconds", "What", "Quality", "Changed settings", "Frames", "Steps", "GPU minutes", "Credits (USD)", "Credits per video minute (USD)"];
  const rows = ((d.usage || {}).runs || []).map(r => {
    const v = r.values || {}, sec = orNull(r.video_sec), cost = orNull(r.credits_usd);
    return [String(r.when || "").slice(0, 16).replace("T", " "), r.email || `${r.id} (no Gmail yet)`, r.status === "done" ? "finished" : r.status, sec, what(r), quality(r),
      changedOf(r, schema).filter(c => c.key !== "frames" && c.key !== "steps").map(c => c.text).join("; "), orNull(v.frames), orNull(v.steps),
      orNull(r.gpu_min), cost, sec > 0 && cost != null ? +(cost / (sec / 60)).toFixed(4) : null];
  });
  return "\uFEFF" + [head, ...rows].map(r => r.map(cellCsv).join(",")).join("\r\n") + "\r\n";
}

export function dashboardHtml(d, { esc, panel, rowsHtml, blocks, notice, schema }) {
  const m = d.modal || { error: "The dashboard service sent no Modal numbers." }, u = d.usage || {}, st = u.storage || {};
  const table = (head, rows, cls = "") => `<div class="tbl-wrap"><table class="tbl ${cls}"><thead><tr>${head.map(h => `<th scope="col"${h[1] ? ' class="n"' : ""}>${esc(h[0])}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  const cell = (v, n) => `<td${n ? ' class="n"' : ""}>${v}</td>`;
  // cols: [heading, classes, shorter label for phones]. The table turns into one block per row on narrow screens, so nothing has to be scrolled sideways. The roles keep it a table for screen readers there.
  const stack = (cls, cols, rows) => `<table class="tbl stk ${cls}" role="table"><thead role="rowgroup"><tr role="row">${cols.map(([h, c]) => `<th scope="col" role="columnheader" class="${c}">${esc(h)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${rows.map((r, i) =>
    `<tr role="row"${cls === "runs" && i >= FIRST ? " hidden" : ""}>${r.map((v, j) => j ? `<td role="cell" class="${cols[j][1]}" data-l="${esc(cols[j][2] || cols[j][0])}">${v}</td>` : `<th scope="row" role="rowheader" class="${cols[j][1]}" data-l="${esc(cols[j][2] || cols[j][0])}">${v}</th>`).join("")}</tr>`).join("")}</tbody></table>`;
  const who = p => p.email ? esc(p.email).replace("@", "<wbr>@") : `<code>${esc(p.id)}</code> <small>no Gmail yet</small>`;
  const help = (...t) => `<div class="pad">${t.filter(Boolean).map(x => `<p class="help">${esc(x)}</p>`).join("")}</div>`;

  /* ---- Modal credit ---- */
  let credit;
  if (m.error) credit = panel("Modal credit", notice("Modal's usage could not be read", m.error, "bad"));
  else {
    const tone = m.frac >= .9 ? "bad" : m.frac >= .7 || (m.forecast != null && m.forecast > m.credit) ? "warn" : "ok";
    const over = m.forecast != null && m.forecast > m.credit;
    credit = panel(`Modal credit · ${esc(m.month)}`, `
      ${rowsHtml([["Used", esc(usd(m.used))], ["Left", `<span class="${tone}">${esc(usd(m.left))}</span>`], ["Billed", esc(usd(m.billed))], ["Forecast", m.forecast == null ? "–" : `<span class="${over ? "warn" : ""}">${esc(usd(m.forecast))}</span>`]]).replace('class="rows"', 'class="rows four money"')}
      <div class="pad">${blocks(m.frac, 30)}
      <p class="help">${esc(usd(m.used))} of the ${esc(usd(m.credit, 0))} free credit is used; it resets on ${esc(m.resets)}. Billed is what Modal charges you beyond the credit. Forecast is this month's total if spending carries on at the same rate.${m.idle_per_day != null ? ` With no scans at all the app costs about ${esc(usd(m.idle_per_day))} a day (the check for new uploads).` : ""}${over ? " At this rate the credit runs out before the month ends; scans then wait until it resets." : ""}</p></div>`,
      { tag: `<span class="${tone}">${Math.round(m.frac * 100)} % used</span>` });
  }

  /* ---- cost per day: one bar per day of the month, today drawn hollow because it is still running ---- */
  let chart = "";
  if (!m.error) {
    const days = m.days || [], today = Math.max(0, +(m.used - days.reduce((t, x) => t + x.cost, 0)).toFixed(2));
    const month = (days[0] ? days[0].day : d.at).slice(0, 8), nowDay = +d.at.slice(8, 10);
    const all = Array.from({ length: m.days_in_month }, (_, i) => {
      const iso = month + String(i + 1).padStart(2, "0"), x = days.find(y => y.day === iso);
      return x ? { ...x, iso } : i + 1 === nowDay ? { iso, cost: today, now: true } : { iso, cost: 0, none: i + 1 > nowDay };
    });
    const top = Math.max(.05, ...all.map(x => x.cost)), nice = top <= .25 ? Math.ceil(top * 20) / 20 : top <= 1 ? Math.ceil(top * 10) / 10 : Math.ceil(top * 2) / 2;
    const tipOf = x => x.now ? `${dayLabel(x.iso)} · ${usd(x.cost)} so far today` : `${dayLabel(x.iso)} · ${usd(x.cost)}` + (x.cost ? ` · GPU ${usd(x.gpu)} · CPU ${usd(x.cpu)} · memory ${usd(x.memory)}` : "");
    chart = panel("Cost per day", `
      <div class="pad">
        <div class="bars" role="img" aria-label="Modal cost for each day of ${esc(m.month)}. The table below has the same numbers.">
          <span class="bars-y" aria-hidden="true"><b>${esc(usd(nice))}</b><b>${esc(usd(nice / 2))}</b><b>$0</b></span>
          <div class="bars-plot">${all.map(x => `<span class="bar${x.now ? " now" : ""}${x.gpu > 0 ? " gpu" : ""}" tabindex="${x.none ? -1 : 0}" data-tip="${esc(tipOf(x))}" style="--h:${(Math.min(1, x.cost / nice) * 100).toFixed(1)}%"><i></i></span>`).join("")}</div>
          <div class="bars-x" aria-hidden="true">${all.map((x, i) => `<b>${(i + 1) % 5 === 0 || i === 0 ? i + 1 : ""}</b>`).join("")}</div>
          <p class="bars-tip" id="barsTip" aria-live="polite">Point at a bar for that day's cost.</p>
        </div>
        <p class="help">Bright bars are days with GPU runs; the low, even ones are the check for new uploads. Today's bar is hollow: the day is not over.</p>
        <details class="more"><summary>Show as a table</summary>${table([["Day"], ["Total", 1], ["GPU", 1], ["CPU", 1], ["Memory", 1], ["Other", 1]],
          days.map(x => `<tr><th scope="row">${esc(dayLabel(x.day))}</th>${[x.cost, x.gpu, x.cpu, x.memory, x.other].map(v => cell(esc(usd(v)), 1)).join("")}</tr>`))}</details>
      </div>`, { tag: "USD" });
  }

  const spent = m.error ? "" : panel("Where it went", rowsHtml(Object.entries(m.by_resource || {}).map(([k, v]) => [RES[k] || k + " GPU", esc(usd(v))])
    .concat(Object.entries(m.by_app || {}).filter(([k]) => k !== "majja3d").map(([k, v]) => ["Other app: " + k, esc(usd(v))]))), { tag: "This month" });

  /* ---- who used what ---- */
  if (!d.usage || u.error) {
    const why = d.usage ? notice("Usage could not be read", u.error, "bad")
      : notice("No numbers per person yet", "The dashboard service is still the older version. Once it has been updated, press Refresh to see Gmails, credits and the report.");
    return { top: panel("People", why), main: credit + chart, side: spent, wide: "" };
  }
  const people = u.people || [], runs = u.runs || [], eff = u.efficiency || [], t = u.totals || {}, mo = u.month || {}, price = u.price || {};
  const held = u.held_up_min ? `<section class="panel">${notice("Uploads are waiting too long", `The longest wait is ${mins(u.held_up_min)}; normally a scan starts within 2 minutes. This usually means the Modal credit has run out, Modal is paused, or two scans are already running.`)}</section>` : "";
  const gaps = [u.names === false && "Gmails appear once the new database step has been run.", u.log === false && "Deleted scans and earlier attempts are not counted yet."];
  const how = `Credits are US dollars of Modal credit, and an estimate: GPU time × ${price.usd_per_gpu_hour == null ? "the price per GPU hour" : usd(price.usd_per_gpu_hour)}${price.usd_per_gpu_hour == null ? "" : price.how === "list" ? ", Modal's list price per GPU hour until this month's bill can be used" : ", this month's real price per GPU hour"}.`;

  const peopleP = panel("People", people.length ? stack("people", [["Gmail", "who"], ["Credits this month", "n cr"], ["Credits in total", "n cr"], ["Runs", "n"], ["GPU time", "n"], ["Storage", "n"]],
      people.map(p => [who(p), esc(usd(p.credits_month_usd)), esc(usd(p.credits_usd)),
        `${esc(p.runs)}${p.runs ? `<small>${esc(p.finished)} finished${p.failed ? `, <span class="bad">${esc(p.failed)} failed</span>` : ""}</small>` : ""}`, esc(mins(p.gpu_min)),
        `${esc(megs(p.total_mb))}${p.total_mb ? `<small>${esc(megs(p.video_mb))} videos</small><small>${esc(megs(p.files_mb))} scans</small>` : ""}`]))
      + help(how, ...gaps, u.names !== false && people.some(p => !p.email) && "“No Gmail yet” changes to the address the next time that person opens the site.")
    : help("Nobody has signed in yet.", ...gaps), { tag: people.length ? esc(`${people.length} ${people.length === 1 ? "person" : "people"}`) : "" });

  /* ---- how well the GPU backend does its job ---- */
  const all = (mo.scans_usd || 0) + (mo.other_usd || 0), share = mo.other_usd == null || !all ? null : mo.other_usd / all;
  const fact = (v, sub) => `${esc(v)}<small>${esc(sub)}</small>`;
  const failed = r => `${esc(r.runs)}${r.failed ? `<small class="bad">${esc(r.failed)} failed</small>` : ""}`;
  const dated = w => `${esc(dayLabel(String(w).slice(0, 10)))}${String(w).slice(0, 4) === String(d.at).slice(0, 4) ? "" : " " + esc(String(w).slice(0, 4))} <small>${esc(String(w).slice(11, 16))}</small>`;
  const setting = r => [what(r), quality(r), ...changedOf(r, schema).map(c => c.text)].map(esc).join(" · ") + (r.status === "failed" ? ` <span class="bad">Failed</span>` : "");
  const wide = panel("Report", !runs.length ? help("No finished or failed runs yet. The report starts with the first one.") : `
    ${rowsHtml([
      ["Per finished scan", fact(usd(t.per_finished_usd), "credit, all time")], ["Per minute of video", fact(usd(t.usd_per_video_min), t.usd_per_video_min == null ? "no video lengths recorded yet" : "credit, finished scans")],
      ["Lost to failed runs", fact(usd(t.failed_usd), `${t.failed || 0} of ${t.runs || 0} runs, all time`)],
      ["Not spent on scans", fact(share == null ? "–" : Math.round(share * 100) + " %", share == null ? "Modal's usage is needed for this" : `${usd(mo.other_usd)} of ${usd(all)} this month`)],
    ]).replace('class="rows"', 'class="rows four money facts"')}
    ${share == null ? "" : help("Not spent on scans is the check for new uploads, this page and tests.")}
    <h3 class="rep-h">By quality</h3>
    ${stack("eff", [["Quality", "who"], ["Runs", "n"], ["Video length", "n"], ["GPU time", "n"], ["Credits", "n"], ["Credits per video minute", "n"]],
      eff.map(e => [esc(quality(e)), failed(e), esc(length(e.video_sec)), esc(mins(e.gpu_min)), esc(usd(e.credits_usd)), esc(usd(e.usd_per_video_min))]))}
    ${help("Length, GPU time and credits are averages of the finished runs.")}
    <h3 class="rep-h">Every run</h3>
    ${stack("runs", [["Date (UTC)", "dt", "Date"], ["Gmail", "who"], ["Video length", "n", "Length"], ["Settings", "set"], ["GPU time", "n"], ["Credits", "n cr"]],
      runs.map(r => [dated(r.when), who(r), esc(length(r.video_sec)), setting(r), esc(mins(r.gpu_min)), esc(usd(r.credits_usd))]))}
    ${runs.length > FIRST ? `<div class="rep-all"><button class="btn sm" id="dAll" aria-expanded="false" data-more="Show all ${runs.length} runs" data-less="Show the first ${FIRST}">Show all ${runs.length} runs</button></div>` : ""}
    ${help(runs.some(r => r.video_sec == null) && "– means the video length was not recorded; older runs have none.", !schema && "The names of the settings could not be loaded, so changed options are missing here and in the download.",
      runs.length >= 500 && "Only the latest 500 runs are listed.", u.log === false && gaps[1]).replace('<div class="pad"></div>', "")}`,
    { tag: runs.length ? `<button class="btn sm" id="dCsv">Download report</button>` : "" });

  const storage = panel("Storage", rowsHtml([["Videos", esc(megs(st.video_mb))], ["Scan files", esc(megs(st.result_mb))], ["Limit", esc(st.limit_mb >= 1024 ? st.limit_mb / 1024 + " GB" : megs(st.limit_mb))]])
    + `<div class="pad">${blocks(st.frac || 0, 24)}<p class="help">Supabase's free space for everyone's videos and scans together.</p></div>`, { tag: `${Math.round((st.frac || 0) * 100)} % used` });
  return { top: held + peopleP, main: credit + chart, side: storage + spent, wide };
}
