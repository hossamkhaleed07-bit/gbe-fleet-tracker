-- =====================================================================
-- 079_verify.sql   Run each query on its own (select it, then Run).  All read-only.
-- =====================================================================

-- 0) BEFORE running 079.  Expect: true, true
select to_regprocedure('private.portal_invoice_owners()') is not null as has_077, to_regprocedure('private.portal_month_totals(date, uuid)') is null as not_installed_yet;

-- 1) AFTER running 079.  Expect one row, every column true.
select
  (select count(*) from pg_proc p where p.oid in (to_regprocedure('private.portal_month_totals(date, uuid)'), to_regprocedure('public.supervisor_portal_month(boolean)'),
     to_regprocedure('public.supervisor_admin_month(date)')) and p.prosecdef) = 3                                       as three_functions,
  not exists (select 1 from unnest(array['public.supervisor_portal_month(boolean)', 'public.supervisor_admin_month(date)']) f
    where has_function_privilege('anon', f, 'execute') or has_function_privilege('service_role', f, 'execute')
       or not has_function_privilege('authenticated', f, 'execute'))                                                    as signed_in_only,
  not has_function_privilege('authenticated', 'private.portal_month_totals(date, uuid)', 'execute')                     as helper_closed;

-- 2) THE PROOF: every supervisor and month, the function's totals next to a direct sum of the
--    invoices, written separately (each invoice looks up its holder by itself).
--    Expect: same = true on every row.  Send me the result (names and amounts, no NIDs).
with direct as (
  select date_trunc('month', i.entry_date)::date as month,
         (select k.supervisor_id from public.supervisor_cards k join public.supervisors p on p.id = k.supervisor_id
           where k.card_no = coalesce(private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch))
             and i.entry_date between k.valid_from and coalesce(k.valid_to, 'infinity')
             and coalesce(private.portal_user_name_nid(i.user_name), p.nid) = p.nid) as supervisor_id,
         i.cost, coalesce(btrim(i.use_type), '') as use_type
  from public.fuel_invoice_records i
  where i.data_source = 'PetroApp' and i.entry_date >= (select min(valid_from) from public.supervisor_cards)
    and coalesce(private.fuel_card_no(i.internal_number) = private.fuel_card_no(i.branch), true)
), d as (
  select month, supervisor_id, count(*) as invoices, coalesce(sum(cost), 0) as total,
         coalesce(sum(case when use_type = 'SUP Use' then cost end), 0) as sup_use, coalesce(sum(case when use_type = 'DA Use' then cost end), 0) as da_use,
         coalesce(sum(case when use_type = '' then cost end), 0) as not_completed
  from direct where supervisor_id is not null group by 1, 2
), f as (
  select m.month, t.* from (select generate_series(date_trunc('month', min(valid_from)), greatest(now(), (select max(entry_date) from public.fuel_invoice_records)), interval '1 month')::date as month
                            from public.supervisor_cards) m
  cross join lateral private.portal_month_totals(m.month) t
)
select to_char(coalesce(f.month, d.month), 'YYYY-MM') as month, s.full_name, f.invoices, f.total as function_total, d.total as direct_total,
       f.sup_use, f.da_use, f.not_completed, f.other,
       coalesce(f.invoices = d.invoices and f.total = d.total and f.sup_use = d.sup_use and f.da_use = d.da_use and f.not_completed = d.not_completed
                and f.total = f.sup_use + f.da_use + f.not_completed + f.other, false) as same
from f full join d on d.month = f.month and d.supervisor_id = f.supervisor_id
join public.supervisors s on s.id = coalesce(f.supervisor_id, d.supervisor_id)
order by 1, 2;

-- 3) From the start date on, the totals count exactly the invoices the supervisors can see (077).
--    Expect: 0
select count(*) as differences from (
  select date_trunc('month', i.entry_date)::date as month, o.holder_id, count(*)::integer as n
  from private.portal_invoice_owners() o join public.fuel_invoice_records i on i.id = o.invoice_id
  where o.problem is null and date_trunc('month', i.entry_date) > (select start_date from public.supervisor_portal_settings) group by 1, 2
) v left join lateral private.portal_month_totals(v.month, v.holder_id) t on true
where t.invoices is distinct from v.n;
