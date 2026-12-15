-- =====================================================================
-- 072_verify.sql   READ ONLY.  Run each query on its own in the SQL Editor.
-- =====================================================================

-- 0) BEFORE running 072.
--    a) expect: true, false, 2826 (on 15 Dec)
select to_regclass('public.fuel_invoice_da_directory') is not null          as has_directory,
       to_regclass('public.fuel_invoice_da_directory_history') is not null  as already_installed,
       (select count(*) from public.fuel_invoice_da_directory)              as rows;

--    b) Is national_id already a key?  Shows the constraints and unique indexes of the table.
--       072 adds a unique index on national_id unless one is listed here.
select conname, contype, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.fuel_invoice_da_directory'::regclass
union all
select indexname, 'index', indexdef from pg_indexes where schemaname = 'public' and tablename = 'fuel_invoice_da_directory';

--    c) The columns.  If arabic_name shows is_nullable = NO, the page asks for the Arabic name
--       too (Add dialog and Import mark it required).  The 9 partner IDs (saee_id ... jdl_id)
--       must be text (072 stops otherwise).
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'fuel_invoice_da_directory'
order by ordinal_position;

--    d) Invoices with DA Name 'N/A' (on 15 Dec: 327 PetroApp invoices, 33 NIDs; 263 other).
select data_source = 'PetroApp' as petroapp, count(*) as invoices, count(distinct btrim(nid)) as nids, sum(cost) as amount
from public.fuel_invoice_records where btrim(coalesce(da_name, '')) = 'N/A' group by 1;

--    e) Duplicate NIDs.  Expect NO rows: 072 stops if there are any (fix them first).
select national_id, count(*) as rows, string_agg(english_name, ' | ') as names
from public.fuel_invoice_da_directory group by national_id having count(*) > 1;

-- 1) Installed: expect seven true
select
  to_regclass('public.fuel_invoice_da_directory_history') is not null                         as has_history,
  to_regprocedure('public.da_directory_save(text,text,text,text,jsonb)') is not null          as has_save,
  to_regprocedure('public.da_directory_rules()') is not null                                  as has_rules,
  exists (select 1 from pg_index where indrelid = 'public.fuel_invoice_da_directory'::regclass and indisunique and indnatts = 1
          and indkey[0] = (select attnum from pg_attribute where attrelid = 'public.fuel_invoice_da_directory'::regclass and attname = 'national_id')) as nid_unique,
  to_regprocedure('public.da_directory_import(jsonb,text)') is not null                       as has_import,
  exists (select 1 from pg_trigger where tgname = 'fuel_invoice_da_directory_history_append_only') as append_only,
  (select relrowsecurity from pg_class where oid = 'public.fuel_invoice_da_directory_history'::regclass) as rls_on;

-- 2) Access: expect false, true, true, false
select has_function_privilege('anon', 'public.da_directory_save(text,text,text,text,jsonb)', 'execute')          as anon_can_call,
       has_function_privilege('authenticated', 'public.da_directory_save(text,text,text,text,jsonb)', 'execute') as app_can_save,
       has_function_privilege('authenticated', 'public.da_directory_import(jsonb,text)', 'execute')        as app_can_import,
       has_table_privilege('authenticated', 'public.fuel_invoice_da_directory_history', 'insert')           as app_can_write_log;

-- 3) The change log.  Empty right after 072.
select changed_at, changed_by_email, national_id, change, field, old_value, new_value, invoices_updated, source, file_name
from public.fuel_invoice_da_directory_history order by id;

-- 4) After adding names: invoices still 'N/A' although their NID is now in the directory.
--    Expect no rows.
select r.data_source, r.invoice_number, r.nid, r.da_name
from public.fuel_invoice_records r
join public.fuel_invoice_da_directory d on d.national_id = btrim(r.nid)
where btrim(coalesce(r.da_name, '')) = 'N/A';
