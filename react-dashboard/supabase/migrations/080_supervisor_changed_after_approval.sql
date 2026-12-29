begin;

-- =====================================================================
-- 080  Supervisor portal: approved invoices the office changed afterwards
--      (الفواتير اللي الإدارة عدّلتها بعد الاعتماد)
--
--  An approved submission whose invoice TODAY has another use type, NID or cost than the
--  supervisor sent.  Approval makes the three equal (077), so a difference came later.
--  It compares values: a change that was put back is not listed.
--  Nothing is written, the status stays "approved".
--
--  ADDITIVE: 3 functions.  No table, no function of 077-079 and no invoice is changed; the
--  Edge Functions stay as they are.
--
--  ONE transaction: if anything fails, nothing changes.
--  Needs 077.  Run BEFORE merging the supervisor-changed-after-approval branch.
-- =====================================================================

do $$
begin
  if to_regclass('public.supervisor_settlements') is null or to_regprocedure('private.portal_supervisor(boolean)') is null then
    raise exception 'STOP: 077 is not installed. Nothing was changed.';
  end if;
  if to_regprocedure('private.portal_changed_after_approval(uuid)') is not null then
    raise exception 'STOP: 080 is already installed. Nothing was changed.';
  end if;
end $$;

-- THE rule, the only copy.  p_supervisor empty = every supervisor.
-- original.cost: the invoice's cost when it was sent; approval is refused if it changed since.
create function private.portal_changed_after_approval(p_supervisor uuid default null) returns jsonb
language sql stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('invoice_id', st.invoice_id, 'fields', x.fields,
           'sent', jsonb_build_object('use_type', st.proposed_use_type, 'nid', st.proposed_nid, 'cost', st.original -> 'cost'),
           'now', jsonb_build_object('use_type', nullif(btrim(i.use_type), ''), 'nid', nullif(btrim(i.nid), ''), 'cost', i.cost))
         order by st.invoice_id), '[]'::jsonb)
  from public.supervisor_settlements st
  join public.fuel_invoice_records i on i.id = st.invoice_id
  cross join lateral (select array_remove(array[
    case when btrim(coalesce(i.use_type, '')) <> st.proposed_use_type then 'use_type' end,
    case when private.portal_nid(i.nid) <> st.proposed_nid then 'nid' end,
    case when i.cost is distinct from (st.original ->> 'cost')::numeric then 'cost' end], null) as fields) x
  where st.status = 'approved' and cardinality(x.fields) > 0
    and (p_supervisor is null or st.supervisor_id = p_supervisor)
$$;

-- The signed-in supervisor's own.
create function public.supervisor_portal_changed() returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_supervisor();
begin
  return private.portal_changed_after_approval(v.id);
end;
$$;

create function public.supervisor_admin_changed() returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  perform private.portal_require_admin();
  return private.portal_changed_after_approval();
end;
$$;

revoke all on function private.portal_changed_after_approval(uuid), public.supervisor_portal_changed(), public.supervisor_admin_changed() from public, anon, authenticated, service_role;
grant execute on function public.supervisor_portal_changed(), public.supervisor_admin_changed() to authenticated;

notify pgrst, 'reload schema';

commit;
