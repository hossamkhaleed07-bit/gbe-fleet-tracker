begin;

-- =====================================================================
-- 079  Supervisor portal: each supervisor's fuel total for a month
--      (إجمالي استهلاك المشرف في الشهر)
--
--    * Counts ALL PetroApp fuel invoices on the cards a supervisor held, for the whole
--      calendar month (Riyadh), also those before start_date.  Whose invoice it is: the rule of
--      private.portal_invoice_owners() (077), without its start_date filter.
--    * Split by the Use Type written on the invoice itself: SUP Use, DA Use, none yet ("not
--      completed", so also one that is sent but not approved), anything else ("other").
--    * Answers totals and counts only.  Which invoices a supervisor sees does not change.
--    * A supervisor gets this month or the previous one, his own only.  An admin gets any month.
--
--  ADDITIVE: 3 functions.  No table, no change to 077 or 078, no invoice is touched.
--
--  ONE transaction: if anything fails, nothing changes.
--  Needs 077.  Run BEFORE merging the supervisor-month-total branch.
-- =====================================================================

do $$
begin
  if to_regprocedure('private.portal_invoice_owners()') is null or to_regprocedure('private.portal_supervisor(boolean)') is null then
    raise exception 'STOP: 077 is not installed. Nothing was changed.';
  end if;
  if to_regprocedure('private.portal_month_totals(date, uuid)') is not null then
    raise exception 'STOP: 079 is already installed. Nothing was changed.';
  end if;
end $$;

-- The only place the totals are worked out: one row per supervisor with an invoice in the month
-- of p_month.  The ownership joins are those of private.portal_invoice_owners(), word for word;
-- a test and 079_verify.sql compare the two.
create function private.portal_month_totals(p_month date, p_supervisor uuid default null)
returns table (supervisor_id uuid, invoices integer, total numeric, sup_use numeric, da_use numeric,
               not_completed_invoices integer, not_completed numeric, other_invoices integer, other numeric)
language sql stable
security definer
set search_path = ''
as $$
  select s.id, count(*)::integer, coalesce(sum(i.cost), 0),
         coalesce(sum(i.cost) filter (where x.use = 'SUP Use'), 0),
         coalesce(sum(i.cost) filter (where x.use = 'DA Use'), 0),
         (count(*) filter (where x.use = ''))::integer, coalesce(sum(i.cost) filter (where x.use = ''), 0),
         (count(*) filter (where x.use not in ('', 'SUP Use', 'DA Use')))::integer, coalesce(sum(i.cost) filter (where x.use not in ('', 'SUP Use', 'DA Use')), 0)
  from public.fuel_invoice_records i
  cross join lateral (select private.fuel_card_no(i.internal_number) as internal_no, private.fuel_card_no(i.branch) as branch_no,
                             coalesce(private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch)) as card_no) c
  cross join lateral (select private.portal_user_name_nid(i.user_name) as nid) u
  cross join lateral (select btrim(coalesce(i.use_type, '')) as use) x
  join public.supervisor_cards h on h.card_no = c.card_no and i.entry_date >= h.valid_from and (h.valid_to is null or i.entry_date <= h.valid_to)
  join public.supervisors s on s.id = h.supervisor_id
  where i.data_source = 'PetroApp'
    and i.entry_date >= date_trunc('month', p_month::timestamp)::date
    and i.entry_date < (date_trunc('month', p_month::timestamp) + interval '1 month')::date
    and (c.internal_no <> c.branch_no) is not true      -- two different cards: nobody's
    and (u.nid <> s.nid) is not true                    -- somebody else's NID in User Name
    and (p_supervisor is null or s.id = p_supervisor)
  group by s.id
$$;

-- The signed-in supervisor's own.  He cannot name a month or a supervisor: this month, or the one before.
create function public.supervisor_portal_month(p_previous boolean default false) returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
declare
  v_me     public.supervisors := private.portal_supervisor();
  v_month  date := date_trunc('month', now() at time zone 'Asia/Riyadh') - case when p_previous then interval '1 month' else interval '0' end;
begin
  return (
    select jsonb_build_object('month', v_month, 'invoices', coalesce(t.invoices, 0), 'total', coalesce(t.total, 0),
      'sup_use', coalesce(t.sup_use, 0), 'da_use', coalesce(t.da_use, 0),
      'not_completed_invoices', coalesce(t.not_completed_invoices, 0), 'not_completed', coalesce(t.not_completed, 0),
      'other_invoices', coalesce(t.other_invoices, 0), 'other', coalesce(t.other, 0))
    from (select 1) one left join private.portal_month_totals(v_month, v_me.id) t on true);
end;
$$;

-- Admins: one row per supervisor with invoices in the month of p_month (empty = this month, Riyadh).
create function public.supervisor_admin_month(p_month date default null)
returns table (supervisor_id uuid, invoices integer, total numeric, sup_use numeric, da_use numeric,
               not_completed_invoices integer, not_completed numeric, other_invoices integer, other numeric)
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  perform private.portal_require_admin();
  return query select * from private.portal_month_totals(coalesce(p_month, (now() at time zone 'Asia/Riyadh')::date));
end;
$$;

revoke all on function private.portal_month_totals(date, uuid),
  public.supervisor_portal_month(boolean), public.supervisor_admin_month(date) from public, anon, authenticated, service_role;
grant execute on function public.supervisor_portal_month(boolean), public.supervisor_admin_month(date) to authenticated;

notify pgrst, 'reload schema';

commit;
