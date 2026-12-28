-- =====================================================================
-- 078_verify.sql   Run each query on its own (select it, then Run).  All read-only.
-- (077_verify.sql query 1 is no longer all true: the start date moved, and 078 adds functions.)
-- =====================================================================

-- 0) BEFORE running 078.  Expect: true, true
select to_regclass('public.supervisor_settlements') is not null as has_077, to_regclass('public.supervisor_name_lookups') is null as not_installed_yet;

-- 1) AFTER running 078.  Expect one row, every column true.
select
  to_regprocedure('public.supervisor_portal_driver_name(uuid, text)') is not null and to_regprocedure('public.supervisor_admin_unsent()') is not null
    and to_regprocedure('private.portal_invoice_holder(uuid)') is not null                                             as three_functions,
  not exists (select 1 from pg_proc p where p.oid in ('public.supervisor_portal_driver_name(uuid, text)'::regprocedure, 'public.supervisor_admin_unsent()'::regprocedure)
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute')
         or not has_function_privilege('authenticated', p.oid, 'execute')))                                            as signed_in_only,
  not has_function_privilege('authenticated', 'private.portal_invoice_holder(uuid)', 'execute')                         as helper_closed,
  not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['select', 'insert', 'update', 'delete', 'truncate']) x
    where has_table_privilege(r, 'public.supervisor_name_lookups', x))                                                 as lookups_table_closed,
  (select relrowsecurity from pg_class where oid = 'public.supervisor_name_lookups'::regclass)                         as lookups_rls_on,
  (select name_lookups_per_day from public.supervisor_portal_settings) = 40                                            as limit_is_40,
  not exists (select 1 from private.portal_invoice_owners() o where private.portal_invoice_holder(o.invoice_id)
    is distinct from case when o.problem is null then o.holder_id end)                                                 as same_owner_rule_on_real_invoices;

-- 2) AFTER running 078: how many invoices are in each state.  Counts only.  Send me the result.
select case when st.id is not null then st.status when private.portal_office_done(i) then 'office'
            when o.problem is null then 'not_sent' else 'no supervisor: ' || o.problem end as state, count(*) as invoices, sum(i.cost) as sar
from private.portal_invoice_owners() o join public.fuel_invoice_records i on i.id = o.invoice_id
left join public.supervisor_settlements st on st.invoice_id = i.id
where st.id is not null or o.problem is null or i.card_type ilike '%superv%' or i.user_name ~* '^\s*SUP\s*-'
   or exists (select 1 from public.supervisor_cards c where c.card_no in (private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch)))
group by 1 order by 1;

-- 3) Any time later: is the limit of 40 enough?  Counts only, no NIDs.
select s.full_name, count(*) as looked_up_in_24_hours, (select name_lookups_per_day from public.supervisor_portal_settings) as daily_limit
from public.supervisor_name_lookups l join public.supervisors s on s.id = l.supervisor_id
where l.at > now() - interval '24 hours' group by s.full_name order by 2 desc;
