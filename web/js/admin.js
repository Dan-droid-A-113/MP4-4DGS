// The owner's dashboard: Modal usage this month and what every account's scans are doing.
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

const usd = (v, d = 2) => v == null ? "–" : "$" + Number(v).toFixed(d);
const dayLabel = iso => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const mins = m => m == null ? "–" : m < 90 ? Math.round(m) + " min" : (m / 60).toFixed(1) + " h";
const WORD = { uploading: "Uploading", uploaded: "Waiting", queued: "Queued", running: "Running", fetching: "Saving", done: "Ready", failed: "Failed" };
const TONE = { done: "ok", failed: "bad" };
const RES = { CPU: "CPU", Memory: "Memory", "Network Egress": "Network" };

export function dashboardHtml(d, { esc, panel, rowsHtml, blocks, notice }) {
  const m = d.modal || {}, s = d.scans || {}, st = s.storage || {};
  const table = (head, rows, cls = "") => `<div class="tbl-wrap"><table class="tbl ${cls}"><thead><tr>${head.map(h => `<th scope="col"${h[1] ? ' class="n"' : ""}>${esc(h[0])}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  const cell = (v, n) => `<td${n ? ' class="n"' : ""}>${v}</td>`;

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

  /* ---- scans ---- */
  const bad = s.error ? notice("The scans could not be read", s.error, "bad") : "";
  // each scan is one row of numbers; what it produced, or why it stopped, sits on a second line under it
  const noteOf = r => r.error || (r.status === "done" && r.splats ? Number(r.splats).toLocaleString("en-US") + " splats" : r.stage ? "Stage: " + r.stage : "");
  const recent = s.error ? "" : panel("Latest scans", (s.recent || []).length ? table([["When (UTC)"], ["Account"], ["Status"], ["Took", 1], ["GPU", 1], ["Video", 1]],
    s.recent.map(r => `<tr${noteOf(r) ? ' class="has-note"' : ""}><th scope="row">${esc(dayLabel(r.created.slice(0, 10)))} <small>${esc(r.created.slice(11, 16))}</small></th>${cell(`<code>${esc(r.user)}</code>`)}${cell(`<span class="${TONE[r.status] || "run"}">${esc(WORD[r.status] || r.status)}</span>`)}${cell(esc(mins(r.minutes)), 1)}${cell(esc(mins(r.gpu_min)), 1)}${cell(esc(r.mb + " MB"), 1)}</tr>`
      + (noteOf(r) ? `<tr class="note"><td colspan="6"><div>${esc(noteOf(r))}</div></td></tr>` : "")))
    : `<div class="pad"><p class="help">No scans yet.</p></div>`, { tag: `${(s.recent || []).length} of ${s.total}` });
  const people = s.error ? "" : panel("Accounts", (s.people || []).length ? table([["Account"], ["Scans", 1], ["Ready", 1], ["Failed", 1], ["GPU time", 1], ["Space", 1], ["Last scan"]],
    s.people.map(p => `<tr><th scope="row"><code>${esc(p.user)}</code></th>${cell(p.scans, 1)}${cell(p.done, 1)}${cell(p.failed, 1)}${cell(esc(mins(p.gpu_min)), 1)}${cell(esc(p.mb + " MB"), 1)}${cell(esc(p.last ? dayLabel(p.last.slice(0, 10)) : "–"))}</tr>`))
    + `<div class="pad"><p class="help">Accounts are shown by the first six characters of their sign-in id. Firebase console → Authentication lists the full id next to each e-mail.</p></div>`
    : `<div class="pad"><p class="help">Nobody has made a scan yet.</p></div>`, { tag: `${s.accounts} total` });

  const b = s.by_status || {};
  const side = s.error ? bad : panel("Scans", rowsHtml([
      ["All time", String(s.total)], ["This month", String(s.this_month)],
      ["Ready", `<span class="ok">${b.done || 0}</span>`], ["Failed", `<span class="${b.failed ? "bad" : ""}">${b.failed || 0}</span>`],
      ["Success rate", s.success == null ? "–" : Math.round(s.success * 100) + " %"],
      ["Typical time", esc(mins(s.median_minutes))], ["GPU time this month", esc(mins(s.gpu_min_month))],
    ]), { cls: "sheet" })
    + panel("Queue", rowsHtml([
      ["Running now", `<span class="${s.active ? "run" : ""}">${s.active}</span>`], ["Waiting to start", String(s.waiting)],
      s.oldest_wait_min != null ? ["Longest wait", `<span class="${s.oldest_wait_min > 10 ? "warn" : ""}">${esc(mins(s.oldest_wait_min))}</span>`] : null,
    ]) + (s.oldest_wait_min > 10 ? `<div class="pad"><p class="help">Uploads are normally picked up within 2 minutes. A longer wait means Modal is not starting runs: out of credit, paused, or two scans already running.</p></div>` : ""),
      { tag: s.oldest_wait_min > 10 ? `<span class="warn">Held up</span>` : s.active || s.waiting ? `<span class="run">Busy</span>` : `<span class="ok">Clear</span>` })
    + panel("Storage", rowsHtml([["Videos", esc(st.video_mb + " MB")], ["Scan files", esc(st.result_mb + " MB")], ["Limit", esc(st.limit_mb >= 1024 ? st.limit_mb / 1024 + " GB" : st.limit_mb + " MB")]])
      + `<div class="pad">${blocks(st.frac, 24)}<p class="help">Supabase's free space for everyone's videos and scans together.</p></div>`, { tag: `${Math.round((st.frac || 0) * 100)} % used` });
  const spent = m.error ? "" : panel("Where it went", rowsHtml(Object.entries(m.by_resource || {}).map(([k, v]) => [RES[k] || k + " GPU", esc(usd(v))])
    .concat(Object.entries(m.by_app || {}).filter(([k]) => k !== "majja3d").map(([k, v]) => ["Other app: " + k, esc(usd(v))]))), { tag: "This month" });

  return { main: credit + chart + recent + people, side: side + spent };
}
