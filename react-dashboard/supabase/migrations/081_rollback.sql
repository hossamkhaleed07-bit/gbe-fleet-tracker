-- =====================================================================
-- 081_rollback.sql   Removes 081.  Paste it all and run it once (no begin/commit: an error
-- anywhere undoes everything).  Roles, projects and bans stay as they are in Supabase, so
-- everyone keeps the same access.  Not for an emergency: that is 081_emergency.sql.
--
-- Until his token expires (up to 1 hour), somebody stopped or given a new role in the last hour
-- gets the old access back.  If that matters, wait an hour after the last change.
-- =====================================================================
select set_config('users_081.tx', pg_current_xact_id()::text, true), set_config('lock_timeout', '5s', true);

do $$
declare n integer;
begin
  if coalesce(current_setting('users_081.tx', true), '') <> pg_current_xact_id()::text then
    raise exception 'STOP: this file is not running as one transaction. Nothing was changed.'; end if;
  if to_regclass('private.users_081_saved') is null then raise exception 'STOP: 081 is not installed. Nothing was changed.'; end if;
  if to_regclass('public.modules') is not null or to_regclass('public.user_permissions') is not null then
    raise exception 'STOP: 082 is installed. Roll it back first. Nothing was changed.'; end if;

  select count(*) into n from public.profiles where must_change_password and account_status = 'active';
  if n > 0 then raise exception 'STOP: % accounts still have a temporary password and would open without changing it. Nothing was changed.', n; end if;
  select count(*) into n from public.profiles p join auth.users u on u.id = p.id
    where (p.account_status = 'suspended' and coalesce(u.banned_until <= now(), true))
       or (nullif(u.raw_app_meta_data ->> 'role', '') is not null and (u.raw_app_meta_data ->> 'role' <> p.role or nullif(u.raw_app_meta_data ->> 'project', '') is distinct from p.project));
  if n > 0 then raise exception 'STOP: % accounts are "Not finished": what is saved has not reached the sign-in system. Press Finish on the Users page first. Nothing was changed.', n; end if;

  -- The log goes with 081.  Export it first (select * from public.access_audit_log), then put -- before the next line.
  if exists (select 1 from public.access_audit_log where action <> 'seeded') then raise exception 'STOP: the change log has entries. Export it, then see the note in this file. Nothing was changed.'; end if;
end $$;

drop policy "users: closed accounts blocked" on public.stations;
drop policy "users: closed accounts blocked" on public.vehicles;
do $$ begin execute (select before from private.users_081_saved where name = 'private.app_role()'); end $$;
drop function public.my_account(), public.user_admin_list(), public.user_admin_log(integer), public.user_admin_check_new(text, text, text), public.user_admin_save(uuid, text, text, text, text),
  public.user_admin_set_active(uuid, boolean), public.user_admin_mark_reset(uuid, boolean), public.user_admin_read(uuid), public.user_password_begin(uuid), public.user_password_changed(uuid, timestamptz);
drop function private.account_open(), private.account_gate(uuid, text, text, text), private.users_target(uuid), private.users_require_admin(), private.users_check_role(text, text, text), private.users_row(public.profiles);
drop table public.access_audit_log, public.profiles, public.departments;
drop function private.access_append_only(), private.profiles_guard();
drop table private.users_081_saved;
notify pgrst, 'reload schema';

select 'app_role is the old version again' as what, not prosecdef and md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) = 'a689efce2f27228ee83a084e6db46212' as ok
from pg_proc where oid = 'private.app_role()'::regprocedure
union all select 'nothing of 081 is left', to_regclass('public.profiles') is null and to_regprocedure('public.my_account()') is null and not exists (select 1 from pg_policies where policyname like 'users:%');
