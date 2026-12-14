begin;

-- =====================================================================
-- 071_rollback.sql   Removes what 071_petroapp_settlement_sheet.sql added.
--
-- * If a settlement was already IMPORTED, this STOPS: the batches (who, when, which file)
--   would be lost.  Rolling back does NOT undo an import: the invoices keep their codes
--   and status "Added", and the settlement dates stay in petroapp_settlement_dates (070).
--   Export the batches first (071_verify.sql, query 3), uncomment the set_config line
--   below and run again.
-- ONE transaction.
-- =====================================================================

-- select set_config('petroapp_wallet.drop_settlement_batches', 'yes', true);

do $$
begin
  if to_regclass('public.petroapp_settlement_batches') is null then
    raise exception 'STOP: 071 is not installed (petroapp_settlement_batches not found).';
  end if;
  if coalesce(current_setting('petroapp_wallet.drop_settlement_batches', true), '') <> 'yes'
     and exists (select 1 from public.petroapp_settlement_batches) then
    raise exception 'STOP: settlements were already imported. Export the batches first, then see the top of this file.';
  end if;
end $$;

drop function if exists public.petroapp_wallet_import_settlement(jsonb, text);
drop table if exists public.petroapp_settlement_batch_invoices;
drop table if exists public.petroapp_settlement_batches;

notify pgrst, 'reload schema';

commit;
