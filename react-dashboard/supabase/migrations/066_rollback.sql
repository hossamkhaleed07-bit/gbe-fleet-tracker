begin;

-- =====================================================================
-- 066_rollback.sql   Removes everything 066_petroapp_wallet.sql added.
--
-- * The wallet tables (entries, checks, settings), the branch -> project mapping and
--   its log, the invoice status history, their functions and triggers, the history
--   trigger on fuel_invoice_records, and the index on fuel_invoice_records
--   (data_source, entry_date).
-- * fuel_invoice_records itself (every invoice and its values) and Wallet Overview
--   (060) are not touched.
-- * If the wallet already holds entries or checks, or the status history already
--   holds a status change (the exact settlement dates), this STOPS, so nothing is lost
--   by accident.  To remove them anyway (they are then gone), first export them, then
--   uncomment the set_config line below and run again.
-- ONE transaction.
-- =====================================================================

-- select set_config('petroapp_wallet.drop_data', 'yes', true);

do $$
begin
  if to_regclass('public.petroapp_wallet_entries') is null then
    raise exception 'STOP: 066 is not installed (petroapp_wallet_entries not found).';
  end if;
  if coalesce(current_setting('petroapp_wallet.drop_data', true), '') <> 'yes'
     and (exists (select 1 from public.petroapp_wallet_entries)
          or exists (select 1 from public.petroapp_wallet_checks)
          or exists (select 1 from public.fuel_invoice_status_history where change = 'update')) then
    raise exception 'STOP: the PetroApp wallet or the invoice status history has data. Export it first, then see the top of this file.';
  end if;
end $$;

-- the trigger on the invoices first, so no new history is written
drop trigger if exists fuel_invoice_status_history_log on public.fuel_invoice_records;
drop function if exists private.fuel_invoice_status_log();

drop function if exists public.petroapp_outstanding_invoices(text, text);
drop function if exists public.petroapp_cost_split(date, date, text);
drop function if exists private.petroapp_invoices(text);
drop function if exists private.petroapp_invoice_kind(text, text, text);
drop function if exists private.petroapp_half_start(date);
drop function if exists public.petroapp_branch_mapping(text);
drop function if exists public.petroapp_set_branch_project(text, text);

drop function if exists public.petroapp_wallet_save_check(numeric, text, text);
drop function if exists public.petroapp_wallet_day_invoices(date, text);
drop function if exists public.petroapp_wallet_statement(text);
drop function if exists public.petroapp_wallet_summary(text);
drop function if exists public.petroapp_wallet_set_threshold(integer, text);
drop function if exists public.petroapp_wallet_import_recharges(jsonb, text);
drop function if exists public.petroapp_wallet_add_entry(text, numeric, date, text, text, text, text, text);
drop function if exists private.petroapp_wallet_insert(text, text, numeric, date, text, text, text, text, text);

drop table if exists public.fuel_invoice_status_history;
drop table if exists public.petroapp_branch_project_log;
drop table if exists public.petroapp_branch_projects;
drop table if exists public.petroapp_wallet_entries;
drop table if exists public.petroapp_wallet_checks;
drop table if exists public.petroapp_wallet_settings;

drop function if exists private.petroapp_branch_key(text);
drop function if exists private.petroapp_wallet_append_only();
drop function if exists private.petroapp_wallet_require_reader();
drop function if exists private.petroapp_wallet_require_admin();
drop function if exists private.petroapp_wallet_today();
drop function if exists private.petroapp_wallet_can_read();

drop index if exists public.fuel_invoice_records_source_date;

notify pgrst, 'reload schema';

commit;
