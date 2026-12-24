-- majja3d hosted app: run once in Supabase -> SQL Editor -> New query -> Run.
-- Sign-in is Firebase Auth (Google). Supabase accepts the Firebase ID token once the Firebase project
-- (majja3d) is added under Authentication -> Sign In / Providers -> Third-party Auth -> Firebase.
-- A Firebase user's id is the token's "sub" (text, not a uuid). Firebase tokens carry no "role" claim,
-- so requests arrive as the anon role: the policies below admit anon and authenticated, and match on sub.
-- Supabase rejects tokens from any Firebase project that is not registered, so sub can be trusted.
-- One table (public.scans) and two private buckets. Row-level security means a signed-in user can only
-- see, add and delete their own scans and files. Only the worker (service-role key, in GitHub secrets)
-- can move a scan through the processing states or attach results.

create table if not exists public.scans (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null default (auth.jwt() ->> 'sub'),  -- Firebase user id
  title       text not null default 'Untitled scan' check (char_length(title) <= 80),
  settings    jsonb not null default '{}'::jsonb,         -- {"subject": "auto"|"person", "quality": "quick"|"balanced"|"high"}
  status      text not null default 'uploading'
              check (status in ('uploading', 'uploaded', 'queued', 'running', 'fetching', 'done', 'failed')),
  video_path  text,                                       -- videos/<user_id>/<id>.<ext>
  video_bytes bigint default 0,
  ply_path    text,                                       -- scans/<user_id>/<id>/scan.ply
  thumb_path  text,                                       -- scans/<user_id>/<id>/thumb.jpg
  ply_bytes   bigint default 0,
  metrics     jsonb,                                      -- {"splats", "psnr_core", "poses", "minutes", "flip"}
  kaggle_name text,
  error       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists scans_user_created on public.scans (user_id, created_at desc);
create index if not exists scans_status on public.scans (status);

alter table public.scans enable row level security;
-- the Data API does not expose new tables by itself on this project: grant the row-level-secured table explicitly
grant select, insert, update, delete on public.scans to anon, authenticated;
grant all on public.scans to service_role;

-- the signed-in Firebase user, or null for a visitor without a token
create or replace function public.me() returns text language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '') $$;

drop policy if exists "own scans: read" on public.scans;
drop policy if exists "own scans: add" on public.scans;
drop policy if exists "own scans: change" on public.scans;
drop policy if exists "own scans: delete" on public.scans;
create policy "own scans: read"   on public.scans for select to anon, authenticated using (user_id = public.me());
create policy "own scans: add"    on public.scans for insert to anon, authenticated with check (user_id = public.me() and status = 'uploading');
create policy "own scans: change" on public.scans for update to anon, authenticated using (user_id = public.me()) with check (user_id = public.me());
create policy "own scans: delete" on public.scans for delete to anon, authenticated using (user_id = public.me());

-- Users may only rename a scan, attach their own upload and mark it finished, or ask for a failed scan to be retried.
-- Everything else (results, metrics, processing states) is written by the worker with the service role.
create or replace function public.scans_guard() returns trigger language plpgsql as $$
declare
  own text;
begin
  new.updated_at := now();
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  if new.id <> old.id or new.created_at is distinct from old.created_at
     or new.user_id <> old.user_id or new.ply_path is distinct from old.ply_path or new.thumb_path is distinct from old.thumb_path
     or new.metrics is distinct from old.metrics or new.kaggle_name is distinct from old.kaggle_name
     or new.settings is distinct from old.settings or new.ply_bytes is distinct from old.ply_bytes then
    raise exception 'only the title can be changed';
  end if;
  if new.status <> old.status and not (
       (old.status = 'uploading' and new.status = 'uploaded') or
       (old.status = 'failed' and new.status = 'uploaded' and old.video_path is not null)) then
    raise exception 'status change % -> % is not allowed', old.status, new.status;
  end if;
  if new.video_path is distinct from old.video_path and old.status <> 'uploading' then
    raise exception 'the video can only be set while uploading';
  end if;
  -- the worker opens video_path with a key that skips the storage rules, so it may only ever name this scan's own upload
  own := new.user_id || '/' || new.id::text || '.';
  if new.video_path is distinct from old.video_path and not (
       left(new.video_path, length(own)) = own and substr(new.video_path, length(own) + 1) ~ '^[a-z0-9]+$') then
    raise exception 'the video must be this scan''s own upload';
  end if;
  return new;
end $$;
drop trigger if exists scans_guard on public.scans;
create trigger scans_guard before update on public.scans for each row execute function public.scans_guard();

-- A new row starts empty. The browser supplies the title, the settings and the upload size; everything the worker owns
-- (results, metrics, run id, error, timestamps) is reset here, so a hand-made request cannot plant values the worker trusts.
create or replace function public.scans_new() returns trigger language plpgsql as $$
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  new.video_path := null;
  new.ply_path := null;
  new.thumb_path := null;
  new.ply_bytes := 0;
  new.metrics := null;
  new.kaggle_name := null;
  new.error := null;
  new.created_at := now();
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists scans_new on public.scans;
create trigger scans_new before insert on public.scans for each row execute function public.scans_new();

-- Storage: private buckets, files live under a folder named after the user's id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('videos', 'videos', false, 52428800, array['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']),
       ('scans', 'scans', false, 52428800, null)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "own videos: upload" on storage.objects;
drop policy if exists "own videos: read" on storage.objects;
drop policy if exists "own videos: delete" on storage.objects;
drop policy if exists "own scan files: read" on storage.objects;
drop policy if exists "own scan files: delete" on storage.objects;
create policy "own videos: upload" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'videos' and (storage.foldername(name))[1] = public.me());
create policy "own videos: read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = public.me());
create policy "own videos: delete" on storage.objects for delete to anon, authenticated
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = public.me());
-- scan results are written only by the worker; owners can read and delete them
create policy "own scan files: read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'scans' and (storage.foldername(name))[1] = public.me());
create policy "own scan files: delete" on storage.objects for delete to anon, authenticated
  using (bucket_id = 'scans' and (storage.foldername(name))[1] = public.me());
