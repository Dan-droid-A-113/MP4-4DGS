// Fill these in from Supabase -> Project Settings -> API. The anon key is meant to be public:
// every table and file is protected by row-level security, so a visitor can only ever reach their own scans.
// Leave both empty to run the site in demo mode (no sign-in, one sample scan, uploads are simulated).
export const SUPABASE_URL = "https://vrhipporcsdmqscebhhj.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_fe8YvSGFl8SDmWQM6WaGiA_asjEGYih";   // publishable key: safe in the browser

// Firebase project "majja3d": Google sign-in. These values identify the project and are meant to be public;
// only sign-ins from the domains authorised in the Firebase console (this site, localhost, 127.0.0.1) work.
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBZSsygz16hKUc86WgTIo5fYMq8siTu93U",
  authDomain: "majja3d.firebaseapp.com",
  projectId: "majja3d",
  appId: "1:88275885595:web:cdbc9552e25892c11b22be",
};

// The owner's dashboard: the address of its service, encrypted with the owner's e-mail (cloud/make_admin_lock.py prints
// this line). It opens only for the owner's account; leave it empty to have no dashboard.
export const ADMIN_LOCK = "TWFzdcNMNAd8SCox1NV1M9g38kittfQsS1gGRKWHZALrtMI0owue55WVjAvfNqVhLNcoBNYPQRFLm10nKiLmTSm5IsTgjL4D4v1ToZI";

export const LIMITS = {
  maxUploadMB: 50,       // Supabase free plan: 50 MB per file. Bigger videos are shrunk in the browser first.
  storageMB: 1024,       // Supabase free plan: 1 GB for the whole project
};
