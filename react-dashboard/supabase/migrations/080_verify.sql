-- =====================================================================
-- 080_verify.sql   Run each query on its own (select it, then Run).  All read-only.
-- =====================================================================

-- 0) BEFORE running 080.  Expect: true, true
select to_regclass('public.supervisor_settlements') is not null as has_077, to_regprocedure('private.portal_changed_after_approval(uuid)') is null as not_installed_yet;

-- 1) AFTER running 080.  Expect one row, every column true.
select
  (select count(*) from pg_proc p where p.oid in (to_regprocedure('private.portal_changed_after_approval(uuid)'), to_regprocedure('public.supervisor_portal_changed()'),
     to_regprocedure('public.supervisor_admin_changed()')) and p.prosecdef) = 3                                         as three_functions,
  not exists (select 1 from unnest(array['public.supervisor_portal_changed()', 'public.supervisor_admin_changed()']) f
    where has_function_privilege('anon', f, 'execute') or has_function_privilege('service_role', f, 'execute')
       or not has_function_privilege('authenticated', f, 'execute'))                                                    as signed_in_only,
  not has_function_privilege('authenticated', 'private.portal_changed_after_approval(uuid)', 'execute')                 as helper_closed;

-- 2) THE PROOF: the same invoices found another way, from the copy the history kept of the
--    invoice right after its approval.  Expect: differences = 0.  "changed" is how many there are.
with direct as (
  select h.invoice_id
  from public.supervisor_settlement_history h join public.fuel_invoice_records i on i.id = h.invoice_id
  where h.action = 'approved'
    and (coalesce(btrim(h.invoice_after ->> 'use_type'), ''), private.portal_nid(h.invoice_after ->> 'nid'), coalesce((h.invoice_after ->> 'cost')::numeric, -1))
     <> (coalesce(btrim(i.use_type), ''), private.portal_nid(i.nid), coalesce(i.cost, -1))
), f as (
  select (r ->> 'invoice_id')::uuid as invoice_id from jsonb_array_elements(private.portal_changed_after_approval()) r
)
select (select count(*) from f)::integer as changed,
       (select count(*) from f full join direct d on d.invoice_id = f.invoice_id where f.invoice_id is null or d.invoice_id is null)::integer as differences;

-- 3) Which ones, to look at (no NIDs).  No rows = nothing was changed after approval.
select s.full_name, i.invoice_number, i.entry_date, r -> 'fields' as changed, r -> 'sent' ->> 'use_type' as sent_use, r -> 'now' ->> 'use_type' as use_now,
       r -> 'sent' ->> 'cost' as sent_cost, r -> 'now' ->> 'cost' as cost_now
from jsonb_array_elements(private.portal_changed_after_approval()) r
join public.fuel_invoice_records i on i.id = (r ->> 'invoice_id')::uuid
join public.supervisor_settlements st on st.invoice_id = i.id
join public.supervisors s on s.id = st.supervisor_id
order by 1, 3, 2;
