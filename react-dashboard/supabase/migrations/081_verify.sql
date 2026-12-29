-- 081_verify.sql   ONE query, read-only, the same one 081_users.sql ends with.  Counts only: no names, no emails.
-- Right after 081: 10 rows, ok = true in all.  Later, rows 2 and 10 may be false: a waiting password,
-- a stopped account or a new line in the log is normal then.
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
