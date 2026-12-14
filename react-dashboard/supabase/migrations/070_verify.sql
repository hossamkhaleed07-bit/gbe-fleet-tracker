-- =====================================================================
-- 070_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- =====================================================================

-- 0) BEFORE running 070.
--    a) expect: true, false
select to_regclass('public.petroapp_wallet_entries') is not null   as has_066,
       to_regclass('public.petroapp_settlement_dates') is not null as already_installed;

--    b) the settled codes today (070 changes none of them).  On 14 Dec: 170 codes, 749
--       invoices, 46,188.42.
select count(distinct upper(btrim(deduction_code))) as codes, count(*) as invoices, sum(cost) as amount
from public.fuel_invoice_records
where data_source = 'PetroApp' and btrim(coalesce(status, '')) = 'Added' and nullif(btrim(deduction_code), '') is not null;

-- 1) Installed: expect four true
select
  to_regclass('public.petroapp_settlement_dates') is not null                                                as has_table,
  to_regprocedure('public.petroapp_wallet_set_settlement_date(text,text,date,text,text)') is not null        as has_function,
  exists (select 1 from pg_trigger where tgname = 'petroapp_settlement_dates_append_only')                    as append_only,
  (select relrowsecurity from pg_class where oid = 'public.petroapp_settlement_dates'::regclass)              as rls_on;

-- 2) Access: expect false, true, false, false
--    (anon cannot call; the app can call, the function itself checks for admin;
--     nobody writes the table directly)
select has_function_privilege('anon', 'public.petroapp_wallet_set_settlement_date(text,text,date,text,text)', 'execute')          as anon_can_call,
       has_function_privilege('authenticated', 'public.petroapp_wallet_set_settlement_date(text,text,date,text,text)', 'execute') as app_can_call,
       has_table_privilege('authenticated', 'public.petroapp_settlement_dates', 'insert')                                          as app_can_insert,
       has_table_privilege('authenticated', 'public.petroapp_settlement_dates', 'update')                                          as app_can_update;

-- 3) The dates in force (newest row per code), with who set them.  Empty right after 070.
select distinct on (code_key) deduction_code, settled_on, note, set_by_email, set_at, replaces is not null as replaced_an_earlier_date
from public.petroapp_settlement_dates
where provider = 'PetroApp'
order by code_key, id desc;

-- 4) After setting dates: codes whose date is before their latest settled invoice
--    (an invoice added to the code later).  Expect no rows.
with cur as (
  select distinct on (code_key) code_key, deduction_code, settled_on
  from public.petroapp_settlement_dates where provider = 'PetroApp' order by code_key, id desc
)
select c.deduction_code, c.settled_on, max(r.entry_date) as latest_invoice
from cur c
join public.fuel_invoice_records r on upper(btrim(r.deduction_code)) = c.code_key
  and r.data_source = 'PetroApp' and btrim(coalesce(r.status, '')) = 'Added'
group by c.deduction_code, c.settled_on
having max(r.entry_date) > c.settled_on;
