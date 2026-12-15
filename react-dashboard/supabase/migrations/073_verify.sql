-- =====================================================================
-- 073_verify.sql   Run each query on its own in the SQL Editor.
-- Queries 0 and 1 only read.  Query 2 tries the form as anon inside a transaction
-- that is rolled back at the end: nothing is saved.
-- =====================================================================

-- 0) BEFORE running 073.
--    a) The form functions' fingerprints.  Expect exactly (check 8 of 15 Dec):
--         get_driver_name               d63df159e12c702b4fcbe406591ef3e6
--         submit_reinforcement_request  d800b8b6e8c0d8c492c3cab0233a0cb2
--         submit_shift_entry            2e2b1d81256487b79ab2ef4b4c5f25fb
--       073 stops if one is different.
select p.proname, md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) as body_md5
from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('submit_shift_entry', 'submit_reinforcement_request', 'get_driver_name')
order by 1;

--    b) Is 073 already installed?  Expect false.
select to_regclass('private.hardening_073_undo') is not null as already_installed;

--    c) Active drivers sharing an NID once spaces and other characters are removed.
--       Expect NO rows (073 stops otherwise).  Only the last 4 digits are shown.
select right(regexp_replace(coalesce(identity_number, ''), '[^0-9]', '', 'g'), 4) as nid_last4, count(*) as drivers
from public.drivers where is_active
group by regexp_replace(coalesce(identity_number, ''), '[^0-9]', '', 'g') having count(*) > 1;

