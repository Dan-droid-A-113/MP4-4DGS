// Fill these in from Supabase -> Project Settings -> API. The anon key is meant to be public:
// every table and file is protected by row-level security, so a visitor can only ever reach their own scans.
// Leave both empty to run the site in demo mode (no sign-in, one sample scan, uploads are simulated).
export const SUPABASE_URL = "";
export const SUPABASE_ANON_KEY = "";

export const LIMITS = {
  maxUploadMB: 50,       // Supabase free plan: 50 MB per file. Bigger videos are shrunk in the browser first.
  storageMB: 1024,       // Supabase free plan: 1 GB for the whole project
};
