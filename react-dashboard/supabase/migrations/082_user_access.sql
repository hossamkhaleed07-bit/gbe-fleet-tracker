-- =====================================================================
-- 082  Access as a checklist per user: "Custom access"  (صلاحيات مخصصة لكل مستخدم)
--
--  Paste this WHOLE file in the Supabase SQL Editor and run it once.  It ends with the check:
--  10 rows, all of them must say ok = true.
--
--  It has no begin/commit: the editor sends the file as one transaction, so an error anywhere
--  undoes everything.  The first step makes sure of that, and STOPs before any change if live
--  is not as expected.
--
--  What it does
--    1  modules (the 21 pages) and user_permissions (page + view/edit per user), both closed
--    2  private.can() / can_any() / my_scope(): they say yes only to an active "custom" account
--       with that tick.  For every other account they say no, so nothing is added for them.
--    3  50 policies on tables and 4 on files, beside the old ones.  None allows delete.
--    4  46 functions that check the role themselves also ask the checklist: one line in each,
--       changed in the text that is on live.  A line that is not there exactly once = STOP.
--    5  the functions of the Users page for saving a checklist, with the log
--
--  Nobody's access changes: the four old roles keep their own rules, word for word, until you
--  switch an account on the Users page.  Anything that is not in the map is refused.
--  In an emergency: 082_emergency.sql.   To remove it: 082_rollback.sql.
-- =====================================================================

select set_config('users_082.tx', pg_current_xact_id()::text, true), set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------
-- 0. STOP, and change nothing, if the database is not what 082 was built for.
-- ---------------------------------------------------------------------
do $$
declare v text;
begin
  if coalesce(current_setting('users_082.tx', true), '') <> pg_current_xact_id()::text then
    raise exception 'STOP: this file is not running as one transaction. Nothing was changed.'; end if;
  if to_regclass('public.profiles') is null or to_regclass('private.users_081_saved') is null then raise exception 'STOP: 081 is not installed. Nothing was changed.'; end if;
  select string_agg(t, ', ') into v from unnest(array['public.modules', 'public.user_permissions', 'private.users_082_saved', 'private.access_082_gates']) t where to_regclass(t) is not null;
  if v is not null then raise exception 'STOP: 082 is already installed, or its tables exist (%). Nothing was changed.', v; end if;

  -- the functions of 081, exactly as 081 made them (this also stops while the emergency block of 081 is on)
  select string_agg(x.f, ', ') into v from (values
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
    ) x (f, md5) left join pg_proc p on p.oid = to_regprocedure(x.f)
    where p.oid is null or md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) <> x.md5;
  if v is not null then raise exception 'STOP: not the version of 081: %. Nothing was changed.', v; end if;
  if exists (select 1 from public.profiles where role = 'custom') then raise exception 'STOP: an account already has custom access. Nothing was changed.'; end if;

  -- a table or a policy the map does not know
  select string_agg(tablename, ', ') into v from pg_tables where schemaname = 'public' and tablename <> all (array[
      'drivers', 'shift_entries', 'reinforcement_requests', 'driver_attendance', 'submission_reasons', 'automatic_fuel_allocations', 'stations',
      'vehicles', 'automatic_fuel_settings', 'automatic_fuel_driver_amounts', 'automatic_fuel_amount_changes', 'oil_changes', 'oil_model_defaults',
      'oil_settings', 'oil_driver_notices', 'oil_notifications', 'fuel_invoice_records', 'fuel_invoice_da_directory', 'fuel_invoice_da_directory_history',
      'fuel_invoice_status_history', 'petroapp_branch_projects', 'petroapp_service_invoices', 'petroapp_service_invoice_lines',
      'petroapp_service_invoice_voids', 'petroapp_settlement_dates', 'petroapp_wallet_checks', 'petroapp_wallet_entries', 'petroapp_wallet_entry_history',
      'supervisor_settlements', 'supervisor_settlement_history', 'supervisor_cards', 'supervisor_portal_settings', 'admin_notifications',
      'automatic_fuel_forgot_form', 'automatic_fuel_unentitled', 'driver_status_history', 'petroapp_branch_project_log', 'petroapp_settlement_batches',
      'petroapp_settlement_batch_invoices', 'petroapp_wallet_settings', 'supervisors', 'supervisor_account_log', 'supervisor_login_attempts',
      'supervisor_name_lookups', 'vendors', 'fuel_invoice_records_backup_empty_rows', 'form_submissions', 'shifts', 'media_audits', 'trip_kpis',
      'wallet_account_allocations', 'wallet_accounts', 'wallet_categories', 'wallet_invoice_rules', 'wallet_periods', 'wallet_postings', 'wallet_settings',
      'wallet_transactions', 'departments', 'profiles', 'access_audit_log'
    ]);
  if v is not null then raise exception 'STOP: tables that are not in the map: %. Nothing was changed.', v; end if;
  select string_agg(tablename, ', ') into v from pg_tables where schemaname = 'public' and not rowsecurity;
  if v is not null then raise exception 'STOP: tables without row level security: %. Nothing was changed.', v; end if;
  select string_agg(tablename || '/' || policyname, ', ') into v from pg_policies
    where schemaname = 'public' and permissive = 'PERMISSIVE' and roles && array['authenticated', 'public']::name[] and coalesce(qual, with_check, '') !~ 'private\.' and tablename not in ('stations', 'vehicles');
  if v is not null then raise exception 'STOP: policies open to every account: %. Nothing was changed.', v; end if;
  -- a function every signed-in account may call and that asks no role: only the ones seen on 29 Dec
  select string_agg(p.proname, ', ') into v from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute')
    and p.prosrc !~ 'private\.(is_admin|is_fleet_manager|petroapp_wallet_require|auto_fuel_require_admin|wallet_require|portal_|users_)'
    and p.proname not in ('get_driver_name', 'get_reinforcement_cooldown', 'rls_auto_enable', 'submit_reinforcement_request', 'submit_shift_entry', 'my_account');
  if v is not null then raise exception 'STOP: functions that ask no role and are not in the map: %. Nothing was changed.', v; end if;