-- 1) AFTER running 073: one row; expect every column true.
select
  -- installed
  to_regclass('private.hardening_073_undo') is not null                                                    as installed,
  -- the form functions: new bodies, search_path ''
  (select prosrc like '%h073%' and proconfig = array['search_path=""'] from pg_proc where oid = 'public.get_driver_name(text)'::regprocedure) as name_lookup_new,
  (select prosrc like '%h073%' and proconfig = array['search_path=""'] from pg_proc
     where oid = 'public.submit_shift_entry(text,text,text,text,text,numeric,text,text,integer,integer,integer,integer,text,text,text,date)'::regprocedure) as shift_submit_new,
  (select prosrc like '%h073%' and proconfig = array['search_path=""'] from pg_proc
     where oid = 'public.submit_reinforcement_request(text,text,text,text,numeric,text,numeric,date)'::regprocedure) as fuel_submit_new,
  -- anon can still call the form functions
  has_function_privilege('anon', 'public.get_driver_name(text)', 'execute')
    and has_function_privilege('anon', 'public.get_reinforcement_cooldown(text)', 'execute')
    and has_function_privilege('anon', 'public.submit_shift_entry(text,text,text,text,text,numeric,text,text,integer,integer,integer,integer,text,text,text,date)', 'execute')
    and has_function_privilege('anon', 'public.submit_reinforcement_request(text,text,text,text,numeric,text,numeric,date)', 'execute') as anon_form_functions,
  -- ... and nothing else in public (shift_entry_exists counts as a form function)
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')
              and p.proname not in ('get_driver_name', 'shift_entry_exists', 'get_reinforcement_cooldown', 'submit_shift_entry', 'submit_reinforcement_request')) as anon_no_other_function,
  -- rls_auto_enable: no PUBLIC / anon, event trigger still on
  not has_function_privilege('anon', 'public.rls_auto_enable()', 'execute')                                as anon_no_rls_auto_enable,
  coalesce((select evtenabled <> 'D' from pg_event_trigger where evtname = 'ensure_rls'), false)          as ensure_rls_still_on,
  -- stations / vehicles: only the form's columns
  has_column_privilege('anon', 'public.stations', 'station_name', 'select')
    and has_column_privilege('anon', 'public.vehicles', 'vehicle_plate', 'select')
    and has_column_privilege('anon', 'public.vehicles', 'is_active', 'select')                             as anon_form_columns,
  not has_table_privilege('anon', 'public.stations', 'select')
    and not has_table_privilege('anon', 'public.vehicles', 'select')                                       as anon_no_whole_table,
  -- no other privilege for anon or PUBLIC on any table or sequence in public
  not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
              where n.nspname = 'public' and a.grantee in (0, 'anon'::regrole::oid))                       as anon_no_table_privilege,
  not has_table_privilege('anon', 'public.drivers', 'select')                                               as anon_no_drivers,
  -- policies on stations / vehicles for anon: only the two new ones; no PUBLIC policy left
  (select count(*) from pg_policies where schemaname = 'public' and tablename in ('stations', 'vehicles')
     and ('anon' = any (roles) or 'public' = any (roles))) = 2                                              as anon_policies_only_form,
  -- signed-in users still read stations and vehicles
  has_table_privilege('authenticated', 'public.stations', 'select')
    and has_table_privilege('authenticated', 'public.vehicles', 'select')
    and exists (select 1 from pg_policies where tablename = 'stations' and cmd = 'SELECT' and 'authenticated' = any (roles))
    and exists (select 1 from pg_policies where tablename = 'vehicles' and cmd = 'SELECT' and 'authenticated' = any (roles)) as signed_in_unchanged,
  -- shift-media: no signed-out upload / update / delete; bucket still public with its limits
  not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd <> 'SELECT'
              and ('anon' = any (roles) or 'public' = any (roles))
              and coalesce(qual, '') || coalesce(with_check, '') like '%shift-media%')                     as no_signed_out_upload,
  coalesce((select public and file_size_limit = 52428800 from storage.buckets where id = 'shift-media'), false) as bucket_unchanged,
  -- the six unused tables: no access for anon or authenticated, none dropped
  not exists (select 1 from unnest(array['shifts', 'form_submissions', 'media_audits', 'trip_kpis', 'vendors', 'fuel_invoice_records_backup_empty_rows']) t
              where to_regclass('public.' || t) is not null
                and (has_table_privilege('anon', 'public.' || t, 'select') or has_table_privilege('authenticated', 'public.' || t, 'select'))) as six_tables_locked,
  (select count(*) from unnest(array['shifts', 'form_submissions', 'media_audits', 'trip_kpis', 'vendors', 'fuel_invoice_records_backup_empty_rows']) t
     where to_regclass('public.' || t) is not null) = 6                                                       as six_tables_kept,
  -- default privileges of postgres: nothing for anon in public, no EXECUTE for PUBLIC on new functions
  not exists (select 1 from pg_default_acl d, aclexplode(d.defaclacl) a
              where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace and a.grantee = 'anon'::regrole::oid) as defaults_no_anon,
  exists (select 1 from pg_default_acl d where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f')
    and not exists (select 1 from pg_default_acl d, aclexplode(d.defaclacl) a
                    where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f' and a.grantee = 0) as defaults_no_public_execute;

--    The list of what 073 changed (and what the rollback will undo), newest last.
select id, step from private.hardening_073_undo order by id;

-- 2) AFTER running 073: the drivers' form, as anon.  Run the whole block at once.
--    It uses the first active driver (with no fuel request in the last 2 hours) and the
--    first active vehicle, with a shift date of 1 Jan 2000, then ROLLS BACK: nothing is saved.
--    Expect one row, every column true.  An error here means the form is broken:
--    run 073_rollback.sql and send me the message.
begin;
select set_config('h073.nid', d.identity_number, true), set_config('h073.name', d.full_name, true),
       set_config('h073.plate', (select vehicle_plate from public.vehicles where is_active order by 1 limit 1), true)
from public.drivers d
where d.is_active and not exists (select 1 from public.reinforcement_requests r
                                  where r.identity_number = d.identity_number and r.created_at > now() - interval '2 hours')
order by d.identity_number limit 1;
set local role anon;
select set_config('h073.stations', (select count(*) from public.stations)::text, true);
select set_config('h073.vehicles', (select count(*) from public.vehicles where is_active = true)::text, true);
select set_config('h073.lookup', coalesce(public.get_driver_name(current_setting('h073.nid')), ''), true);
select set_config('h073.unknown', coalesce(public.get_driver_name('0000000000'), ''), true);
select set_config('h073.cooldown', (select allowed from public.get_reinforcement_cooldown(current_setting('h073.nid')))::text, true);
select set_config('h073.shift', public.submit_shift_entry(p_identity_number => current_setting('h073.nid'), p_full_name => 'TEST',
         p_vehicle_plate => current_setting('h073.plate'), p_shift_type => 'start', p_odo_reading => 1,
         p_shift_date => date '2000-01-01')::text, true);
select set_config('h073.fuel', public.submit_reinforcement_request(p_identity_number => current_setting('h073.nid'), p_full_name => 'TEST',
         p_vehicle_plate => current_setting('h073.plate'), p_odo_reading => 1, p_amount => 1,
         p_shift_date => date '2000-01-01')::text, true);
reset role;
select current_setting('h073.stations')::int > 0                                   as station_list,
       current_setting('h073.vehicles')::int > 0                                   as vehicle_list,
       current_setting('h073.lookup') <> ''                                        as name_lookup,
       current_setting('h073.unknown') = ''                                        as unknown_nid_not_found,
       current_setting('h073.cooldown')::boolean                                   as cooldown_check,
       (select full_name from public.shift_entries where id = current_setting('h073.shift')::uuid)
         = current_setting('h073.name')                                            as shift_submit_name_from_drivers,
       (select full_name from public.reinforcement_requests where id = current_setting('h073.fuel')::uuid)
         = current_setting('h073.name')                                            as fuel_request_name_from_drivers;
rollback;
