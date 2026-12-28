begin;

-- =====================================================================
-- 078  Supervisor portal: a driver's name, and every supervisor-card invoice for the admin
--      (اسم السواق للمشرف، وكل فواتير بطاقات المشرفين للـadmin)
--
--  Replaces 077's rule "no name of any driver is ever returned" with this one:
--    * a signed-in, active supervisor may see the directory name of ONE exact 10-digit NID per
--      call, on his own invoice that he can still send, or of the NID he already sent on it;
--    * at most name_lookups_per_day different typed NIDs in 24 hours; past that only the name
--      is missing, sending still works;
--    * nothing else about the driver, no list, no search.  077's functions return no name.
--  The admin gets the supervisor-card invoices nobody has sent.  To look at only: approve,
--  return and close need a submission.
--
--  ADDITIVE: 3 functions, 1 table, 1 column of supervisor_portal_settings.  No function of 077
--  is changed, no invoice or submission is touched, the Edge Functions stay as they are.
--
--  ONE transaction: if anything fails, nothing changes.
--  Needs 077.  Run BEFORE merging the supervisor-names-and-list branch.
-- =====================================================================

do $$
begin
  if to_regclass('public.supervisor_settlements') is null or to_regprocedure('private.portal_invoice_owners()') is null then
    raise exception 'STOP: 077 is not installed. Nothing was changed.';
  end if;
  if to_regclass('public.supervisor_name_lookups') is not null then
    raise exception 'STOP: 078 is already installed. Nothing was changed.';
  end if;
  if not exists (select 1 from pg_attribute where attrelid = 'public.fuel_invoice_da_directory'::regclass and attname = 'english_name' and not attisdropped) then
    raise exception 'STOP: fuel_invoice_da_directory has no column english_name. Nothing was changed.';
  end if;
end $$;

-- different NIDs a supervisor may look up in 24 hours
alter table public.supervisor_portal_settings
  add column name_lookups_per_day integer not null default 40 check (name_lookups_per_day >= 0);

-- the NIDs each supervisor looked up in the last 24 hours: only to count them
create table public.supervisor_name_lookups (
  supervisor_id  uuid not null references public.supervisors (id),
  nid            text not null check (nid ~ '^[0-9]{10}$'),
  at             timestamptz not null default now(),
  primary key (supervisor_id, nid)
);
alter table public.supervisor_name_lookups enable row level security;
revoke all on public.supervisor_name_lookups from public, anon, authenticated, service_role;

-- private.portal_invoice_owners() of 077 for ONE invoice: that one reads every invoice, too slow
-- for a lookup while typing.  Same rule, word for word; a test compares the two on every case.
create function private.portal_invoice_holder(p_invoice uuid) returns uuid
language sql stable
security definer
set search_path = ''
as $$
  select case when c.internal_no <> c.branch_no or u.nid <> s.nid then null else s.id end
  from public.fuel_invoice_records i
  cross join lateral (select private.fuel_card_no(i.internal_number) as internal_no, private.fuel_card_no(i.branch) as branch_no,
                             coalesce(private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch)) as card_no) c
  cross join lateral (select private.portal_user_name_nid(i.user_name) as nid) u
  join public.supervisor_cards h on h.card_no = c.card_no and i.entry_date >= h.valid_from and (h.valid_to is null or i.entry_date <= h.valid_to)
  join public.supervisors s on s.id = h.supervisor_id
  where i.id = p_invoice and i.data_source = 'PetroApp'
    and i.entry_date >= (select x.start_date from public.supervisor_portal_settings x)
$$;

-- { state: found, name } | { state: no_name } | { state: missing } | { state: limited }
--   p_nid given: an NID he typed, on his own invoice that he can still send.  Counted.
--   p_nid empty: the NID he already sent on this invoice.  He cannot choose it, so not counted.
create function public.supervisor_portal_driver_name(p_invoice uuid, p_nid text default null) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    public.supervisors := private.portal_supervisor();
  v_st    public.supervisor_settlements;
  v_inv   public.fuel_invoice_records;
  v_nid   text;
  v_name  text;
