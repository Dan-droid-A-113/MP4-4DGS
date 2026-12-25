// Data layer. Two implementations with the same shape:
//   supabase: rows in public.scans, files in private buckets "videos" and "scans" (per-user folders)
//   demo:     one sample scan, uploads are simulated so the whole flow can be tried
// Sign-in is Firebase Auth (Google) whenever FIREBASE_CONFIG is filled in; Supabase then trusts the Firebase
// ID token (Third-party Auth). Without Firebase, Supabase's own Google sign-in is used; without either, demo.
import { SUPABASE_URL, SUPABASE_ANON_KEY, FIREBASE_CONFIG } from "./config.js?v=20261231";
const FIREBASE_SDK = "https://www.gstatic.com/firebasejs/13.5.0";
// An exact version, not "@2": this code runs with the signed-in user's token, so a new release must not load by itself.
const SUPABASE_SDK = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm";

export const STATUS = {
  uploading: { label: "Uploading", tone: "work", step: 0 },
  uploaded: { label: "Waiting to start", tone: "work", step: 1 },
  queued: { label: "Waiting for a GPU", tone: "work", step: 2 },
  running: { label: "Processing", tone: "work", step: 3 },
  fetching: { label: "Saving your scan", tone: "work", step: 4 },
  done: { label: "Ready", tone: "done", step: 5 },
  failed: { label: "Failed", tone: "fail", step: -1 },
};
export const STEPS = ["Upload", "In line", "GPU assigned", "Building the scan", "Saving", "Ready"];

export async function makeBackend() {
  let fb = null;
  const live = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
  if (live) import(SUPABASE_SDK).catch(() => {});          // starts downloading while Firebase sets up; awaited in supabaseBackend
  if (FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey) {
    try { fb = await firebaseAuth(); } catch (e) { console.warn("Firebase sign-in unavailable:", e); }
  }
  if (live) return supabaseBackend(fb);
  return demoBackend(fb);
}

/* ---------------- Firebase Auth (Google) ---------------- */
async function firebaseAuth() {
  const [{ initializeApp }, A] = await Promise.all([import(`${FIREBASE_SDK}/firebase-app.js`), import(`${FIREBASE_SDK}/firebase-auth.js`)]);
  const auth = A.getAuth(initializeApp(FIREBASE_CONFIG));
  await A.getRedirectResult(auth).catch(() => null);      // finishes a redirect sign-in, if one was used
  await auth.authStateReady();
  const userOf = u => u ? { id: u.uid, email: u.email || "", name: u.displayName || (u.email || "").split("@")[0], avatar: u.photoURL || "" } : null;
  let cur = auth.currentUser; const subs = [];
  A.onAuthStateChanged(auth, u => { const changed = (u && u.uid) !== (cur && cur.uid); cur = u; if (changed) subs.forEach(f => f(userOf(u))); });
  return {
    user: () => userOf(cur),
    uid: () => cur && cur.uid,
    token: () => cur ? cur.getIdToken() : Promise.resolve(null),
    onAuth: f => subs.push(f),
    async signIn() {                                       // true when signed in now, false when the page will redirect or was cancelled
      const p = new A.GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" });
      try { await A.signInWithPopup(auth, p); return true; }
      catch (e) {
        if (/popup-closed-by-user|cancelled-popup-request/.test(e.code || "")) return false;
        if (/popup-blocked|operation-not-supported/.test(e.code || "")) { await A.signInWithRedirect(auth, p); return false; }
        throw new Error(e.code === "auth/unauthorized-domain" ? "Sign-in is not enabled for this address yet." : (e.message || "Sign-in failed."));
      }
    },
    signOut: () => A.signOut(auth),
  };
}

