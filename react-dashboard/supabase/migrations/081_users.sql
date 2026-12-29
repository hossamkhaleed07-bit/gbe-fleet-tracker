-- =====================================================================
-- 081  The "Users" page: accounts of the dashboard, for system administrators
--      (صفحة المستخدمين)
--
--  Paste this WHOLE file in the Supabase SQL Editor and run it once.  It ends with the check:
--  10 rows, all of them must say ok = true.
--
--  It has no begin/commit: the editor sends the file as one transaction, so an error anywhere
--  undoes everything.  The first step makes sure of that, and STOPs before any change if not.
--
--  What it does
--    1  three closed tables: departments, profiles, access_audit_log (append-only)
--    2  one row in profiles for each dashboard account, copied from its current role
--    3  private.app_role() still takes the role from the token, and then asks profiles whether
--       the account is still open.  It can only refuse, never give a role.  So a stop, a new
--       role or a new password applies on the next request.
--    4  stations and vehicles (open to every signed-in account) also refuse a closed account
--    5  functions for the page (admins) and for choosing a new password (server only)
--
--  Nobody's access changes: before the end it runs the real check on every account and STOPs
--  if one of them would be refused.  Portal accounts (portal_supervisor) are not touched.
--  In an emergency: 081_emergency.sql.   To remove it: 081_rollback.sql.
-- =====================================================================

select set_config('users_081.tx', pg_current_xact_id()::text, true), set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------
-- 0. STOP, and change nothing, if the database is not what 081 was built for.
-- ---------------------------------------------------------------------
do $$
declare v text;
begin
  if coalesce(current_setting('users_081.tx', true), '') <> pg_current_xact_id()::text then
    raise exception 'STOP: this file is not running as one transaction. Nothing was changed.'; end if;
  select string_agg(t, ', ') into v from unnest(array['departments', 'profiles', 'access_audit_log', 'modules', 'user_permissions']) t where to_regclass('public.' || t) is not null;
  if v is not null or to_regclass('private.users_081_saved') is not null then
    raise exception 'STOP: 081 is already installed, or its tables exist (%). Nothing was changed.', coalesce(v, 'users_081_saved'); end if;
  if not exists (select 1 from pg_proc where oid = to_regprocedure('private.app_role()') and not prosecdef and proowner = current_user::regrole
                 and md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) = 'a689efce2f27228ee83a084e6db46212') then
    raise exception 'STOP: private.app_role() is not the version checked on 29 Dec. Nothing was changed.'; end if;
  if to_regclass('public.supervisors') is null then raise exception 'STOP: 077 is not installed. Nothing was changed.'; end if;

  select string_agg(distinct raw_app_meta_data ->> 'project', ', ') into v from auth.users where raw_app_meta_data ->> 'role' in ('admin', 'fleet_manager', 'project_supervisor', 'viewer')
    and nullif(raw_app_meta_data ->> 'project', '') is not null and raw_app_meta_data ->> 'project' not in ('FDP', 'ADM', 'LMS', 'JDL', 'MGF');
  if v is not null then raise exception 'STOP: an account has a project outside the list: %. Nothing was changed.', v; end if;
  if exists (select 1 from auth.users where raw_app_meta_data ->> 'role' = 'project_supervisor' and nullif(raw_app_meta_data ->> 'project', '') is null) then
    raise exception 'STOP: a project supervisor has no project. Nothing was changed.'; end if;
  if not exists (select 1 from auth.users where raw_app_meta_data ->> 'role' = 'admin' and coalesce(banned_until <= now(), true)) then
    raise exception 'STOP: there is no active admin. Nothing was changed.'; end if;
  if exists (select 1 from pg_policies where coalesce(qual, '') || coalesce(with_check, '') ~ '(app|user)_metadata')
     or exists (select 1 from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and prosrc ~ '(app|user)_metadata' and proname not in ('app_role', 'app_project')) then
    raise exception 'STOP: something besides app_role and app_project reads the role from the token. Nothing was changed.'; end if;
end $$;

