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


-- ============================================================================================================
-- OWNER'S DASHBOARD: START. This block can be pasted into the SQL Editor on its own, and run again at any time.
-- Two tables only the dashboard service (cloud/admin_stats.py, service-role key) can read: which Gmail belongs to which
-- user id, and one line per GPU run. The log has no title and no typed text, and it stays when the scan is deleted.

create table if not exists public.profiles (
  user_id    text primary key,                            -- Firebase user id
  email      text not null,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);
create table if not exists public.usage_log (
  id            bigint generated always as identity primary key,
  scan_id       uuid,                                     -- no foreign key: the line outlives the scan
  user_id       text,
  ended_at      timestamptz not null default now(),
  status        text,                                     -- done | failed; null while a run whose scan was deleted has not reported back
  settings      jsonb,                                    -- through usage_settings() below
  video_bytes   bigint,
  video_seconds numeric,                                  -- null when the length is not known
  gpu_seconds   numeric,
  backend       text                                      -- modal | kaggle
);
create index if not exists usage_log_scan on public.usage_log (scan_id);

-- no policies: with row-level security on, that shuts out everyone but the service role. Supabase also grants new tables to
-- the site's roles by default, so those grants are taken away as well.
alter table public.profiles enable row level security;
alter table public.usage_log enable row level security;
revoke all on public.profiles, public.usage_log from public, anon, authenticated;
revoke all on sequence public.usage_log_id_seq from public, anon, authenticated;
grant select on public.profiles, public.usage_log to service_role;
grant update (status, gpu_seconds, video_seconds, backend, ended_at) on public.usage_log to service_role;   -- the worker fills in a deleted scan's run

-- The site calls this after sign-in. It takes no arguments: id and address come from the signed token, so nobody can
-- register someone else's address, and only an address Google has verified counts.
create or replace function public.hello() returns void language sql security definer set search_path = '' as $$
  insert into public.profiles as p (user_id, email)
  select t.j ->> 'sub', lower(t.j ->> 'email') from (select auth.jwt() as j) t
  where t.j ->> 'sub' <> '' and t.j ->> 'email' <> '' and t.j -> 'email_verified' = 'true'::jsonb
  on conflict (user_id) do update set email = excluded.email, last_seen = now()
    where p.email <> excluded.email or p.last_seen < now() - interval '1 minute'
$$;

-- a positive number out of a jsonb value, or null for anything else
create or replace function public.usage_number(v jsonb) returns numeric language sql immutable set search_path = '' as $$
  select case when v #>> '{}' ~ '^[0-9]{1,9}([.][0-9]{1,20})?$' then (v #>> '{}')::numeric end
$$;

-- A scan's settings without anything a person typed. The browser writes the settings, so besides the free-text options
-- (type "text" in ui/majja3d/server.py SCHEMA) everything is dropped that does not look like a number, a switch or a short choice.
create or replace function public.usage_settings(s jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'subject', case when s ->> 'subject' in ('auto', 'person', 'room') then s ->> 'subject' end,
    'quality', case when s ->> 'quality' in ('quick', 'fast', 'balanced', 'high') then s ->> 'quality' end,
    'values', (select jsonb_object_agg(k.key, k.value) from (
        select e.key, e.value from jsonb_each(case when jsonb_typeof(s -> 'values') = 'object' then s -> 'values' else '{}'::jsonb end) e
        where e.key not in ('target', 'brush_args', 'name') and e.key ~ '^[a-z_]{1,24}$'
          and case jsonb_typeof(e.value) when 'boolean' then true when 'number' then length(e.value::text) < 16
                                         when 'string' then e.value #>> '{}' ~ '^[a-z0-9_-]{1,16}$' else false end
        limit 60) k)))
$$;

