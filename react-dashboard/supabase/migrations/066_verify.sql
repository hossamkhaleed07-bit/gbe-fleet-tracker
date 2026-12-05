-- =====================================================================
-- 066_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- Totals only (no names or IDs).
-- =====================================================================

-- 0) BEFORE running 066: expect false, true, then the PetroApp invoice totals.
--    Save the totals; query 4 after the migration must show the same.
select to_regclass('public.petroapp_wallet_entries') is not null as already_installed,
       to_regclass('public.fuel_invoice_records') is not null    as has_invoices;
select count(*) as petroapp_invoices, coalesce(sum(cost), 0) as petroapp_cost,
       min(entry_date) as first_day, max(entry_date) as last_day,
       count(*) filter (where cost is null) as without_cost
from public.fuel_invoice_records where data_source = 'PetroApp';

-- 1) Installed: expect eleven true
select
  to_regclass('public.petroapp_wallet_entries') is not null                                         as has_entries,
  to_regclass('public.petroapp_wallet_checks') is not null                                          as has_checks,
  to_regclass('public.petroapp_wallet_settings') is not null                                        as has_settings,
  to_regprocedure('public.petroapp_wallet_add_entry(text,numeric,date,text,text,text,text,text)') is not null as has_add,
  to_regprocedure('public.petroapp_wallet_import_recharges(jsonb,text)') is not null                as has_import,
  to_regprocedure('public.petroapp_wallet_summary(text)') is not null                               as has_summary,
  to_regprocedure('public.petroapp_wallet_statement(text)') is not null                             as has_statement,
  to_regprocedure('public.petroapp_wallet_day_invoices(date,text)') is not null                     as has_day,
  to_regprocedure('public.petroapp_wallet_save_check(numeric,text,text)') is not null               as has_check,
  exists (select 1 from pg_trigger where tgname = 'petroapp_wallet_entries_append_only')            as has_append_only,
  exists (select 1 from pg_trigger where tgname = 'petroapp_wallet_checks_append_only')             as has_checks_append_only;

-- 2) Access: expect false, false, false, false, false, true, true
select has_function_privilege('anon', 'public.petroapp_wallet_summary(text)', 'execute')                          as anon_can_read,
       has_function_privilege('anon', 'public.petroapp_wallet_add_entry(text,numeric,date,text,text,text,text,text)', 'execute') as anon_can_add,
       has_table_privilege('authenticated', 'public.petroapp_wallet_entries', 'insert')                          as direct_insert,
       has_table_privilege('authenticated', 'public.petroapp_wallet_entries', 'update')                          as direct_update,
       has_function_privilege('authenticated', 'private.petroapp_wallet_insert(text,text,numeric,date,text,text,text,text,text)', 'execute') as private_insert,
       has_function_privilege('authenticated', 'public.petroapp_wallet_summary(text)', 'execute')                as signed_in_can_call,
       (select relrowsecurity from pg_class where oid = 'public.petroapp_wallet_entries'::regclass)               as rls_on;

-- 3) Right after the migration: empty wallet, threshold 5.
--    Expect: entries = 0, checks = 0, provider = PetroApp, low_days_threshold = 5
select (select count(*) from public.petroapp_wallet_entries) as entries,
       (select count(*) from public.petroapp_wallet_checks)  as checks,
       s.provider, s.low_days_threshold
from public.petroapp_wallet_settings s;

-- 4) Invoices untouched: same numbers as query 0
select count(*) as petroapp_invoices, coalesce(sum(cost), 0) as petroapp_cost,
       min(entry_date) as first_day, max(entry_date) as last_day,
       count(*) filter (where cost is null) as without_cost
from public.fuel_invoice_records where data_source = 'PetroApp';

-- 5) Later, after the opening balance is entered: the wallet by hand, to compare with the page.
--    opening + recharged + adjustments - invoices_cost = the balance on the page.
with o as (select entry_date, amount from public.petroapp_wallet_entries
           where provider = 'PetroApp' and entry_type = 'opening_balance')
select o.entry_date as opening_date, o.amount as opening,
       (select coalesce(sum(amount), 0) from public.petroapp_wallet_entries where entry_type = 'recharge')   as recharged,
       (select coalesce(sum(amount), 0) from public.petroapp_wallet_entries where entry_type = 'adjustment') as adjustments,
       (select coalesce(sum(cost), 0) from public.fuel_invoice_records
         where data_source = 'PetroApp' and entry_date >= o.entry_date)                                    as invoices_cost
from o;

-- 6) Later: entries per type and source
select entry_type, source, count(*) as entries, sum(amount) as total
from public.petroapp_wallet_entries group by rollup (1, 2) order by 1 nulls last, 2 nulls last;

-- 7) Cost split installed: expect nine true
select
  to_regclass('public.petroapp_branch_projects') is not null                                 as has_mapping,
  to_regclass('public.petroapp_branch_project_log') is not null                              as has_mapping_log,
  to_regclass('public.fuel_invoice_status_history') is not null                              as has_history,
  exists (select 1 from pg_trigger where tgname = 'fuel_invoice_status_history_log'
          and tgrelid = 'public.fuel_invoice_records'::regclass)                             as has_history_trigger,
  exists (select 1 from pg_trigger where tgname = 'fuel_invoice_status_history_append_only') as history_append_only,
  to_regprocedure('public.petroapp_cost_split(date,date,text)') is not null                  as has_split,
  to_regprocedure('public.petroapp_outstanding_invoices(text,text)') is not null             as has_outstanding,
  to_regprocedure('public.petroapp_set_branch_project(text,text)') is not null               as has_set_mapping,
  to_regprocedure('public.petroapp_branch_mapping(text)') is not null                        as has_mapping_list;

-- 8) Right after the migration: four mappings (FDP, ADM, JDL Van -> JDL, LMS) and an
--    empty history.  Expect four rows, then history_rows = 0
select branch, project from public.petroapp_branch_projects order by branch;
select count(*) as history_rows from public.fuel_invoice_status_history;

-- 9) Later: the history at work (counts only).  Every new invoice adds an 'insert'
--    row; every change of status, NID or deduction code adds an 'update' row.
select change, new_status, count(*) as rows_, min(changed_at) as first_at, max(changed_at) as last_at
from public.fuel_invoice_status_history group by 1, 2 order by 1, 2;

-- 10) Cost split access: expect false, false, false, false, false, true, true, true
select has_function_privilege('anon', 'public.petroapp_cost_split(date,date,text)', 'execute')             as anon_can_split,
       has_table_privilege('authenticated', 'public.petroapp_branch_projects', 'insert')                  as direct_mapping_insert,
       has_table_privilege('authenticated', 'public.fuel_invoice_status_history', 'insert')               as direct_history_insert,
       has_table_privilege('authenticated', 'public.fuel_invoice_status_history', 'delete')               as direct_history_delete,
       has_function_privilege('authenticated', 'private.petroapp_invoices(text)', 'execute')              as private_invoices,
       has_function_privilege('authenticated', 'public.petroapp_cost_split(date,date,text)', 'execute')   as signed_in_can_split,
       (select relrowsecurity from pg_class where oid = 'public.petroapp_branch_projects'::regclass)      as mapping_rls_on,
       (select relrowsecurity from pg_class where oid = 'public.fuel_invoice_status_history'::regclass)    as history_rls_on;