/* ---------------- Supabase ---------------- */
async function supabaseBackend(fb) {
  const { createClient } = await import(SUPABASE_SDK);
  const sb = fb ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { accessToken: async () => (await fb.token()) || null })
                : createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, detectSessionInUrl: true, flowType: "pkce" } });
  const userOf = s => s && s.user ? {
    id: s.user.id, email: s.user.email,
    name: s.user.user_metadata?.full_name || s.user.user_metadata?.name || (s.user.email || "").split("@")[0],
    avatar: s.user.user_metadata?.avatar_url || s.user.user_metadata?.picture || "",
  } : null;
  let session = fb ? null : (await sb.auth.getSession()).data.session;
  const uidNow = () => fb ? fb.uid() : session.user.id;
  const tokenNow = async () => fb ? await fb.token() : session.access_token;
  // tells the database which Gmail this account belongs to (public.hello reads it from the sign-in token), for the owner's credit report
  let greeted = null;
  const hello = () => { const id = fb ? fb.uid() : session && session.user.id; if (id && id !== greeted) { greeted = id; sb.rpc("hello").then(() => {}, () => {}); } };
  hello();
  const urlCache = new Map();
  async function signed(bucket, path) {
    if (!path) return "";
    const key = bucket + "/" + path, hit = urlCache.get(key);
    if (hit && hit.until > Date.now()) return hit.url;
    const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 3600);
    if (error) return "";
    urlCache.set(key, { url: data.signedUrl, until: Date.now() + 50 * 60 * 1000 });
    return data.signedUrl;
  }
  return {
    demo: false, canUpload: true,
    user: () => fb ? fb.user() : userOf(session),
    idToken: () => fb ? fb.token() : Promise.resolve(null),      // proves who is asking to the owner's dashboard service
    onAuth(cb) { if (fb) fb.onAuth(u => { hello(); cb(u); }); else sb.auth.onAuthStateChange((_e, s) => { session = s; hello(); cb(userOf(s)); }); },
    async signIn() {
      if (fb) return fb.signIn();
      const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } });
      if (error) throw error;
      return false;
    },
    async signOut() { if (fb) { urlCache.clear(); return fb.signOut(); } await sb.auth.signOut(); session = null; },
    async list() {
      const { data, error } = await sb.from("scans").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    async get(id) {
      const { data, error } = await sb.from("scans").select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data;
    },
    thumbUrl: s => signed("scans", s.thumb_path),
    plyUrl: (s, key) => signed("scans", variantPath(s, key)),
    async create({ title, settings, file, onProgress }) {
      const uid = uidNow(), ext = (file.name.split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
      const { data: row, error } = await sb.from("scans").insert({ title, settings, status: "uploading", video_bytes: file.size }).select().single();
      if (error) throw error;
      const path = `${uid}/${row.id}.${ext}`;
      try {
        await xhrUpload(`${SUPABASE_URL}/storage/v1/object/videos/${path}`, file, await tokenNow(), onProgress);
      } catch (e) {
        await sb.from("scans").delete().eq("id", row.id);
        throw e;
      }
      const { error: e2 } = await sb.from("scans").update({ status: "uploaded", video_path: path }).eq("id", row.id);
      if (e2) throw e2;
      return row.id;
    },
    async retry(id) {
      const { error } = await sb.from("scans").update({ status: "uploaded", error: null }).eq("id", id);
      if (error) throw error;
    },
    async rename(id, title) { const { error } = await sb.from("scans").update({ title }).eq("id", id); if (error) throw error; },
    async remove(s) {
      const uid = uidNow();
      const files = [s.video_path].filter(Boolean);
      const { data: inScan } = await sb.storage.from("scans").list(`${uid}/${s.id}`);
      if (files.length) await sb.storage.from("videos").remove(files);
      if (inScan && inScan.length) await sb.storage.from("scans").remove(inScan.map(f => `${uid}/${s.id}/${f.name}`));
      const { error } = await sb.from("scans").delete().eq("id", s.id);
      if (error) throw error;
    },
  };
}