-- What 081 replaces, word for word: the rollback puts "before" back.
create table private.users_081_saved (name text primary key, before text, after text);
insert into private.users_081_saved (name, before) select 'private.app_role()', pg_get_functiondef('private.app_role()'::regprocedure);
revoke all on private.users_081_saved from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1. Tables.  Closed to everyone: the functions below are the only way in.
-- ---------------------------------------------------------------------
create table public.departments (key text primary key, name_en text not null, name_ar text not null, sort integer not null);
insert into public.departments values
  ('ceo', 'CEO', 'الإدارة العليا', 1), ('finance', 'Finance', 'المالية', 2), ('emu', 'EMU', 'EMU', 3), ('fleet', 'Fleet', 'الأسطول', 4), ('project_manager', 'Project Manager', 'إدارة المشاريع', 5);

create table public.profiles (
  id uuid primary key,                       -- auth.users.id
  full_name text constraint profiles_name check (btrim(full_name) <> '' and length(full_name) <= 120),
  department text references public.departments (key),
  role text not null constraint profiles_role check (role in ('admin', 'fleet_manager', 'project_supervisor', 'viewer', 'custom')),      -- custom opens nothing before 082
  project text constraint profiles_project check (project in ('FDP', 'ADM', 'LMS', 'JDL', 'MGF')),
  account_status text not null default 'active' constraint profiles_status check (account_status in ('active', 'suspended')),
  must_change_password boolean not null default false,
  sessions_valid_from timestamptz,           -- older sessions are refused
  password_reset_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_project_required check (role <> 'project_supervisor' or project is not null)
);

create table public.access_audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid default auth.uid(),
  actor_email text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  target_id uuid not null,
  target_email text,
  action text not null constraint access_audit_action check (action in ('seeded', 'created', 'edited', 'stopped', 'reactivated', 'password_reset', 'password_changed')),
  old jsonb,
  new jsonb,
  -- five fields and nothing else: a password can never be written here
  constraint access_audit_fields check ((coalesce(old, '{}') || coalesce(new, '{}')) - array['full_name', 'role', 'project', 'department', 'account_status'] = '{}'::jsonb)
);

alter table public.departments enable row level security;
alter table public.profiles enable row level security;
alter table public.access_audit_log enable row level security;
revoke all on public.departments, public.profiles, public.access_audit_log from public, anon, authenticated, service_role;
revoke all on sequence public.access_audit_log_id_seq from public, anon, authenticated, service_role;

create function private.access_append_only() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'USERS_APPEND_ONLY'; end $$;
create trigger access_audit_no_change before update or delete on public.access_audit_log for each row execute function private.access_append_only();
create trigger access_audit_no_truncate before truncate on public.access_audit_log for each statement execute function private.access_append_only();

-- Also for SQL typed by hand: accounts are never deleted, and one admin who can sign in stays.
create function private.profiles_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'USERS_NEVER_DELETED'; end if;
  if old.role = 'admin' and old.account_status = 'active' and (new.role <> 'admin' or new.account_status <> 'active')
     and not exists (select 1 from public.profiles p join auth.users u on u.id = p.id
                     where p.id <> old.id and p.role = 'admin' and p.account_status = 'active' and not p.must_change_password and coalesce(u.banned_until <= now(), true)) then
    raise exception 'USERS_LAST_ADMIN'; end if;
  new.updated_at := now();
  return new;
end $$;
create trigger profiles_guard before update or delete on public.profiles for each row execute function private.profiles_guard();

-- ---------------------------------------------------------------------
-- 2. The accounts of today.  Only the role and the project are copied: no name, no email.
--    A banned account is copied as stopped.
-- ---------------------------------------------------------------------
with s as (
  insert into public.profiles (id, role, project, account_status)
  select id, raw_app_meta_data ->> 'role', nullif(raw_app_meta_data ->> 'project', ''), case when banned_until > now() then 'suspended' else 'active' end
  from auth.users where raw_app_meta_data ->> 'role' in ('admin', 'fleet_manager', 'project_supervisor', 'viewer')
  returning *
)
insert into public.access_audit_log (target_id, target_email, action, new)
select s.id, u.email, 'seeded', jsonb_strip_nulls(jsonb_build_object('role', s.role, 'project', s.project)) from s join auth.users u on u.id = s.id;

