-- =====================================================================
-- 071_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- =====================================================================

-- 0) BEFORE running 071.
--    a) expect: true, true, false
select to_regclass('public.petroapp_wallet_entries') is not null      as has_066,
       to_regclass('public.petroapp_settlement_dates') is not null    as has_070,
       to_regclass('public.petroapp_settlement_batches') is not null  as already_installed;

--    b) December advances waiting for a settlement (071 changes none of them).
--       On 14 Dec: DA Use 155, FDP use 20, SUP Use 72.
select use_type, count(*) as invoices, sum(cost) as amount, count(*) filter (where nullif(btrim(nid), '') is null) as no_nid
from public.fuel_invoice_records
where data_source = 'PetroApp' and btrim(coalesce(status, '')) = 'Being Processed'
  and nullif(btrim(deduction_code), '') is null and entry_date >= date '2026-12-01'
group by use_type order by use_type;

-- 1) Installed: expect five true
select
  to_regclass('public.petroapp_settlement_batches') is not null                              as has_batches,
  to_regclass('public.petroapp_settlement_batch_invoices') is not null                       as has_batch_invoices,
  to_regprocedure('public.petroapp_wallet_import_settlement(jsonb,text)') is not null        as has_import,
  exists (select 1 from pg_trigger where tgname = 'petroapp_settlement_batches_append_only') as batches_append_only,
  (select relrowsecurity from pg_class where oid = 'public.petroapp_settlement_batches'::regclass) as rls_on;

-- 2) Access: expect false, true, false, false
select has_function_privilege('anon', 'public.petroapp_wallet_import_settlement(jsonb,text)', 'execute')          as anon_can_call,
       has_function_privilege('authenticated', 'public.petroapp_wallet_import_settlement(jsonb,text)', 'execute') as app_can_call,
       has_table_privilege('authenticated', 'public.petroapp_settlement_batches', 'insert')                        as app_can_insert,
       has_table_privilege('authenticated', 'public.petroapp_settlement_batch_invoices', 'insert')                 as app_can_insert_rows;

-- 3) The imported settlements.  Empty right after 071.
select kind, period_from, period_to, settled_on, codes, invoices, total, file_name, created_by_email, created_at
from public.petroapp_settlement_batches order by created_at;

-- 4) After an import: every invoice of a batch is Added with the batch's code, and every
--    code has the batch's settlement date.  Expect no rows.
select b.invoice_number, b.deduction_code, r.status, r.deduction_code as code_now, d.settled_on, s.settled_on as batch_date
from public.petroapp_settlement_batch_invoices b
join public.petroapp_settlement_batches s on s.id = b.batch_id
left join public.fuel_invoice_records r on r.id = b.invoice_id
left join lateral (select x.settled_on from public.petroapp_settlement_dates x
                   where x.code_key = b.deduction_code order by x.id desc limit 1) d on true
where r.status is distinct from 'Added' or r.deduction_code is distinct from b.deduction_code or d.settled_on is distinct from s.settled_on;
