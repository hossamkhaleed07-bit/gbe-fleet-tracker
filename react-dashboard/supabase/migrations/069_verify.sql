-- =====================================================================
-- 069_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- =====================================================================

-- 0) BEFORE running 069.
--    a) expect: true, false
select to_regclass('public.petroapp_wallet_entries') is not null       as has_066,
       to_regclass('public.petroapp_wallet_entry_history') is not null as already_installed;

--    b) the balance now.  SAVE IT: after 069 it must be exactly the same (069 changes no amount).
select (public.petroapp_wallet_summary() ->> 'balance')::numeric as balance_before;

--    c) what the one-time fixes will touch.  Expect:
--       - ONE adjustment of +399.26 on the opening date (it becomes the opening correction);
--       - FOUR recharges with created_by empty and "hossam@gbe.sa" (they get hossam@gbe.sa.com);
--       - ONE account hossam@gbe.sa.com.
select 'opening correction' as fix, e.entry_date, e.amount, e.note
from public.petroapp_wallet_entries e
where e.entry_type = 'adjustment' and e.amount = 399.26
  and e.entry_date = (select entry_date from public.petroapp_wallet_entries where entry_type = 'opening_balance');
select 'added by' as fix, e.request_number, e.amount, e.created_by, e.created_by_email
from public.petroapp_wallet_entries e
where e.created_by is null and lower(btrim(e.created_by_email)) = 'hossam@gbe.sa'
order by e.entry_date;
select id, email from auth.users where lower(email) = 'hossam@gbe.sa.com';

-- 1) Installed: expect six true
select
  to_regclass('public.petroapp_wallet_entry_history') is not null                                           as has_history,
  to_regprocedure('public.petroapp_wallet_edit_recharge(uuid,jsonb,text)') is not null                      as has_edit,
  to_regprocedure('public.petroapp_wallet_add_opening_correction(numeric,text,text)') is not null           as has_opening_correction,
  exists (select 1 from information_schema.columns
          where table_name = 'petroapp_wallet_entries' and column_name = 'opening_correction')              as has_flag,
  exists (select 1 from pg_trigger where tgname = 'petroapp_wallet_entries_guard' and not tgisinternal)     as has_guard,
  not exists (select 1 from pg_trigger where tgname = 'petroapp_wallet_entries_append_only')                as old_rule_replaced;

-- 2) Access: expect false, true, false, false
select has_function_privilege('anon', 'public.petroapp_wallet_edit_recharge(uuid,jsonb,text)', 'execute')   as anon_can_edit,
       has_function_privilege('authenticated', 'public.petroapp_wallet_edit_recharge(uuid,jsonb,text)', 'execute') as users_can_call,
       has_table_privilege('authenticated', 'public.petroapp_wallet_entries', 'update')                       as users_can_update_directly,
       has_table_privilege('authenticated', 'public.petroapp_wallet_entry_history', 'insert')                 as users_can_write_history;

-- 3) Same balance as 0b, and the opening with its correction (expect 18,645.21)
select (public.petroapp_wallet_summary() ->> 'balance')::numeric as balance_after,
       (select amount from public.petroapp_wallet_entries where entry_type = 'opening_balance')
     + coalesce((select sum(amount) from public.petroapp_wallet_entries where opening_correction), 0) as opening_with_correction;

-- 4) The history (expect 9 rows right after 069: 1 opening correction + 4 recharges x 2 fields).
--    Export this before any rollback.
select h.changed_at, h.changed_by_email, e.entry_type, e.request_number, h.field, h.old_value, h.new_value, h.reason
from public.petroapp_wallet_entry_history h
join public.petroapp_wallet_entries e on e.id = h.entry_id
order by h.changed_at, h.id;

-- 5) "Added by" now: expect every row with an email ending in gbe.sa.com
select entry_type, request_number, created_by_email, created_by is not null as has_user
from public.petroapp_wallet_entries
order by entry_date, created_at;
