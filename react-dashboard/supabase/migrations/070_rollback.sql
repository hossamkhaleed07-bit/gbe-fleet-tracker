begin;

-- =====================================================================
-- 070_rollback.sql   Removes what 070_petroapp_settlement_dates.sql added.
--
-- * If settlement dates were already SET in the app, this STOPS: the dates and who set
--   them would be lost, and every settlement would go back to "estimated".  Export them
--   first (070_verify.sql, query 3), uncomment the set_config line below and run again.
-- * No other table is touched: invoices and wallet entries stay as they are.
-- ONE transaction.
-- =====================================================================

-- select set_config('petroapp_wallet.drop_settlement_dates', 'yes', true);

do $$
begin
  if to_regclass('public.petroapp_settlement_dates') is null then
    raise exception 'STOP: 070 is not installed (petroapp_settlement_dates not found).';
  end if;
  if coalesce(current_setting('petroapp_wallet.drop_settlement_dates', true), '') <> 'yes'
     and exists (select 1 from public.petroapp_settlement_dates) then
    raise exception 'STOP: settlement dates were already set. Export them first, then see the top of this file.';
  end if;
end $$;

drop function if exists public.petroapp_wallet_set_settlement_date(text, text, date, text, text);
drop table if exists public.petroapp_settlement_dates;

notify pgrst, 'reload schema';

commit;
