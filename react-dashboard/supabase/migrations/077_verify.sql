-- =====================================================================
-- 077_verify.sql   Run each query on its own (select it, then Run).
-- All read-only.  Query 2 pretends to be a portal account and ROLLS BACK.
-- =====================================================================

-- 0) BEFORE running 077.  Expect: true, true, true, true, null, null
--    A name in open_tables: 077 will stop; send me the result.
--    also_closed lists tables 077 will close to portal accounts besides stations and vehicles.
select to_regclass('public.supervisors') is null and to_regclass('public.supervisor_settlements') is null   as not_installed_yet,
       to_regclass('public.petroapp_settlement_batch_invoices') is not null                                 as has_071,
       to_regclass('public.profiles') is null                                                               as no_074,
       has_table_privilege('postgres', 'auth.sessions', 'select')                                           as can_read_sessions,
       (select string_agg(c.relname, ', ' order by c.relname) from pg_class c
         where c.relnamespace = 'public'::regnamespace and has_table_privilege('authenticated', c.oid, 'select')
           and ((c.relkind in ('r', 'p') and not c.relrowsecurity) or c.relkind = 'm'
                or (c.relkind = 'v' and not coalesce(c.reloptions::text[] && array['security_invoker=true', 'security_invoker=on', 'security_invoker=1'], false)))) as open_tables,
       (select string_agg(distinct p.tablename, ', ') from pg_policies p
         where p.schemaname = 'public' and p.tablename not in ('stations', 'vehicles')
           and p.permissive = 'PERMISSIVE' and p.roles && array['authenticated', 'public']::name[]
           and coalesce(p.qual, p.with_check, '') !~ 'private\.|app_metadata')                               as also_closed;

-- 1) AFTER running 077.  Expect one row, every column true.
select
  (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
     and c.relname in ('supervisors', 'supervisor_cards', 'supervisor_settlements', 'supervisor_settlement_history',
                       'supervisor_account_log', 'supervisor_portal_settings', 'supervisor_login_attempts')) = 7      as seven_tables_rls_on,
  (select start_date from public.supervisor_portal_settings) = date '2026-12-29'                                     as start_date_ok,
  not exists (select 1 from pg_class c, unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['insert', 'update', 'delete', 'truncate']) x
              where c.relnamespace = 'public'::regnamespace and c.relname ~ '^supervisor(s$|_)' and c.relkind = 'r'
                and has_table_privilege(r, c.oid, x))                                                                 as nobody_writes_directly,
  not has_table_privilege('authenticated', 'public.supervisor_login_attempts', 'select')                              as login_attempts_closed,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname ~ '^supervisor_(portal|admin|login|password)_' and p.prosecdef) = 18                               as eighteen_functions,
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname ~ '^supervisor_(portal|admin|login|password)_' and has_function_privilege('anon', p.oid, 'execute')) as signed_out_cannot_call,
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname ~ '^supervisor_(login|password)_' and has_function_privilege('authenticated', p.oid, 'execute'))   as login_functions_server_only,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in ('stations', 'vehicles')
     and policyname = 'supervisor portal: accounts blocked' and permissive = 'RESTRICTIVE') = 2                       as stations_vehicles_closed_to_portal,
  (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.supervisor_settlements'::regclass
     and conname = 'supervisor_settlements_proposed_use_type_check') not similar to '%(FDP use|GBE Vehicle|JDL Vehicle|LH use|Management Use)%' as only_da_and_sup_use,
  private.fuel_card_no('G B E-2') = 2 and private.fuel_card_no(' gbe-crd -26') = 26                                   as card_codes_read;

-- 2) AFTER running 077: a pretend portal account counts what it can read in every table.
--    Run the whole block at once.  Expect: tables_with_rows empty (null), portal_refused true.
begin;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000077","role":"authenticated","app_metadata":{"role":"portal_supervisor"}}', true);
set local role authenticated;
do $$
declare t text; n bigint; v_open text := ''; v_refused boolean := false;
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm') order by 1 loop
    begin
      execute format('select count(*) from (select 1 from public.%I limit 1) x', t) into n;
      if n > 0 then v_open := v_open || t || ' '; end if;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform * from public.supervisor_portal_invoices();
  exception when insufficient_privilege then v_refused := true;
  end;
  perform set_config('h077.open', v_open, true), set_config('h077.refused', v_refused::text, true);
end $$;
reset role;
select nullif(current_setting('h077.open'), '') as tables_with_rows, current_setting('h077.refused')::boolean as portal_refused;
rollback;

-- 3) Functions a signed-in account can call that show no role check, and storage rules open to
--    any signed-in account.  Send me the result: I review each line before the first account is made.
select 'function' as kind, p.oid::regprocedure::text as name, case when p.prosecdef then 'runs as owner' else 'runs as caller' end as detail
from pg_proc p
where p.pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute')
  and p.prosrc !~ 'is_admin|require_admin|require_reader|can_read|is_fleet_manager'
  and p.proname !~ '^supervisor_(portal|admin)_'      -- 077's own: each checks the caller inside
union all
select 'storage', policyname, cmd from pg_policies
where schemaname = 'storage' and roles && array['authenticated', 'public']::name[]
  and coalesce(qual, '') || coalesce(with_check, '') !~ 'private\.|app_metadata'
order by 1, 2;

-- 4) Before a rollback: the records to export, one at a time (they hold names and NIDs).
select * from public.supervisor_settlements order by submitted_at;
select * from public.supervisor_settlement_history order by id;
select * from public.supervisors order by full_name;
select * from public.supervisor_cards order by card_no, valid_from;
select * from public.supervisor_account_log order by id;
