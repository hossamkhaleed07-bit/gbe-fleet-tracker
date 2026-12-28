begin;

-- =====================================================================
-- 077_rollback.sql   Removes what 077_supervisor_portal.sql added.
--
-- * Invoices already approved KEEP their Status, Use Type and NID, and their status history.
-- * If any settlement exists, this STOPS: the record of who proposed and approved what would
--   be lost.  Export the tables first (077_verify.sql, query 4), uncomment the set_config
--   line and run again.
-- * Supervisor accounts in Supabase Auth and the Edge Functions are not touched: remove them
--   in the dashboard.  Until then those accounts can read what any signed-in account reads
--   (stations, vehicles), so delete the accounts BEFORE running this.
-- ONE transaction.
-- =====================================================================

-- select set_config('supervisor_portal.drop_settlements', 'yes', true);

do $$
begin
  if to_regclass('public.supervisor_settlements') is null then
    raise exception 'STOP: 077 is not installed (supervisor_settlements not found).';
  end if;
  if coalesce(current_setting('supervisor_portal.drop_settlements', true), '') <> 'yes'
     and exists (select 1 from public.supervisor_settlements) then
    raise exception 'STOP: there are settlements. Export them first, then see the top of this file.';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select tablename from pg_policies where schemaname = 'public' and policyname = 'supervisor portal: accounts blocked' loop
    execute format('drop policy "supervisor portal: accounts blocked" on public.%I', r.tablename);
  end loop;
  -- functions that take or return a table's row type go before the tables
  for r in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'public' and p.proname ~ '^supervisor_(portal|admin|login|password)_')
       or (n.nspname = 'private' and ((p.proname ~ '^portal_' and p.proname <> 'portal_append_only') or p.proname in ('fuel_card_no', 'is_portal_supervisor')))
  loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

drop table public.supervisor_settlement_history;
drop table public.supervisor_settlements;
drop table public.supervisor_account_log;
drop table public.supervisor_cards;
drop table public.supervisors;
drop table public.supervisor_login_attempts;
drop table public.supervisor_portal_settings;
drop function private.portal_append_only();

notify pgrst, 'reload schema';

commit;
