-- =====================================================================
-- 067_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- Counts only (no names, NIDs or phone numbers).
-- =====================================================================

-- 1) The rule: expect installed = true, no_default = true.
--    validated = false after step 1, true after step 2 (067_validate.sql).
select exists (select 1 from pg_constraint
               where conrelid = 'public.fuel_invoice_records'::regclass
                 and conname = 'fuel_invoice_records_status_required')                as installed,
       coalesce((select convalidated from pg_constraint
                 where conrelid = 'public.fuel_invoice_records'::regclass
                   and conname = 'fuel_invoice_records_status_required'), false)       as validated,
       (select column_default is null from information_schema.columns
         where table_schema = 'public' and table_name = 'fuel_invoice_records'
           and column_name = 'status')                                                 as no_default;

-- 2) The rule's text: expect
--    CHECK (((status IS NOT NULL) AND (status = ANY (ARRAY['Added'::text, 'Being Processed'::text, 'Not Required'::text])))) NOT VALID
--    (no "NOT VALID" at the end after step 2)
select pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.fuel_invoice_records'::regclass
  and conname = 'fuel_invoice_records_status_required';

-- 3) Invoices still without a valid status, per month and data source.
--    Before step 2 this must return NO rows.
select to_char(date_trunc('month', entry_date), 'YYYY-MM') as month,
       coalesce(nullif(btrim(data_source), ''), '(empty)')  as data_source,
       count(*)                                             as invoices,
       round(sum(cost), 2)                                  as sar
from public.fuel_invoice_records
where status is null or status not in ('Added', 'Being Processed', 'Not Required')
group by 1, 2
order by 1 desc, 2;

-- 4) All invoices by status (the totals must not change from before 067).
select coalesce(status, '(empty)') as status, count(*) as invoices, round(sum(cost), 2) as sar
from public.fuel_invoice_records
group by 1 order by 2 desc;
