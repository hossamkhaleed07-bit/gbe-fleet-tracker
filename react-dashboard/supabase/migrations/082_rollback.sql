-- =====================================================================
-- 082_rollback.sql   Removes 082.  Paste it all and run it once (no begin/commit: an error
-- anywhere undoes everything).  The four old roles keep the same access.
--
-- It STOPs while an account has "Custom access": switch it on the Users page first, to its old
-- role or to System Administrator.  A stopped account counts too.
-- Lines of the change log that show pages stay in the log.
-- Not for an emergency: that is 082_emergency.sql.
-- =====================================================================
select set_config('users_082.tx', pg_current_xact_id()::text, true), set_config('lock_timeout', '5s', true);

do $$
declare n integer; v text;
begin
  if coalesce(current_setting('users_082.tx', true), '') <> pg_current_xact_id()::text then
    raise exception 'STOP: this file is not running as one transaction. Nothing was changed.'; end if;
  if to_regclass('private.access_082_gates') is null then raise exception 'STOP: 082 is not installed. Nothing was changed.'; end if;
  select count(*) into n from auth.users u left join public.profiles p on p.id = u.id where p.role = 'custom' or u.raw_app_meta_data ->> 'role' = 'custom';
  if n > 0 then raise exception 'STOP: % accounts have custom access. Switch them on the Users page first. Nothing was changed.', n; end if;
  select string_agg(fn, ', ') into v from (
    select g.fn from private.access_082_gates g left join (select n.nspname || '.' || p.proname as name, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')) f on f.name = g.fn
    group by g.fn, g.new_text having count(f.name) <> 1 or max(length(f.prosrc) - length(replace(f.prosrc, g.new_text, ''))) <> length(g.new_text)) x;
  if v is not null then raise exception 'STOP: changed since 082: %. Nothing was changed.', v; end if;
end $$;

do $$
declare r record; d text;
begin
  for r in select * from private.access_082_gates loop
    select pg_get_functiondef(p.oid) into strict d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = r.fn;
    execute replace(d, r.new_text, r.old_text);
  end loop;
  for r in select * from pg_policies where policyname like 'custom: %' loop execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename); end loop;
  for r in select before from private.users_082_saved where before is not null loop execute r.before; end loop;
end $$;
update private.users_081_saved set after = pg_get_functiondef('public.my_account()'::regprocedure) where name = 'public.my_account()';

drop trigger vehicles_custom_guard on public.vehicles;
drop function public.user_access_list(), public.user_access_check_new(text, text, text, jsonb), public.user_access_save(uuid, text, text, text, text, jsonb, jsonb);
drop function private.vehicles_custom_guard(), private.access_log(uuid, public.profiles, jsonb, public.profiles), private.access_check(text, text, jsonb), private.user_pages(uuid),
  private.can_driver(text), private.can(text, text), private.can_any(text[], text), private.my_scope(), private.not_custom();
drop table public.user_permissions, public.modules, private.access_082_gates, private.users_082_saved;
alter table public.profiles drop column project_scope, drop column old_role, drop column old_project;
do $$ begin
  alter table public.access_audit_log drop constraint access_audit_fields;
  alter table public.access_audit_log add constraint access_audit_fields check ((coalesce(old, '{}') || coalesce(new, '{}')) - array['full_name', 'role', 'project', 'department', 'account_status'] = '{}'::jsonb) not valid;
  -- the lines about pages stay, so only new lines are checked when there are some
  if not exists (select 1 from public.access_audit_log where (coalesce(old, '{}') || coalesce(new, '{}')) ?| array['project_scope', 'pages']) then
    alter table public.access_audit_log validate constraint access_audit_fields; end if;
end $$;
notify pgrst, 'reload schema';

select 'nothing of 082 is left' as what, to_regclass('public.modules') is null and to_regclass('public.user_permissions') is null and to_regprocedure('private.can_any(text[],text)') is null
  and not exists (select 1 from pg_policies where policyname like 'custom: %') and not exists (select 1 from pg_proc where prosrc ~ 'private\.(can|can_any|can_driver|my_scope|not_custom)\(') as ok
union all select '081 is as it was', count(*) = 4 from pg_proc p join (values
    ('private.app_role()', 'e073c3fdf7a8f987148e2db7618e51fc'),
    ('private.account_gate(uuid,text,text,text)', '439af6d157a2deaf7bb1ee719ae71d57'),
    ('private.account_open()', '940451500aae60858eea9965ed64c44f'),
    ('private.users_require_admin()', '31c903e80fd605043011c1bf031a5475'),
    ('private.users_target(uuid)', 'eda6570bd0e27f19ccdc3f778373f03f'),
    ('private.users_check_role(text,text,text)', 'cc89a43a76ba5cde540d7142cc71d50d'),
    ('private.users_row(public.profiles)', 'ba2b848b669d7cd8e98723862989a108'),
    ('public.my_account()', 'fd9d87388552a0bf1bcd50d74212bca2'),
    ('public.user_admin_list()', '35836189123430676c059c78146c6fc1'),
    ('public.user_admin_check_new(text,text,text)', 'a161855a19a8bcab434b986dd5de5dfc'),
    ('public.user_admin_save(uuid,text,text,text,text)', '83fa2b47bb0b167f662a900e250db023'),
    ('public.user_admin_set_active(uuid,boolean)', 'e75c4e9abb95acd8f9e8f2d8688573ef')
  ) x (f, md5) on p.oid = to_regprocedure(x.f) and md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) = x.md5 where x.f in ('private.account_open()', 'private.users_row(public.profiles)', 'public.my_account()', 'public.user_admin_save(uuid,text,text,text,text)');