-- ---------------------------------------------------------------------
-- 3. Is this account still open?
-- ---------------------------------------------------------------------
-- ok | stopped | signed_out | change_password | refresh (the token has an old role or project)
create function private.account_gate(p_user uuid, p_role text, p_project text, p_session text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v public.profiles;
begin
  select * into v from public.profiles where id = p_user;
  if v.id is null then return 'ok'; end if;
  if v.account_status <> 'active' then return 'stopped'; end if;
  -- 5 seconds: the clock of the sign-in server may be a little behind the database's
  if v.sessions_valid_from is not null and not exists (
       select 1 from auth.sessions s where s.id = case when p_session ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then p_session::uuid end
         and s.user_id = p_user and s.created_at >= v.sessions_valid_from - interval '5 seconds') then return 'signed_out'; end if;
  if v.must_change_password then return 'change_password'; end if;
  if v.role <> coalesce(p_role, '') or (v.role <> 'custom' and coalesce(v.project, '') <> coalesce(p_project, '')) then return 'refresh'; end if;
  return 'ok';
end $$;

-- The one existing function that changes.  The role still comes from the token; a closed account gets ''.
create or replace function private.app_role() returns text
language plpgsql stable security definer set search_path = '' as $$
declare j jsonb := auth.jwt(); m jsonb := j -> 'app_metadata'; r text := coalesce(m ->> 'role', ''); v record;
begin
  if r in ('', 'portal_supervisor') then return r; end if;
  select p.role, p.project, p.account_status, p.must_change_password, p.sessions_valid_from into v from public.profiles p where p.id = (j ->> 'sub')::uuid;
  if not found or (v.account_status = 'active' and not v.must_change_password and v.sessions_valid_from is null
                   and v.role = r and (r = 'custom' or coalesce(v.project, '') = coalesce(m ->> 'project', ''))) then return r; end if;
  if private.account_gate((j ->> 'sub')::uuid, r, m ->> 'project', j ->> 'session_id') = 'ok' then return r; end if;
  return '';
end $$;

-- For the two tables that ask no role.  custom is refused here too, until 082.
create function private.account_open() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('', 'portal_supervisor') or private.app_role() not in ('', 'custom')
$$;
create policy "users: closed accounts blocked" on public.stations as restrictive for all to authenticated
  using ((select private.account_open())) with check ((select private.account_open()));
create policy "users: closed accounts blocked" on public.vehicles as restrictive for all to authenticated
  using ((select private.account_open())) with check ((select private.account_open()));

-- The dashboard asks this on load, on coming back to the tab, and every minute.
create function public.my_account() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('state', private.account_gate(auth.uid(), auth.jwt() -> 'app_metadata' ->> 'role', auth.jwt() -> 'app_metadata' ->> 'project', auth.jwt() ->> 'session_id'))
$$;

-- ---------------------------------------------------------------------
-- 4. For the Users page: an active admin only.
-- ---------------------------------------------------------------------
create function private.users_require_admin() returns void language plpgsql security definer set search_path = '' as $$
begin
  if private.app_role() <> 'admin' or not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and account_status = 'active') then
    raise exception 'USERS_ADMIN_ONLY' using errcode = '42501'; end if;
end $$;

-- The start of every change: one at a time, and the caller is checked after waiting.
create function private.users_target(p_user uuid) returns public.profiles language plpgsql security definer set search_path = '' as $$
declare v public.profiles; r text;
begin
  perform pg_advisory_xact_lock(hashtext('users-081'));
  perform private.users_require_admin();
  if p_user = auth.uid() then raise exception 'USERS_NOT_YOURSELF'; end if;
  select coalesce(raw_app_meta_data ->> 'role', '') into r from auth.users where id = p_user;
  if not found then raise exception 'USERS_NOT_FOUND'; end if;
  if r = 'portal_supervisor' then raise exception 'USERS_PORTAL_ACCOUNT'; end if;
  select * into v from public.profiles where id = p_user for update;
  return v;
end $$;

-- p_has: the role the account already has.  An old role stays only where it is; custom waits for 082.
create function private.users_check_role(p_role text, p_project text, p_has text) returns void language plpgsql set search_path = '' as $$
begin
  if p_role is null or (p_role <> 'admin' and p_role is distinct from p_has) or p_role not in ('admin', 'fleet_manager', 'project_supervisor', 'viewer') then
    raise exception 'USERS_ROLE_INVALID'; end if;
  if p_role = 'project_supervisor' and nullif(p_project, '') is null then raise exception 'USERS_PROJECT_REQUIRED'; end if;
  if p_role = 'project_supervisor' and p_project not in ('FDP', 'ADM', 'LMS', 'JDL', 'MGF') then raise exception 'USERS_PROJECT_INVALID'; end if;
