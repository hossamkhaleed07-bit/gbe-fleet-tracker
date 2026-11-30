begin;

-- =====================================================================
-- 066_rollback.sql   Removes everything 066_petroapp_wallet.sql added.
--
-- * The three tables (entries, checks, settings), their functions and triggers, and
--   the index on fuel_invoice_records (data_source, entry_date).
-- * fuel_invoice_records itself and Wallet Overview (060) are not touched.
-- * If the wallet already holds entries or checks, this STOPS, so nothing is lost by
--   accident.  To remove them anyway (they are then gone), first export them, then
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
     and (exists (select 1 from public.petroapp_wallet_entries) or exists (select 1 from public.petroapp_wallet_checks)) then
    raise exception 'STOP: the PetroApp wallet has data. Export it first, then see the top of this file.';
  end if;
end $$;

drop function if exists public.petroapp_wallet_save_check(numeric, text, text);
drop function if exists public.petroapp_wallet_day_invoices(date, text);
drop function if exists public.petroapp_wallet_statement(text);
drop function if exists public.petroapp_wallet_summary(text);
drop function if exists public.petroapp_wallet_set_threshold(integer, text);
drop function if exists public.petroapp_wallet_import_recharges(jsonb, text);
drop function if exists public.petroapp_wallet_add_entry(text, numeric, date, text, text, text, text, text);
drop function if exists private.petroapp_wallet_insert(text, text, numeric, date, text, text, text, text, text);

drop table if exists public.petroapp_wallet_entries;
drop table if exists public.petroapp_wallet_checks;
drop table if exists public.petroapp_wallet_settings;

drop function if exists private.petroapp_wallet_append_only();
drop function if exists private.petroapp_wallet_reversed_invoices();
drop function if exists private.petroapp_wallet_require_reader();
drop function if exists private.petroapp_wallet_require_admin();
drop function if exists private.petroapp_wallet_today();
drop function if exists private.petroapp_wallet_can_read();

drop index if exists public.fuel_invoice_records_source_date;

notify pgrst, 'reload schema';

commit;
