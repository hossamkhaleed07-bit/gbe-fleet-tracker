-- =====================================================================
-- 068_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- =====================================================================

-- 0) BEFORE running 068.
--    a) expect: true, false, true, true
select to_regclass('public.petroapp_wallet_entries') is not null   as has_066,
       to_regclass('public.petroapp_service_invoices') is not null as already_installed,
       to_regclass('public.oil_changes') is not null               as has_058,
       exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'vehicles' and column_name = 'project') as vehicles_have_project;

--    b) the balance now (the 066 formula).  SAVE IT: after 068, before any service invoice,
--       it must be the same, and the page must show it too.
select (select amount from public.petroapp_wallet_entries where entry_type = 'opening_balance')
     + coalesce((select sum(amount) from public.petroapp_wallet_entries where entry_type <> 'opening_balance'), 0)
     - coalesce((select sum(cost) from public.fuel_invoice_records
                 where data_source = 'PetroApp'
                   and entry_date >= (select entry_date from public.petroapp_wallet_entries where entry_type = 'opening_balance')), 0)
       as balance_before;

--    c) EVERY adjustment, with its date and reason (item 6: which ones are really service invoices?)
select entry_date, amount, note, created_by_email, created_at
from public.petroapp_wallet_entries
where entry_type = 'adjustment'
order by entry_date, created_at;

-- 1) Installed: expect eight true
select
  to_regclass('public.petroapp_service_invoices') is not null                                          as has_invoices,
  to_regclass('public.petroapp_service_invoice_lines') is not null                                     as has_lines,
  to_regclass('public.petroapp_service_invoice_voids') is not null                                     as has_voids,
  to_regprocedure('public.petroapp_service_invoice_add(jsonb,jsonb,uuid,text,jsonb,text)') is not null as has_add,
  to_regprocedure('public.petroapp_service_invoice_void(uuid,text)') is not null                       as has_void,
  to_regprocedure('public.petroapp_service_oil_matches(text,date,numeric)') is not null                as has_matches,
  exists (select 1 from information_schema.columns where table_name = 'petroapp_wallet_entries' and column_name = 'reverses_entry_id') as entries_have_reversal,
  exists (select 1 from information_schema.columns where table_name = 'oil_changes' and column_name = 'service_invoice_id')            as oil_has_link;

-- 2) Access: expect false, false, true
select has_function_privilege('anon', 'public.petroapp_service_invoice_add(jsonb,jsonb,uuid,text,jsonb,text)', 'execute') as anon_can_add,
       has_table_privilege('authenticated', 'public.petroapp_service_invoices', 'insert')                                as direct_insert,
       has_function_privilege('authenticated', 'public.petroapp_service_invoice_add(jsonb,jsonb,uuid,text,jsonb,text)', 'execute') as app_can_add;

-- 3) Nothing changed: the balance query of 0b again; it must equal what you saved.
--    No service invoice yet: expect 0.
select count(*) as service_invoices from public.petroapp_service_invoices;

-- 4) After saving receipt 317652 from the page (with "entered as an adjustment by mistake"):
--    expect one invoice of 243.731 with 3 lines, one reversal of +243.73 on 2026-12-08, and
--    the oil change at 355069 (next at 355069 + its distance).
select s.receipt_number, s.invoice_date, s.vehicle_plate, s.project, s.subtotal, s.vat, s.total,
       (select count(*) from public.petroapp_service_invoice_lines l where l.invoice_id = s.id) as lines,
       (select e.amount || ' on ' || e.entry_date from public.petroapp_wallet_entries e where e.service_invoice_id = s.id) as reversal,
       (select o.change_odo || ' -> ' || o.next_odo from public.oil_changes o where o.service_invoice_id = s.id) as oil_change
from public.petroapp_service_invoices s
order by s.invoice_date;