end $$;

create function private.users_row(v public.profiles) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('role', v.role, 'project', v.project, 'account_status', v.account_status, 'must_change_password', v.must_change_password)
$$;

-- "unfinished": what is saved here and what the sign-in system has are not the same yet
create function public.user_admin_list() returns table (id uuid, email text, full_name text, role text, project text, department text, state text, registered boolean, last_sign_in_at timestamptz, is_me boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.users_require_admin();
  return query select u.id, u.email::text, p.full_name, coalesce(p.role, m.role), case when p.id is null then m.project else p.project end, p.department,
    case when p.id is null or m.role is distinct from p.role or (p.role <> 'custom' and m.project is distinct from p.project)
              or (p.account_status = 'suspended') is distinct from coalesce(u.banned_until > now(), false) then 'unfinished'
         when p.account_status = 'suspended' then 'stopped' when p.must_change_password then 'first' else 'active' end,
    p.id is not null, u.last_sign_in_at, u.id = auth.uid()
  from auth.users u left join public.profiles p on p.id = u.id
    cross join lateral (select nullif(u.raw_app_meta_data ->> 'role', '') as role, nullif(u.raw_app_meta_data ->> 'project', '') as project) m
  where m.role is distinct from 'portal_supervisor'
  order by p.full_name nulls last, u.email;
end $$;

create function public.user_admin_log(p_limit integer default 200) returns table (id bigint, at timestamptz, actor_email text, target_email text, action text, old jsonb, new jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.users_require_admin();
  return query select l.id, l.at, l.actor_email, l.target_email, l.action, l.old, l.new from public.access_audit_log l order by l.id desc limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end $$;

-- Before an account is made: may this admin, with this email and role?
create function public.user_admin_check_new(p_email text, p_role text, p_project text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.users_require_admin();
  if coalesce(p_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(p_email) > 254 then raise exception 'USERS_EMAIL_INVALID'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = lower(p_email)) then raise exception 'USERS_EMAIL_USED'; end if;
  perform private.users_check_role(p_role, p_project, null);
end $$;

-- Adds the row of a new account (which must then change its password), or edits one.  -> the saved row
create function public.user_admin_save(p_user uuid, p_full_name text, p_role text, p_project text, p_department text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.profiles := private.users_target(p_user); n public.profiles; v_token jsonb; a jsonb; b jsonb;
begin
  select coalesce(raw_app_meta_data, '{}') into v_token from auth.users where id = p_user;
  perform private.users_check_role(p_role, p_project, coalesce(o.role, v_token ->> 'role'));
  if nullif(btrim(p_full_name), '') is null then raise exception 'USERS_NAME_REQUIRED'; end if;
  if length(btrim(p_full_name)) > 120 then raise exception 'USERS_NAME_INVALID'; end if;
  if nullif(p_department, '') is not null and not exists (select 1 from public.departments where key = p_department) then raise exception 'USERS_DEPARTMENT_INVALID'; end if;
  insert into public.profiles as p (id, full_name, role, project, department, must_change_password)
  values (p_user, btrim(p_full_name), p_role,
          case when p_role = 'project_supervisor' then p_project when p_role = o.role then o.project when o.id is null and p_role = v_token ->> 'role' then nullif(v_token ->> 'project', '') end,
          nullif(p_department, ''), nullif(v_token ->> 'role', '') is null)
  on conflict (id) do update set full_name = excluded.full_name, role = excluded.role, project = excluded.project, department = excluded.department
  returning * into n;
  select jsonb_object_agg(k, x.v), jsonb_object_agg(k, y.v) into a, b from unnest(array['full_name', 'role', 'project', 'department']) k,
    lateral (select to_jsonb(o) ->> k as v) x, lateral (select to_jsonb(n) ->> k as v) y where x.v is distinct from y.v;
  if b is not null or o.id is null then
    insert into public.access_audit_log (target_id, target_email, action, old, new)
    select p_user, u.email, case when o.id is null then 'created' else 'edited' end, case when o.id is not null then a end, b from auth.users u where u.id = p_user;
  end if;
  return private.users_row(n);
end $$;

create function public.user_admin_set_active(p_user uuid, p_active boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.profiles := private.users_target(p_user); n public.profiles; v_new text := case when p_active then 'active' else 'suspended' end;
begin
  if o.id is null then raise exception 'USERS_NOT_FINISHED'; end if;
  if p_active is null then raise exception 'USERS_STATUS_INVALID'; end if;
  if o.account_status = v_new then return private.users_row(o); end if;
  update public.profiles set account_status = v_new, sessions_valid_from = now() where id = p_user returning * into n;
  insert into public.access_audit_log (target_id, target_email, action, old, new)
  select p_user, u.email, case when p_active then 'reactivated' else 'stopped' end, jsonb_build_object('account_status', o.account_status), jsonb_build_object('account_status', v_new) from auth.users u where u.id = p_user;
  return private.users_row(n);
end $$;

-- A new temporary password: called before it is set (the account closes, one line in the log)
-- and again after it is set (p_again), so nothing done in between can lift the mark.
create function public.user_admin_mark_reset(p_user uuid, p_again boolean default false) returns void language plpgsql security definer set search_path = '' as $$
declare o public.profiles := private.users_target(p_user);
begin
  if o.id is null then raise exception 'USERS_NOT_FINISHED'; end if;
  if o.account_status <> 'active' then raise exception 'USERS_STOPPED'; end if;
  update public.profiles set must_change_password = true, sessions_valid_from = now(), password_reset_at = clock_timestamp() where id = p_user;
  if not coalesce(p_again, false) then
    insert into public.access_audit_log (target_id, target_email, action) select p_user, u.email, 'password_reset' from auth.users u where u.id = p_user;
  end if;
end $$;

-- What is saved, for "Finish"; null when the account has no row yet
create function public.user_admin_read(p_user uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.profiles := private.users_target(p_user);
begin return case when o.id is not null then private.users_row(o) end; end $$;

-- ---------------------------------------------------------------------
-- 5. For the function dashboard-password only (the server's own key).
-- ---------------------------------------------------------------------
create function public.user_password_begin(p_user uuid) returns timestamptz language sql stable security definer set search_path = '' as $$
  select password_reset_at from public.profiles where id = p_user
$$;
-- p_reset_at: what user_password_begin answered.  If an admin gave a new temporary password in between, the mark stays.
create function public.user_password_changed(p_user uuid, p_reset_at timestamptz) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('users-081'));
  update public.profiles set must_change_password = false, sessions_valid_from = now()
  where id = p_user and account_status = 'active' and password_reset_at is not distinct from p_reset_at;
  if not found then return not exists (select 1 from public.profiles where id = p_user); end if;
  insert into public.access_audit_log (actor_id, actor_email, target_id, target_email, action) select u.id, u.email, u.id, u.email, 'password_changed' from auth.users u where u.id = p_user;
  return true;
end $$;

-- ---------------------------------------------------------------------
-- 6. Who may call what.
-- ---------------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, n.nspname, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where (n.nspname = 'private' and p.proname in ('access_append_only', 'profiles_guard', 'account_gate', 'account_open', 'users_require_admin', 'users_target', 'users_check_role', 'users_row'))
              or (n.nspname = 'public' and (p.proname = 'my_account' or p.proname like 'user\_admin\_%' or p.proname like 'user\_password\_%')) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
    if f.proname in ('account_open', 'my_account') or f.proname like 'user\_admin\_%' then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname like 'user\_password\_%' then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
update private.users_081_saved set after = pg_get_functiondef('private.app_role()'::regprocedure) where name = 'private.app_role()';
insert into private.users_081_saved (name, after) select 'public.my_account()', pg_get_functiondef('public.my_account()'::regprocedure);

-- ---------------------------------------------------------------------
-- 7. The last guard: the real check on every account.  One refused = nothing is installed.
-- ---------------------------------------------------------------------
do $$
declare n integer;
begin
  select count(*) into n from auth.users u where u.raw_app_meta_data ->> 'role' in ('admin', 'fleet_manager', 'project_supervisor', 'viewer') and coalesce(u.banned_until <= now(), true)
    and private.account_gate(u.id, u.raw_app_meta_data ->> 'role', u.raw_app_meta_data ->> 'project', null) <> 'ok';
  if n > 0 then raise exception 'STOP: % accounts would lose access. Nothing was changed.', n; end if;
end $$;
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 8. The check (the same as 081_verify.sql).  Paste the 10 rows; ok must be true in all of them.
-- ---------------------------------------------------------------------
with acc as (
  select u.id, u.raw_app_meta_data ->> 'role' as role, p.id as pid, coalesce(u.banned_until > now(), false) as banned,
         private.account_gate(u.id, u.raw_app_meta_data ->> 'role', u.raw_app_meta_data ->> 'project', null) as state
  from auth.users u left join public.profiles p on p.id = u.id
), dash as (select * from acc where role in ('admin', 'fleet_manager', 'project_supervisor', 'viewer', 'custom')
), f as (
  select p.oid, n.nspname || '.' || p.proname as name, p.prosecdef, p.prosrc, md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) as md5
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
), t(name) as (values ('departments'), ('profiles'), ('access_audit_log'))
select * from (
  select 1 as n, 'every dashboard account is registered' as what, count(*) filter (where pid is null) = 0 as ok, count(*) || ' accounts' as info from dash
  union all select 2, 'access unchanged: accounts that would be refused', count(*) filter (where state <> 'ok' and not banned) = 0, count(*) filter (where state <> 'ok' and not banned) || ' refused' from dash
  union all select 3, 'supervisor portal accounts are not registered', count(*) filter (where pid is not null) = 0, count(*) || ' portal accounts' from acc where role = 'portal_supervisor'
  union all select 4, 'active admins', count(*) >= 1, count(*)::text from public.profiles where role = 'admin' and account_status = 'active'
  union all select 5, 'app_role is the version of 081', count(*) = 1 and bool_and(prosecdef and md5 = 'e073c3fdf7a8f987148e2db7618e51fc'), max(md5) from f where name = 'private.app_role'
  union all select 6, 'nobody reads or writes the tables directly', count(*) = 0, coalesce(string_agg(r || ':' || t.name, ', '), 'closed')
    from t, unnest(array['anon', 'authenticated', 'service_role']) r where has_table_privilege(r, 'public.' || t.name, 'select, insert, update, delete, truncate')
  union all select 7, 'only the right people can call the new functions', count(*) = 0, coalesce(string_agg(name || ':' || r, ', '), 'closed') from f, unnest(array['anon', 'authenticated']) r
    where has_function_privilege(r, oid, 'execute') and case r when 'anon' then name ~ '^(public\.(my_account|user_admin_|user_password_)|private\.(users_|access_|profiles_|account_gate))'
      else name ~ '^(public\.user_password_|private\.(users_|access_|profiles_|account_gate))' end
  union all select 8, 'tables open to every account now refuse closed ones', count(*) = 0, coalesce(string_agg(distinct p.tablename, ', '), 'none left open') from pg_policies p
    where p.schemaname = 'public' and p.permissive = 'PERMISSIVE' and p.roles && array['authenticated', 'public']::name[] and coalesce(p.qual, p.with_check, '') !~ 'private\.'
      and not exists (select 1 from pg_policies q where q.schemaname = 'public' and q.tablename = p.tablename and q.policyname = 'users: closed accounts blocked')
  union all select 9, 'nothing else reads the role from the token', count(*) = 0, coalesce(string_agg(x, ', '), 'none') from (
      select name as x from f where prosrc ~ '(app|user)_metadata' and name not in ('private.app_role', 'private.app_project', 'private.account_open', 'public.my_account')
      union all select tablename || '/' || policyname from pg_policies where coalesce(qual, '') || coalesce(with_check, '') ~ '(app|user)_metadata') z
  union all select 10, 'log: one line per account, append-only', count(*) filter (where action = 'seeded') = (select count(*) from dash) and count(*) = count(*) filter (where action = 'seeded')
      and (select count(*) from pg_trigger where tgrelid = 'public.access_audit_log'::regclass and not tgisinternal and tgenabled = 'O') = 2, count(*) || ' lines' from public.access_audit_log
) v order by n;
