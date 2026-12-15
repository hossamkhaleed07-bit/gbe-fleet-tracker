begin;

-- =====================================================================
-- 069_rollback.sql   Removes what 069_petroapp_wallet_recharge_edit.sql added and puts back
-- the 066 rule: no entry can be changed or deleted.
--
-- * If a recharge was already EDITED in the app, this STOPS: the edited values stay in the
--   entries (rolling back cannot undo an edit) and the history that explains them would be
--   lost.  Export the history first (069_verify.sql, query 4), uncomment the set_config line
--   below and run again.
-- * The two one-time fixes of 069 stay as they are (the "Added by" emails, no amounts).
--   The opening_correction column is dropped, so the "Wallet opening balance" card goes back
--   to the opening entry alone.  Adjustments added as opening corrections stay as ordinary
--   adjustments on the opening date (the balance does not change).
-- ONE transaction.
-- =====================================================================

-- select set_config('petroapp_wallet.drop_edit_history', 'yes', true);

do $$
begin
  if to_regclass('public.petroapp_wallet_entry_history') is null then
    raise exception 'STOP: 069 is not installed (petroapp_wallet_entry_history not found).';
  end if;
  if coalesce(current_setting('petroapp_wallet.drop_edit_history', true), '') <> 'yes'
     and exists (select 1 from public.petroapp_wallet_entry_history
                 where field in ('amount', 'entry_date', 'request_number', 'payment_reference', 'method')) then
    raise exception 'STOP: recharges were already edited. Export the edit history first, then see the top of this file.';
  end if;
end $$;

drop function if exists public.petroapp_wallet_edit_recharge(uuid, jsonb, text);
drop function if exists public.petroapp_wallet_add_opening_correction(numeric, text, text);

drop trigger if exists petroapp_wallet_entries_guard on public.petroapp_wallet_entries;
drop function if exists private.petroapp_wallet_entry_guard();
drop function if exists private.petroapp_wallet_entry_fields(public.petroapp_wallet_entries);
create trigger petroapp_wallet_entries_append_only before update or delete on public.petroapp_wallet_entries
  for each row execute function private.petroapp_wallet_append_only();

drop table public.petroapp_wallet_entry_history;   -- its own append-only triggers go with it

alter table public.petroapp_wallet_entries
  drop constraint if exists petroapp_wallet_opening_correction_is_adjustment,
  drop column if exists opening_correction;

notify pgrst, 'reload schema';

commit;