end $$;

-- The 46 functions and the one line that changes in each.
create table private.access_082_gates (fn text primary key, old_text text not null, new_text text not null);
insert into private.access_082_gates values
  ('public.petroapp_branch_mapping', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_cost_split', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_outstanding_invoices', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_service_oil_matches', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_wallet_day_invoices', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_wallet_statement', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_wallet_summary', 'perform private.petroapp_wallet_require_reader();', 'if not private.can(''petroapp_wallet'', ''view'') then perform private.petroapp_wallet_require_reader(); end if;'),
  ('public.petroapp_service_invoice_add', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_service_invoice_attach_pdf', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_set_branch_project', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_add_entry', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_add_opening_correction', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_edit_recharge', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_import_recharges', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_import_settlement', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_save_check', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_set_settlement_date', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.petroapp_wallet_set_threshold', 'perform private.petroapp_wallet_require_admin();', 'if not private.can(''petroapp_wallet'', ''edit'') then perform private.petroapp_wallet_require_admin(); end if;'),
  ('public.auto_fuel_adjust_allocation', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_clear_unentitled', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_invoice_review', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_mark_unentitled', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_mark_worked', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_reconciliation', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_restore_allocation', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_set_default', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_set_driver_amount', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_undo_worked', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_unexplained_fills', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.auto_fuel_void_allocations', 'perform private.auto_fuel_require_admin();', 'if not private.can(''automatic_fuel'', ''edit'') then perform private.auto_fuel_require_admin(); end if;'),
  ('public.da_directory_rules', 'if not ((private.is_admin()', 'if not private.can(''da_directory'', ''view'') and not ((private.is_admin()'),
  ('public.da_directory_import', 'if not private.is_admin() then', 'if not (private.is_admin() or private.can(''da_directory'', ''edit'')) then'),
  ('public.da_directory_save', 'if not private.is_admin() then', 'if not (private.is_admin() or private.can(''da_directory'', ''edit'')) then'),
  ('public.oil_fleet_status', 'not (private.is_admin() or private.is_fleet_manager())', 'not (private.is_admin() or private.is_fleet_manager() or private.can(''oil_changes'', ''view''))'),
  ('public.oil_valid_readings', 'not (private.is_admin() or private.is_fleet_manager())', 'not (private.is_admin() or private.is_fleet_manager() or private.can(''oil_changes'', ''view''))'),
  ('public.mark_oil_notifications_read', 'if not (private.is_admin() or private.is_fleet_manager()) then', 'if not (private.is_admin() or private.is_fleet_manager() or private.can(''oil_changes'', ''edit'')) then'),
  ('public.reserve_invoice_sort_orders', 'if not private.is_admin() then', 'if not (private.is_admin() or private.can(''fuel_invoices'', ''edit'')) then'),
  ('public.driver_activity_after', 'if not (private.is_admin() or private.is_fleet_manager()) then', 'if not (private.is_admin() or private.is_fleet_manager() or private.can_driver(p_identity_number)) then'),
  ('public.set_driver_leaving_details', 'if not private.is_admin() then', 'if not (private.is_admin() or private.can_driver(p_identity_number)) then'),
  ('public.set_active_status', 'if not (v_is_admin or private.is_fleet_manager()) then', 'if not (v_is_admin or private.is_fleet_manager() or (p_target_type = ''vehicle'' and private.can(''fleet'', ''edit'')) or (p_target_type = ''driver'' and private.can_driver(p_target_key))) then'),
  ('public.supervisor_admin_changed', 'perform private.portal_require_admin();', 'if not private.can(''supervisor_settlements'', ''view'') then perform private.portal_require_admin(); end if;'),
  ('public.supervisor_admin_month', 'perform private.portal_require_admin();', 'if not private.can(''supervisor_settlements'', ''view'') then perform private.portal_require_admin(); end if;'),
  ('public.supervisor_admin_review', 'perform private.portal_require_admin();', 'if not private.can(''supervisor_settlements'', ''view'') then perform private.portal_require_admin(); end if;'),
  ('public.supervisor_admin_unsent', 'perform private.portal_require_admin();', 'if not private.can(''supervisor_settlements'', ''view'') then perform private.portal_require_admin(); end if;'),
  ('private.portal_lock_settlement', 'perform private.portal_require_admin();', 'if not private.can(''supervisor_settlements'', ''edit'') then perform private.portal_require_admin(); end if;'),
  ('private.petroapp_wallet_entry_guard', 'not coalesce(private.is_admin(), false)', 'not coalesce(private.is_admin(), false) and not private.can(''petroapp_wallet'', ''edit'')');
do $$
declare v text;
begin
  select string_agg(fn, ', ') into v from (
    select g.fn from private.access_082_gates g left join (select n.nspname || '.' || p.proname as name, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')) f on f.name = g.fn
    group by g.fn, g.old_text having count(f.name) <> 1 or max(length(f.prosrc) - length(replace(f.prosrc, g.old_text, ''))) <> length(g.old_text)) x;
  if v is not null then raise exception 'STOP: not the expected text in: %. Nothing was changed.', v; end if;
end $$;

-- What 082 replaces, word for word: the rollback puts "before" back.
create table private.users_082_saved (name text primary key, before text, after text);
insert into private.users_082_saved (name, before)
select f, pg_get_functiondef(to_regprocedure(f)) from unnest(array['private.account_open()', 'private.users_row(public.profiles)', 'public.my_account()', 'public.user_admin_save(uuid,text,text,text,text)']) f;

-- ---------------------------------------------------------------------
-- 1. Tables.  Closed to everyone, like those of 081.
-- ---------------------------------------------------------------------
-- one_project: what a one-project account gets on this page
--   limited = its own project only,  company = the page shows all projects,  refused = not available,
--   a project's name = available to that project only
create table public.modules (
  key text primary key,
  menu_group text not null,
  sort integer not null,
  has_edit boolean not null,
  one_project text not null constraint modules_one_project check (one_project in ('limited', 'company', 'refused', 'FDP', 'ADM', 'LMS', 'JDL', 'MGF'))
);
insert into public.modules values
  ('overview', 'reports', 1, false, 'limited'),
  ('form_response', 'reports', 2, true, 'limited'),
  ('records', 'reports', 3, true, 'limited'),
  ('attendance', 'reports', 4, true, 'limited'),
  ('driver_compare', 'reports', 5, false, 'limited'),
  ('driver_performance', 'reports', 6, false, 'limited'),
  ('stations', 'reports', 7, false, 'limited'),
  ('fleet', 'management', 8, true, 'company'),
  ('drivers', 'management', 9, true, 'limited'),
  ('oil_changes', 'management', 10, true, 'refused'),
  ('project_performance', 'project', 11, false, 'limited'),
  ('project_rca', 'project', 12, true, 'limited'),
  ('fuel_invoices', 'invoices', 13, true, 'company'),
  ('usage_report', 'invoices', 14, false, 'company'),
  ('petroapp_wallet', 'invoices', 15, true, 'company'),
  ('da_directory', 'invoices', 16, true, 'company'),
  ('supervisor_settlements', 'invoices', 17, true, 'company'),
  ('fuel_approver', 'fuel', 18, true, 'limited'),
  ('fuel_requests', 'fuel', 19, true, 'limited'),
  ('fuel_missing_form', 'fuel', 20, false, 'limited'),
  ('automatic_fuel', 'fuel', 21, true, 'FDP');

create table public.user_permissions (
  user_id uuid not null references public.profiles (id),
  module_key text not null references public.modules (key),
  level text not null constraint user_permissions_level check (level in ('view', 'edit')),
  primary key (user_id, module_key)
);
alter table public.modules enable row level security;
alter table public.user_permissions enable row level security;
revoke all on public.modules, public.user_permissions, private.access_082_gates, private.users_082_saved from public, anon, authenticated, service_role;

-- project_scope: "all" or "assigned", only for custom, so an empty project never means "all" by accident.
-- old_role / old_project: where a switched account can go back to (decision 9).
alter table public.profiles
  add column project_scope text constraint profiles_scope check (project_scope in ('all', 'assigned')),
  add column old_role text constraint profiles_old_role check (old_role in ('fleet_manager', 'project_supervisor', 'viewer')),
  add column old_project text,
  add constraint profiles_scope_custom check ((role = 'custom') = (project_scope is not null)),
  add constraint profiles_scope_project check (project_scope is null or (project_scope = 'assigned') = (project is not null)),
  add constraint profiles_old_role_custom check (old_role is null or role = 'custom');

alter table public.access_audit_log drop constraint access_audit_fields,
  add constraint access_audit_fields check ((coalesce(old, '{}') || coalesce(new, '{}')) - array['full_name', 'role', 'project', 'department', 'account_status', 'project_scope', 'pages'] = '{}'::jsonb);

-- ---------------------------------------------------------------------
-- 2. The question every rule below asks.
-- ---------------------------------------------------------------------
create function private.can_any(p_modules text[], p_level text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.app_role() <> 'custom' then return false; end if;
  return exists (
    select 1 from public.user_permissions u join public.modules m on m.key = u.module_key join public.profiles p on p.id = u.user_id
    where u.user_id = auth.uid() and u.module_key = any (p_modules) and (u.level = 'edit' or p_level = 'view')
      and p.role = 'custom' and p.account_status = 'active' and not p.must_change_password
      and (p.project_scope = 'all' or m.one_project in ('limited', 'company') or m.one_project = p.project));
end $$;
create function private.can(p_module text, p_level text) returns boolean language sql stable set search_path = '' as $$
  select private.can_any(array[p_module], p_level)
$$;
-- '*' = all projects, a project's name, or '' for every account that is not custom
create function private.my_scope() returns text language plpgsql stable security definer set search_path = '' as $$
begin
  if private.app_role() <> 'custom' then return ''; end if;
  return coalesce((select case p.project_scope when 'all' then '*' else p.project end from public.profiles p where p.id = auth.uid()), '');
end $$;
create function private.can_driver(p_identity text) returns boolean language sql stable security definer set search_path = '' as $$
  select private.can('drivers', 'edit') and (private.my_scope() = '*' or exists (select 1 from public.drivers d where d.identity_number = p_identity and d.project = private.my_scope()))
$$;
create function private.not_custom() returns boolean language sql stable set search_path = '' as $$ select private.app_role() <> 'custom' $$;

-- Oil Changes Edit may change the two oil intervals of a vehicle, and nothing else on it.
create function private.vehicles_custom_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and not private.not_custom() and not private.can('fleet', 'edit')
     and (to_jsonb(new) - 'oil_interval_km' - 'oil_time_limit_months') is distinct from (to_jsonb(old) - 'oil_interval_km' - 'oil_time_limit_months') then
    raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  return new;
end $$;
create trigger vehicles_custom_guard before update on public.vehicles for each row execute function private.vehicles_custom_guard();

-- A closed account is still refused on stations and vehicles; an open custom account now goes on to the checklist.
create or replace function private.account_open() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('', 'portal_supervisor') or private.app_role() <> ''
$$;

-- ---------------------------------------------------------------------
-- 3. Policies, one line per table and action.  They only add rows for custom accounts; the two
--    "ticked pages only" ones restrict custom accounts on the tables that are open to all.
-- ---------------------------------------------------------------------
create policy "custom: read" on public.drivers for select to authenticated using ((select private.can_any('{overview,form_response,records,driver_compare,driver_performance,attendance,stations,fleet,drivers,oil_changes,project_performance,project_rca,fuel_approver,fuel_requests,fuel_missing_form,automatic_fuel}', 'view')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())));
create policy "custom: add" on public.drivers for insert to authenticated with check ((select private.can_any('{drivers}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())));
create policy "custom: change" on public.drivers for update to authenticated using ((select private.can_any('{drivers}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())))
  with check ((select private.can_any('{drivers}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())));
create policy "custom: read" on public.shift_entries for select to authenticated using ((select private.can_any('{overview,form_response,records,driver_compare,driver_performance,attendance,stations,drivers,oil_changes,project_performance,project_rca,fuel_approver,fuel_requests,fuel_missing_form}', 'view')) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: change" on public.shift_entries for update to authenticated using ((select private.can_any('{form_response,records}', 'edit')) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))))
  with check ((select private.can_any('{form_response,records}', 'edit')) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: read" on public.reinforcement_requests for select to authenticated using ((select private.can_any('{overview,form_response,records,driver_compare,driver_performance,oil_changes,fuel_approver,fuel_requests,fuel_missing_form}', 'view')) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
-- a request that is already decided is for administrators only: decision 3
create policy "custom: change" on public.reinforcement_requests for update to authenticated using ((select private.can_any('{fuel_approver,fuel_requests}', 'edit')) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))) and status = 'pending')
  with check ((select private.can_any('{fuel_approver,fuel_requests}', 'edit')) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: read" on public.driver_attendance for select to authenticated using ((select private.can_any('{overview,attendance,driver_performance,fuel_approver,fuel_requests}', 'view')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())));
create policy "custom: add" on public.driver_attendance for insert to authenticated with check ((select private.can_any('{attendance}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: change" on public.driver_attendance for update to authenticated using ((select private.can_any('{attendance}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))))
  with check ((select private.can_any('{attendance}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: read" on public.submission_reasons for select to authenticated using ((select private.can_any('{project_rca}', 'view')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())));
create policy "custom: add" on public.submission_reasons for insert to authenticated with check ((select private.can_any('{project_rca}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: change" on public.submission_reasons for update to authenticated using ((select private.can_any('{project_rca}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))))
  with check ((select private.can_any('{project_rca}', 'edit')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())) and ((select private.my_scope()) = '*' or identity_number in (select d.identity_number from public.drivers d where d.project = (select private.my_scope()))));
create policy "custom: read" on public.automatic_fuel_allocations for select to authenticated using ((select private.can_any('{overview,form_response,records,driver_compare,driver_performance,fuel_approver,fuel_requests,automatic_fuel}', 'view')) and ((select private.my_scope()) = '*' or project = (select private.my_scope())));
create policy "custom: ticked pages only" on public.stations as restrictive for select to authenticated using ((select private.not_custom()) or (select private.can_any('{overview,form_response,records,driver_compare,fuel_approver,fuel_requests}', 'view')));
create policy "custom: ticked pages only" on public.vehicles as restrictive for select to authenticated using ((select private.not_custom()) or (select private.can_any('{overview,form_response,records,driver_compare,fuel_approver,fuel_requests,fleet,drivers,oil_changes,petroapp_wallet}', 'view')));
create policy "custom: add" on public.vehicles for insert to authenticated with check ((select private.can_any('{fleet}', 'edit')));
create policy "custom: change" on public.vehicles for update to authenticated using ((select private.can_any('{fleet,oil_changes}', 'edit')))
  with check ((select private.can_any('{fleet,oil_changes}', 'edit')));
create policy "custom: read" on public.automatic_fuel_settings for select to authenticated using ((select private.can_any('{automatic_fuel}', 'view')));
create policy "custom: read" on public.automatic_fuel_driver_amounts for select to authenticated using ((select private.can_any('{automatic_fuel}', 'view')));
create policy "custom: read" on public.automatic_fuel_amount_changes for select to authenticated using ((select private.can_any('{automatic_fuel}', 'view')));
create policy "custom: read" on public.oil_changes for select to authenticated using ((select private.can_any('{oil_changes,petroapp_wallet}', 'view')));
create policy "custom: add" on public.oil_changes for insert to authenticated with check ((select private.can_any('{oil_changes}', 'edit')));
create policy "custom: change" on public.oil_changes for update to authenticated using ((select private.can_any('{oil_changes}', 'edit')))
  with check ((select private.can_any('{oil_changes}', 'edit')));
create policy "custom: read" on public.oil_model_defaults for select to authenticated using ((select private.can_any('{oil_changes,petroapp_wallet}', 'view')));
create policy "custom: add" on public.oil_model_defaults for insert to authenticated with check ((select private.can_any('{oil_changes}', 'edit')));
create policy "custom: change" on public.oil_model_defaults for update to authenticated using ((select private.can_any('{oil_changes}', 'edit')))
  with check ((select private.can_any('{oil_changes}', 'edit')));
create policy "custom: read" on public.oil_settings for select to authenticated using ((select private.can_any('{oil_changes}', 'view')));
create policy "custom: change" on public.oil_settings for update to authenticated using ((select private.can_any('{oil_changes}', 'edit')))
  with check ((select private.can_any('{oil_changes}', 'edit')));
create policy "custom: read" on public.oil_driver_notices for select to authenticated using ((select private.can_any('{oil_changes}', 'view')));
create policy "custom: add" on public.oil_driver_notices for insert to authenticated with check ((select private.can_any('{oil_changes}', 'edit')));
create policy "custom: read" on public.oil_notifications for select to authenticated using ((select private.can_any('{oil_changes}', 'view')));
create policy "custom: read" on public.fuel_invoice_records for select to authenticated using ((select private.can_any('{fuel_invoices,usage_report,petroapp_wallet,da_directory,supervisor_settlements}', 'view')));
create policy "custom: add" on public.fuel_invoice_records for insert to authenticated with check ((select private.can_any('{fuel_invoices}', 'edit')));
-- an invoice that is already settled (Added, or with a deduction code) is for administrators only: decision 1
create policy "custom: change" on public.fuel_invoice_records for update to authenticated using ((select private.can_any('{fuel_invoices}', 'edit')) and status is distinct from 'Added' and nullif(btrim(deduction_code), '') is null)
  with check ((select private.can_any('{fuel_invoices}', 'edit')));
create policy "custom: read" on public.fuel_invoice_da_directory for select to authenticated using ((select private.can_any('{fuel_invoices,da_directory}', 'view')));
create policy "custom: read" on public.fuel_invoice_da_directory_history for select to authenticated using ((select private.can_any('{da_directory}', 'view')));
create policy "custom: read" on public.fuel_invoice_status_history for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.petroapp_branch_projects for select to authenticated using ((select private.can_any('{petroapp_wallet,usage_report}', 'view')));
create policy "custom: read" on public.petroapp_service_invoices for select to authenticated using ((select private.can_any('{petroapp_wallet,oil_changes}', 'view')));
create policy "custom: read" on public.petroapp_service_invoice_lines for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.petroapp_service_invoice_voids for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.petroapp_settlement_dates for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.petroapp_wallet_checks for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.petroapp_wallet_entries for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.petroapp_wallet_entry_history for select to authenticated using ((select private.can_any('{petroapp_wallet}', 'view')));
create policy "custom: read" on public.supervisor_settlements for select to authenticated using ((select private.can_any('{supervisor_settlements}', 'view')));
create policy "custom: read" on public.supervisor_settlement_history for select to authenticated using ((select private.can_any('{supervisor_settlements}', 'view')));
create policy "custom: read" on public.supervisor_cards for select to authenticated using ((select private.can_any('{supervisor_settlements}', 'view')));
create policy "custom: read" on public.supervisor_portal_settings for select to authenticated using ((select private.can_any('{supervisor_settlements}', 'view')));
create policy "custom: read oil-invoices" on storage.objects for select to authenticated using (bucket_id = 'oil-invoices' and (select private.can_any('{oil_changes}', 'view')));
create policy "custom: upload oil-invoices" on storage.objects for insert to authenticated with check (bucket_id = 'oil-invoices' and (select private.can_any('{oil_changes}', 'edit')));
create policy "custom: read petroapp-service-invoices" on storage.objects for select to authenticated using (bucket_id = 'petroapp-service-invoices' and (select private.can_any('{petroapp_wallet,oil_changes}', 'view')));
create policy "custom: upload petroapp-service-invoices" on storage.objects for insert to authenticated with check (bucket_id = 'petroapp-service-invoices' and (select private.can_any('{petroapp_wallet}', 'edit')));

-- ---------------------------------------------------------------------
-- 4. The one line in each of the 46 functions, in the text that is on live now.
-- ---------------------------------------------------------------------
do $$
declare g record; d text;
begin
  for g in select * from private.access_082_gates loop
    select pg_get_functiondef(p.oid) into strict d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = g.fn;
    if length(d) - length(replace(d, g.old_text, '')) <> length(g.old_text) then raise exception 'STOP: not the expected text in %. Nothing was changed.', g.fn; end if;
    execute replace(d, g.old_text, g.new_text);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. The Users page.
-- ---------------------------------------------------------------------
create function private.user_pages(p_user uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(module_key, level), '{}') from public.user_permissions where user_id = p_user
$$;

-- The dashboard asks this every minute: for a custom account the answer also has its pages.
create or replace function public.my_account() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s text := private.account_gate(auth.uid(), auth.jwt() -> 'app_metadata' ->> 'role', auth.jwt() -> 'app_metadata' ->> 'project', auth.jwt() ->> 'session_id'); a jsonb;
begin
  if s = 'ok' and auth.jwt() -> 'app_metadata' ->> 'role' = 'custom' then
    select jsonb_build_object('scope', p.project_scope, 'project', p.project, 'pages', private.user_pages(p.id)) into a from public.profiles p where p.id = auth.uid() and p.role = 'custom';
  end if;
  return jsonb_strip_nulls(jsonb_build_object('state', s, 'access', a));
end $$;

-- What goes to the sign-in system.  A custom account's project stays here: it is never in the token.
create or replace function private.users_row(v public.profiles) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('role', v.role, 'project', case when v.role <> 'custom' then v.project end, 'account_status', v.account_status, 'must_change_password', v.must_change_password)
$$;

create function private.access_check(p_scope text, p_project text, p_pages jsonb) returns void language plpgsql stable set search_path = '' as $$
declare m record;
begin
  if p_scope is null or p_scope not in ('all', 'assigned') or (p_scope = 'assigned' and nullif(p_project, '') is null) then raise exception 'USERS_PROJECT_REQUIRED'; end if;
  if p_scope = 'assigned' and p_project not in ('FDP', 'ADM', 'LMS', 'JDL', 'MGF') then raise exception 'USERS_PROJECT_INVALID'; end if;
  if p_pages is null or jsonb_typeof(p_pages) <> 'object' then raise exception 'USERS_PAGE_INVALID'; end if;
  for m in select e.key as page, e.value as level, x.has_edit, x.one_project from jsonb_each_text(p_pages) e left join public.modules x on x.key = e.key loop
    if m.has_edit is null or m.level is null or m.level not in ('view', 'edit') or (m.level = 'edit' and not m.has_edit) then raise exception 'USERS_PAGE_INVALID' using hint = m.page; end if;
    if p_scope = 'assigned' and m.one_project not in ('limited', 'company', p_project) then raise exception 'USERS_PAGE_NEEDS_ALL_PROJECTS' using hint = m.page; end if;
  end loop;
end $$;

-- Every checklist, for the Users page: { user id: { scope, project, pages, old_role, old_project } }
create function public.user_access_list() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.users_require_admin();
  return (select coalesce(jsonb_object_agg(p.id, jsonb_build_object('scope', p.project_scope, 'project', p.project, 'pages', private.user_pages(p.id), 'old_role', p.old_role, 'old_project', p.old_project)), '{}')
          from public.profiles p where p.role = 'custom');
end $$;

-- Before a custom account is made
create function public.user_access_check_new(p_email text, p_scope text, p_project text, p_pages jsonb) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.user_admin_check_new(p_email, 'admin', null);      -- the caller and the email
  perform private.access_check(p_scope, p_project, p_pages);
end $$;

-- One line in the log for a save: only what changed.  p_old null = a new account.
create function private.access_log(p_user uuid, o public.profiles, p_old_pages jsonb, n public.profiles) returns void language plpgsql security definer set search_path = '' as $$
declare a jsonb; b jsonb; pa jsonb; pb jsonb; v_pages jsonb := private.user_pages(p_user);
begin
  select jsonb_object_agg(k, x.v), jsonb_object_agg(k, y.v) into a, b from unnest(array['full_name', 'role', 'project_scope', 'project', 'department']) k,
    lateral (select to_jsonb(o) ->> k as v) x, lateral (select to_jsonb(n) ->> k as v) y where x.v is distinct from y.v;
  select jsonb_object_agg(k, coalesce(p_old_pages ->> k, 'none')), jsonb_object_agg(k, coalesce(v_pages ->> k, 'none')) into pa, pb
    from (select jsonb_object_keys(p_old_pages || v_pages) as k) z where p_old_pages ->> k is distinct from v_pages ->> k;
  if pb is not null then a := coalesce(a, '{}') || jsonb_build_object('pages', pa); b := coalesce(b, '{}') || jsonb_build_object('pages', pb); end if;
  if b is null and o.id is not null then return; end if;
  insert into public.access_audit_log (target_id, target_email, action, old, new)
  select p_user, u.email, case when o.id is null then 'created' else 'edited' end, case when o.id is not null then a end, b from auth.users u where u.id = p_user;
end $$;

-- Saves name, department, project and the whole checklist in one step; switches the account to
-- custom if it is not.  p_seen: the access the admin was looking at, { scope, project, pages },
-- or null for an account that was not custom.  If it changed since, nothing is saved.
create function public.user_access_save(p_user uuid, p_full_name text, p_department text, p_scope text, p_project text, p_pages jsonb, p_seen jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.profiles := private.users_target(p_user); n public.profiles; v_token jsonb; v_old jsonb := private.user_pages(p_user);
begin
  select coalesce(raw_app_meta_data, '{}') into v_token from auth.users where id = p_user;
  if nullif(btrim(p_full_name), '') is null then raise exception 'USERS_NAME_REQUIRED'; end if;
  if length(btrim(p_full_name)) > 120 then raise exception 'USERS_NAME_INVALID'; end if;
  if nullif(p_department, '') is not null and not exists (select 1 from public.departments where key = p_department) then raise exception 'USERS_DEPARTMENT_INVALID'; end if;
  perform private.access_check(p_scope, p_project, p_pages);
  if (case when o.role = 'custom' then jsonb_build_object('scope', o.project_scope, 'project', o.project, 'pages', v_old) end)
     is distinct from (case when jsonb_typeof(p_seen) = 'object' then jsonb_build_object('scope', p_seen ->> 'scope', 'project', nullif(p_seen ->> 'project', ''), 'pages', coalesce(p_seen -> 'pages', '{}')) end) then
    raise exception 'USERS_CHANGED_RELOAD'; end if;
  insert into public.profiles as p (id, full_name, role, project_scope, project, department, must_change_password)
  values (p_user, btrim(p_full_name), 'custom', p_scope, case when p_scope = 'assigned' then p_project end, nullif(p_department, ''), nullif(v_token ->> 'role', '') is null)
  on conflict (id) do update set full_name = excluded.full_name, role = 'custom', project_scope = excluded.project_scope, project = excluded.project, department = excluded.department,
    old_role = case when p.role = 'custom' then p.old_role when p.role <> 'admin' then p.role end, old_project = case when p.role = 'custom' then p.old_project when p.role <> 'admin' then p.project end
  returning * into n;
  delete from public.user_permissions where user_id = p_user;
  insert into public.user_permissions select p_user, e.key, e.value from jsonb_each_text(p_pages) e;
  perform private.access_log(p_user, o, v_old, n);
  return private.users_row(n);
end $$;

-- As in 081, and for a custom account: back to its old role, or to admin.  Its ticks go, and the
-- log keeps them.  "custom" here (a page opened before 082) changes the name and department only.
create or replace function public.user_admin_save(p_user uuid, p_full_name text, p_role text, p_project text, p_department text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.profiles := private.users_target(p_user); n public.profiles; v_token jsonb; v_old jsonb := private.user_pages(p_user);
begin
  select coalesce(raw_app_meta_data, '{}') into v_token from auth.users where id = p_user;
  if o.role is distinct from 'custom' or p_role is distinct from 'custom' then
    perform private.users_check_role(p_role, p_project, case when o.role = 'custom' then o.old_role else coalesce(o.role, v_token ->> 'role') end); end if;
  if nullif(btrim(p_full_name), '') is null then raise exception 'USERS_NAME_REQUIRED'; end if;
  if length(btrim(p_full_name)) > 120 then raise exception 'USERS_NAME_INVALID'; end if;
  if nullif(p_department, '') is not null and not exists (select 1 from public.departments where key = p_department) then raise exception 'USERS_DEPARTMENT_INVALID'; end if;
  insert into public.profiles as p (id, full_name, role, project, department, must_change_password)
  values (p_user, btrim(p_full_name), case when p_role = 'custom' then 'admin' else p_role end,
          case when p_role = 'project_supervisor' then p_project when p_role = o.role then o.project when o.role = 'custom' and p_role = o.old_role then o.old_project
               when o.id is null and p_role = v_token ->> 'role' then nullif(v_token ->> 'project', '') end,
          nullif(p_department, ''), nullif(v_token ->> 'role', '') is null)
  on conflict (id) do update set full_name = excluded.full_name, role = p_role, project = excluded.project, department = excluded.department,
    project_scope = case when p_role = 'custom' then p.project_scope end, old_role = case when p_role = 'custom' then p.old_role end, old_project = case when p_role = 'custom' then p.old_project end
  returning * into n;
  if p_role <> 'custom' then delete from public.user_permissions where user_id = p_user; end if;
  perform private.access_log(p_user, o, v_old, n);
  return private.users_row(n);
end $$;

-- ---------------------------------------------------------------------
-- 6. Who may call what.
-- ---------------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, n.nspname, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where (n.nspname = 'private' and p.proname in ('can_any', 'can', 'my_scope', 'can_driver', 'not_custom', 'vehicles_custom_guard', 'user_pages', 'access_check', 'access_log'))
              or (n.nspname = 'public' and p.proname in ('user_access_list', 'user_access_check_new', 'user_access_save')) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
    if f.proname not in ('vehicles_custom_guard', 'user_pages', 'access_check', 'access_log') then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;
insert into private.users_082_saved (name) values ('private.can_any(text[],text)'), ('private.can(text,text)'), ('private.my_scope()'), ('private.can_driver(text)'), ('private.not_custom()');
update private.users_082_saved set after = pg_get_functiondef(to_regprocedure(name));
-- so that the emergency block of 081 can be undone with 082 installed
update private.users_081_saved set after = pg_get_functiondef('public.my_account()'::regprocedure) where name = 'public.my_account()';

-- ---------------------------------------------------------------------
-- 7. The last guard: nobody was switched, and the real check on every account.
-- ---------------------------------------------------------------------
do $$
declare n integer;
begin
  select count(*) into n from public.profiles p join auth.users u on u.id = p.id
    where p.role = 'custom' or (p.account_status = 'active' and not p.must_change_password and p.sessions_valid_from is null
      and p.role = u.raw_app_meta_data ->> 'role' and coalesce(p.project, '') = coalesce(u.raw_app_meta_data ->> 'project', '')
      and private.account_gate(u.id, u.raw_app_meta_data ->> 'role', u.raw_app_meta_data ->> 'project', null) <> 'ok');
  if n > 0 then raise exception 'STOP: % accounts would change. Nothing was changed.', n; end if;
end $$;
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 8. The check (the same as 082_verify.sql).  Paste the 10 rows; ok must be true in all of them.
-- ---------------------------------------------------------------------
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
