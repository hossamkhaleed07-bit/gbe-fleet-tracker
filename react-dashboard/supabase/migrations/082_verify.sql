-- 082_verify.sql   The check at the end of 082, alone: read-only, 10 rows, ok must be true in all.
-- Row 2 is true only until the first account is switched to Custom access.
with f as (
  select n.nspname || '.' || p.proname as name, p.prosrc, p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
), c as (select * from pg_policies where policyname like 'custom: %'
), g as (
  select x.fn, count(f.oid) as found, max((length(f.prosrc) - length(replace(f.prosrc, x.new_text, ''))) / length(x.new_text)) as times
  from private.access_082_gates x left join f on f.name = x.fn group by x.fn
)
select * from (
  select 1 as n, 'pages in the checklist' as what, count(*) = 21 and count(*) filter (where has_edit) = 14 as ok, count(*) || ' pages, ' || count(*) filter (where has_edit) || ' with Edit' as info from public.modules
  union all select 2, 'nobody was switched: checklist accounts and ticks', (select count(*) from public.profiles where role = 'custom') + (select count(*) from public.user_permissions) = 0,
    (select count(*) from public.profiles where role = 'custom') || ' accounts, ' || (select count(*) from public.user_permissions) || ' ticks'
  union all select 3, 'checklist policies on tables', count(*) = 50, count(*) || ' of 50' from c where schemaname = 'public'
  union all select 4, 'checklist policies on files', count(*) = 4, count(*) || ' of 4' from c where schemaname = 'storage'
  union all select 5, 'no checklist policy allows delete', count(*) = 0, count(*)::text from c where cmd in ('DELETE', 'ALL')
  union all select 6, 'functions with the new check', bool_and(found = 1 and times = 1) and count(*) = 46, count(*) filter (where found = 1 and times = 1) || ' of ' || count(*) from g
  union all select 7, 'only stations and vehicles are open to all, and both ask the checklist', count(*) = 0, coalesce(string_agg(distinct p.tablename, ', '), 'none left open') from pg_policies p
    where p.schemaname = 'public' and p.permissive = 'PERMISSIVE' and p.roles && array['authenticated', 'public']::name[] and coalesce(p.qual, p.with_check, '') !~ 'private\.'
      and not exists (select 1 from c where c.tablename = p.tablename and c.policyname = 'custom: ticked pages only')
  union all select 8, 'nobody reads or writes the new tables directly', count(*) = 0, coalesce(string_agg(r || ':' || t, ', '), 'closed')
    from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['public.modules', 'public.user_permissions', 'private.access_082_gates', 'private.users_082_saved']) t
    where has_table_privilege(r, t, 'select, insert, update, delete, truncate')
  union all select 9, 'only the right people can call the new functions', count(*) = 0, coalesce(string_agg(name || ':' || r, ', '), 'closed') from f, unnest(array['anon', 'authenticated']) r
    where has_function_privilege(r, oid, 'execute') and (name in ('private.vehicles_custom_guard', 'private.user_pages', 'private.access_check', 'private.access_log')
      or (r = 'anon' and name in ('public.user_access_list', 'public.user_access_check_new', 'public.user_access_save', 'public.my_account', 'public.user_admin_save', 'private.can_any', 'private.can', 'private.my_scope', 'private.can_driver', 'private.not_custom')))
  union all select 10, '081 still answers for every account, app_role unchanged', count(*) = 1 and bool_and(prosecdef and md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) = 'e073c3fdf7a8f987148e2db7618e51fc'),
    max(md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))) from pg_proc where oid = 'private.app_role()'::regprocedure
) v order by n;