begin
  select * into v_st from public.supervisor_settlements where invoice_id = p_invoice;
  if v_st.id is not null and v_st.supervisor_id <> v_me.id then
    raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
  end if;

  if p_nid is null then
    if v_st.id is null or v_st.proposed_use_type <> 'DA Use' then
      raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
    end if;
    v_nid := v_st.proposed_nid;
  else
    select * into v_inv from public.fuel_invoice_records where id = p_invoice;
    if v_inv.id is null or private.portal_office_done(v_inv)
       or (v_st.id is not null and v_st.status <> 'returned')
       or (v_st.id is null and private.portal_invoice_holder(p_invoice) is distinct from v_me.id) then
      raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
    end if;
    v_nid := private.portal_nid(p_nid);
    if length(v_nid) <> 10 then
      raise exception 'SUP_PORTAL_NID_INVALID';
    end if;
    perform 1 from public.supervisors s where s.id = v_me.id for update;      -- parallel calls are counted one by one
    delete from public.supervisor_name_lookups where at < now() - interval '24 hours';
    if not exists (select 1 from public.supervisor_name_lookups l where l.supervisor_id = v_me.id and l.nid = v_nid) then
      if (select count(*) from public.supervisor_name_lookups l where l.supervisor_id = v_me.id)
         >= (select x.name_lookups_per_day from public.supervisor_portal_settings x) then
        return jsonb_build_object('state', 'limited');      -- not an error: an error would undo the count
      end if;
      insert into public.supervisor_name_lookups (supervisor_id, nid) values (v_me.id, v_nid);
    end if;
  end if;

  select btrim(coalesce(d.english_name, '')) into v_name from public.fuel_invoice_da_directory d where d.national_id = v_nid;
  if v_name is null then
    return jsonb_build_object('state', 'missing');
  elsif v_name = '' then
    return jsonb_build_object('state', 'no_name');
  end if;
  return jsonb_build_object('state', 'found', 'name', v_name);
end;
$$;

-- Supervisor-card invoices from the start date that no supervisor sent.
-- One array in one answer: a paged answer would work the whole list out again for every page.
-- state: not_sent (its holder sees it) | hidden (no supervisor sees it; problem says why) | office
create function public.supervisor_admin_unsent()
returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  perform private.portal_require_admin();
  return (
  select coalesce(jsonb_agg(jsonb_build_object(
           'invoice_id', i.id, 'state', x.state, 'problem', case when x.state = 'hidden' then o.problem end,
           'supervisor_id', s.id, 'supervisor_name', s.full_name, 'supervisor_active', s.is_active,
           'card', 'GBE-CRD-' || o.card_no, 'invoice', private.portal_snapshot(i),
           'driver_name', coalesce(nullif(btrim(d.english_name), ''), nullif(nullif(btrim(i.da_name), ''), 'N/A')))
         order by i.entry_date, i.id), '[]'::jsonb)
  from private.portal_invoice_owners() o
  join public.fuel_invoice_records i on i.id = o.invoice_id
  -- named only when the holder is certain
  left join public.supervisors s on s.id = o.holder_id and (o.problem is null or o.problem = 'other_nid')
  left join public.fuel_invoice_da_directory d on d.national_id = private.portal_nid(i.nid)
  cross join lateral (select case when private.portal_office_done(i) then 'office' when o.problem is null then 'not_sent' else 'hidden' end as state) x
  where not exists (select 1 from public.supervisor_settlements st where st.invoice_id = i.id)
    -- a supervisor's invoice: the rule of supervisor_admin_exceptions (077)
    and (o.problem is null or i.card_type ilike '%superv%' or i.user_name ~* '^\s*SUP\s*-'
         or exists (select 1 from public.supervisor_cards c
                    where c.card_no in (private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch)))));
end;
$$;

revoke all on function private.portal_invoice_holder(uuid), public.supervisor_portal_driver_name(uuid, text), public.supervisor_admin_unsent() from public, anon, authenticated, service_role;
grant execute on function public.supervisor_portal_driver_name(uuid, text), public.supervisor_admin_unsent() to authenticated;

notify pgrst, 'reload schema';

commit;