function xhrUpload(url, file, token, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.setRequestHeader("Authorization", "Bearer " + token);
    x.setRequestHeader("apikey", SUPABASE_ANON_KEY);
    x.setRequestHeader("x-upsert", "false");
    x.setRequestHeader("Content-Type", file.type || "video/mp4");
    x.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300) ? resolve() : reject(new Error(uploadError(x)));
    x.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again."));
    x.send(file);
  });
}
function uploadError(x) {
  try { const j = JSON.parse(x.responseText); if (/size/i.test(j.message || j.error || "")) return "That video is over the 50 MB upload limit."; return j.message || j.error || `Upload failed (HTTP ${x.status}).`; }
  catch { return `Upload failed (HTTP ${x.status}).`; }
}

/* the three versions of a finished scan; older rows only have ply_path */
export const VARIANTS = [
  ["alpha_clean", "Alpha clean", "The matted scan with stray, see-through splats removed."],
  ["alpha", "Alpha", "The matted scan exactly as trained."],
  ["rgb", "RGB", "Trained on the full video frames, background included: the baseline the matting is compared against."],
];
export const variantPath = (s, key) => (s.metrics && s.metrics.files && key ? s.metrics.files[key] : "") || (!key || key === "alpha_clean" || key === "alpha" ? s.ply_path : "") || "";
export const hasVariant = (s, key) => !!(s.metrics && s.metrics.files ? s.metrics.files[key] : (key === "alpha_clean" && s.ply_path));
const SAMPLE_METRICS = { flip: true, psnr_core: 27.66, splats: 20594, poses: "363 / 378 frames", files: { alpha_clean: "sample/mouse.ply", alpha: "sample/mouse_alpha.ply" } };

/* ---------------- demo ---------------- */
function demoBackend(fb) {
  const now = Date.now();
  const scans = [];                       // no sample scan: everyone starts with an empty list
  let user = null, cb = () => {};
  const SIM = [["uploaded", 3000], ["queued", 4000], ["running", 9000], ["fetching", 3000]];
  const own = {
    user: () => user,
    onAuth(f) { cb = f; },
    async signIn() { user = { id: "demo", name: "Demo visitor", email: "Sign in is off in demo mode", avatar: "" }; cb(user); return true; },
    async signOut() { user = null; cb(null); },
  };
  return {
    demo: !fb, demoData: !!fb,              // with Firebase: a real Google account, nothing stored yet
    canUpload: false,                       // no scan storage connected: uploads stay off rather than faking a result
    ...(fb ? { user: fb.user, onAuth: fb.onAuth, signIn: fb.signIn, signOut: fb.signOut } : own),
    async list() { return scans.map(s => ({ ...s })); },
    async get(id) { const s = scans.find(x => x.id === id); return s ? { ...s } : null; },
    thumbUrl: async s => s.thumb_path || "",
    plyUrl: async (s, key) => variantPath(s, key),
    async create() { throw new Error("Uploads are off until scan storage is connected."); },
    async createSimulated({ title, settings, file, onProgress }) {
      const id = "demo-" + Math.random().toString(36).slice(2, 8);
      const s = { id, title, settings, status: "uploading", created_at: new Date().toISOString(), video_bytes: file.size, metrics: null };
      scans.unshift(s);
      for (let p = 0; p <= 1.001; p += 0.1) { onProgress && onProgress(Math.min(1, p)); await sleep(120); }
      (async () => {
        for (const [st, ms] of SIM) { s.status = st; await sleep(ms); }
        Object.assign(s, { status: "done", ply_path: "sample/mouse.ply", thumb_path: "sample/mouse.jpg", ply_bytes: 9747068,
          metrics: SAMPLE_METRICS, note: "Demo mode shows the sample scan as the result." });
      })();
      return id;
    },
    async retry(id) { const s = scans.find(x => x.id === id); if (s) s.status = "uploaded"; },
    async rename(id, title) { const s = scans.find(x => x.id === id); if (s) s.title = title; },
    async remove(s) { const i = scans.findIndex(x => x.id === s.id); if (i >= 0) scans.splice(i, 1); },
  };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