-- One line for each run that ends. A retried scan ends again and gets another line. Only the worker can end a run
-- (scans_guard refuses it to everyone else). Numbers left over from an earlier attempt are not counted twice: a run that
-- really ran writes new metrics as it ends. Whatever goes wrong in here, the scan itself is still saved.
create or replace function public.usage_note() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') = 'service_role' and public.usage_number(new.metrics -> 'gpu_seconds') > 0 then
    insert into public.usage_log (scan_id, user_id, status, settings, video_bytes, video_seconds, gpu_seconds, backend)
    values (new.id, new.user_id, new.status, public.usage_settings(new.settings), new.video_bytes, public.usage_number(new.metrics -> 'video_seconds'),
            public.usage_number(new.metrics -> 'gpu_seconds'), coalesce(new.metrics ->> 'backend', case when new.kaggle_name like 'modal:%' then 'modal' end));
  end if;
  return null;
exception when others then
  raise warning 'usage_log: %', sqlerrm;
  return null;
end $$;
drop trigger if exists scans_usage on public.scans;
create trigger scans_usage after update on public.scans for each row
  when (old.status not in ('done', 'failed') and new.status in ('done', 'failed') and new.metrics is distinct from old.metrics)
  execute function public.usage_note();

-- A scan deleted while its run is under way: the run goes on using the GPU, but the worker's last update finds no row any more.
-- So the line is written now, without a status, and the worker fills it in when the run ends (settle() in cloud/supabase_worker.py).
create or replace function public.usage_deleted() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.usage_log (scan_id, user_id, settings, video_bytes) values (old.id, old.user_id, public.usage_settings(old.settings), old.video_bytes);
  return null;
exception when others then
  raise warning 'usage_log: %', sqlerrm;
  return null;
end $$;
drop trigger if exists scans_usage_deleted on public.scans;
create trigger scans_usage_deleted after delete on public.scans for each row
  when (old.status in ('queued', 'running', 'fetching')) execute function public.usage_deleted();

-- The browser reports the size of its upload once, when it adds the scan; afterwards only the worker may change it.
create or replace function public.scans_size() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.video_bytes is distinct from old.video_bytes and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'the video size cannot be changed';
  end if;
  return new;
end $$;
drop trigger if exists scans_size on public.scans;
create trigger scans_size before update on public.scans for each row execute function public.scans_size();

-- Bytes really stored, per account (the first folder of a file's name) and bucket: counts files whose scan is gone, and trusts no browser.
create or replace function public.storage_used() returns table (user_id text, bucket text, bytes numeric)
language sql stable security definer set search_path = '' as $$
  select case when o.name like '%/%' then split_part(o.name, '/', 1) end, o.bucket_id, sum(coalesce(public.usage_number(o.metadata -> 'size'), 0))
  from storage.objects o where o.bucket_id in ('videos', 'scans') group by 1, 2
$$;

-- new functions are open to everyone by default: only hello() may be called from the site
revoke all on function public.usage_number(jsonb), public.usage_settings(jsonb), public.usage_note(), public.usage_deleted(), public.scans_size(), public.storage_used()
  from public, anon, authenticated;
grant execute on function public.storage_used() to service_role;
revoke all on function public.hello() from public, service_role;
grant execute on function public.hello() to anon, authenticated;

-- the runs that ended before this log existed (updated_at is the closest thing to their end that was kept)
insert into public.usage_log (scan_id, user_id, ended_at, status, settings, video_bytes, video_seconds, gpu_seconds, backend)
select s.id, s.user_id, s.updated_at, s.status, public.usage_settings(s.settings), s.video_bytes, public.usage_number(s.metrics -> 'video_seconds'),
       public.usage_number(s.metrics -> 'gpu_seconds'), coalesce(s.metrics ->> 'backend', case when s.kaggle_name like 'modal:%' then 'modal' end)
from public.scans s
where s.status in ('done', 'failed') and public.usage_number(s.metrics -> 'gpu_seconds') > 0
  and not exists (select 1 from public.usage_log l where l.scan_id = s.id)
order by s.updated_at;

notify pgrst, 'reload schema';                            -- the Data API sees the new tables at once
-- OWNER'S DASHBOARD: END
-- ============================================================================================================
