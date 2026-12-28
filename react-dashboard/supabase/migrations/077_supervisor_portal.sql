begin;

-- =====================================================================
-- 077  Supervisor Settlements portal: the database half
--      (بوابة تسوية فواتير المشرفين)
--
--  A supervisor signs in to a separate portal, sees the PetroApp invoices of the card he
--  holds, and proposes a Use Type and an NID.  An admin approves; only then is the invoice
--  written.
--
--  Rules (decisions of 28 Dec 2026):
--    * two use types only: DA Use and SUP Use.  Any other value is refused here, by the
--      functions and by a check on the table.
--    * SUP Use: the NID is always the supervisor's own, whatever the browser sends.
--    * DA Use: an NID of 10 digits is required.  One that is not in
--      fuel_invoice_da_directory gives a warning (no name is ever returned); the
--      supervisor may send it anyway and the admin sees a flag.
--    * approval always writes Status = Being Processed.
--    * company-vehicle fuel does not go through the portal: an admin completes the invoice
--      on the Invoices page, and closes the submission if one is waiting.
--    * supervisor_cards alone decides who sees an invoice: the card (internal_number,
--      otherwise branch) held on entry_date.  Hidden, and listed for the admin: the two
--      columns name different cards; the NID in user_name is not the holder's; no holder.
--    * invoices dated before supervisor_portal_settings.start_date are never shown.
--
--  New objects only (ADDITIVE): 7 tables, their functions, and one blocking policy
--  ("portal accounts read nothing") on each table that any signed-in account can read
--  (stations, vehicles).  No existing function is changed and no invoice is touched.
--
--  Supervisor accounts carry app_metadata.role = 'portal_supervisor', a role no other
--  policy or helper knows.
--
--  ONE transaction: if anything fails, nothing changes.
--  Needs 044, 053, 066, 071.  Must run BEFORE 074 (see the guard).
--  Run BEFORE merging the supervisor-portal-077 branch.
-- =====================================================================

do $$
declare v_missing text;
begin
  if to_regclass('public.supervisors') is not null or to_regclass('public.supervisor_cards') is not null
     or to_regclass('public.supervisor_settlements') is not null then
    raise exception 'STOP: 077 is already installed (or a table with one of its names exists). Nothing was changed.';
  end if;
  if to_regclass('public.fuel_invoice_records') is null or to_regclass('public.fuel_invoice_da_directory') is null then
    raise exception 'STOP: fuel_invoice_records or fuel_invoice_da_directory not found. Nothing was changed.';
  end if;
  if to_regclass('public.fuel_invoice_status_history') is null then
    raise exception 'STOP: 066 (invoice status history) is not installed. Nothing was changed.';
  end if;
  if to_regclass('public.petroapp_settlement_batch_invoices') is null then
    raise exception 'STOP: 071 (settlement sheet) is not installed. Nothing was changed.';
  end if;
  if to_regprocedure('private.is_admin()') is null or to_regprocedure('private.app_role()') is null then
    raise exception 'STOP: private.is_admin / private.app_role not found. Nothing was changed.';
  end if;
  if to_regclass('public.profiles') is not null then
    raise exception 'STOP: 074 is installed (public.profiles exists). Its new-account trigger must skip portal accounts first. Nothing was changed.';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'STOP: role service_role not found. Nothing was changed.';
  end if;
  if to_regclass('auth.sessions') is null or not has_table_privilege(current_user, 'auth.sessions', 'select') then
    raise exception 'STOP: % cannot read auth.sessions, so an ended session could not be refused. Nothing was changed.', current_user;
  end if;
  select string_agg(c, ', ') into v_missing
  from unnest(array['id', 'data_source', 'invoice_number', 'internal_number', 'fuel_type', 'cost', 'amount', 'vat', 'user_name',
                    'entry_date', 'card_type', 'status', 'use_type', 'branch', 'nid', 'deduction_code', 'updated_at', 'updated_by']) c
  where not exists (select 1 from pg_attribute a where a.attrelid = 'public.fuel_invoice_records'::regclass and a.attname = c and not a.attisdropped);
  if v_missing is not null then
    raise exception 'STOP: fuel_invoice_records has no column %. Nothing was changed.', v_missing;
  end if;
  -- A policy closes nothing on a table whose row level security is off, or behind a view that
  -- runs as its owner: a portal account would read it.
  select string_agg(c.relname, ', ' order by c.relname) into v_missing
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and has_table_privilege('authenticated', c.oid, 'select')
    and ((c.relkind in ('r', 'p') and not c.relrowsecurity)
         or c.relkind = 'm'
         or (c.relkind = 'v' and not coalesce(c.reloptions::text[] && array['security_invoker=true', 'security_invoker=on', 'security_invoker=1'], false)));
  if v_missing is not null then
    raise exception 'STOP: any signed-in account can read % (no row level security, or a view that runs as its owner). Nothing was changed.', v_missing;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) Small helpers
-- ---------------------------------------------------------------------

-- GBE-CRD-<n> -> n, whatever the spaces, dashes, case and hidden marks; PetroApp's
-- "G B E-2" is card 2.  Anything else -> null.  Same rule as isSupervisorCard() in
-- src/lib/invoiceProject.js (nameKey); supervisor-portal.test.js runs both on one list.
create function private.fuel_card_no(p_value text) returns integer
language sql immutable
set search_path = ''
as $$
  select case when k = 'gbe2' then 2
              when k ~ '^gbecrd[1-9][0-9]{0,8}$' then substring(k from '[0-9]+$')::integer end
  from (select regexp_replace(lower(coalesce(p_value, '')),
                 '[\s!-/:-@\[-`{-~\u00A0\u00AD\u061C\u1680\u180E\u2000-\u206F\u3000\uFEFF]', '', 'g') as k) x
$$;

-- Digits only; Arabic-Indic and Persian digits become 0-9.
create function private.portal_nid(p_value text) returns text
language sql immutable
set search_path = ''
as $$
  select regexp_replace(translate(coalesce(p_value, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g')
$$;

-- "SUP - Name - 2412345678" -> 2412345678: the last number of User Name, when it has
-- exactly 10 digits.  A last number of another length is returned as it is, so it never
-- equals a holder's NID (the invoice is then listed for the admin, not silently shown).
create function private.portal_user_name_nid(p_user_name text) returns text
language sql immutable
set search_path = ''
as $$
  select substring(translate(coalesce(p_user_name, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789') from '([0-9]{6,})[^0-9]*$')
$$;

create function private.is_portal_supervisor() returns boolean
language sql stable
set search_path = ''
as $$ select private.app_role() = 'portal_supervisor' $$;

create function private.portal_append_only() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'SUP_PORTAL_APPEND_ONLY' using hint = 'This log cannot be changed or deleted.';
end;
$$;

create function private.portal_require_admin() returns void
language plpgsql stable
set search_path = ''
as $$
begin
  if not coalesce(private.is_admin(), false) then
    raise exception 'SUP_PORTAL_ADMIN_ONLY' using errcode = '42501';
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- 2) Tables
-- ---------------------------------------------------------------------

create table public.supervisors (
  id                    uuid primary key default gen_random_uuid(),
  full_name             text not null check (btrim(full_name) <> ''),
  nid                   text not null unique check (nid ~ '^[0-9]{10}$'),
  user_id               uuid unique,                      -- auth.users.id, once the account exists
  is_active             boolean not null default false,
  must_change_password  boolean not null default true,
  password_set_at       timestamptz,
  created_at            timestamptz not null default now(),
  created_by_email      text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  updated_at            timestamptz not null default now(),
  updated_by_email      text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  check (not is_active or user_id is not null)
);

create table public.supervisor_cards (
  id                uuid primary key default gen_random_uuid(),
  supervisor_id     uuid not null references public.supervisors (id),
  card_no           integer not null check (card_no > 0),
  valid_from        date not null,
  valid_to          date,                                 -- empty = still held
  created_at        timestamptz not null default now(),
  created_by_email  text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  updated_at        timestamptz not null default now(),
  updated_by_email  text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  check (valid_to is null or valid_to >= valid_from),
  -- one holder per card per day
  constraint supervisor_cards_one_holder exclude using gist
    (int4range(card_no, card_no, '[]') with &&, daterange(valid_from, valid_to, '[]') with &&)
);
create index supervisor_cards_supervisor on public.supervisor_cards (supervisor_id);

create table public.supervisor_settlements (
  id                    uuid primary key default gen_random_uuid(),
  invoice_id            uuid not null unique,             -- no foreign key: the record outlives a deleted invoice
  supervisor_id         uuid not null references public.supervisors (id),
  card_no               integer not null,
  status                text not null check (status in ('submitted', 'returned', 'resubmitted', 'approved', 'closed')),
  version               integer not null default 1,
  proposed_use_type     text not null check (proposed_use_type in ('DA Use', 'SUP Use')),
  proposed_nid          text not null check (proposed_nid ~ '^[0-9]{10}$'),
  supervisor_note       text,
  nid_warning_accepted  boolean not null default false,
  original              jsonb not null,                   -- the invoice when it was last submitted
  admin_note            text,
  approved_status       text check (approved_status = 'Being Processed'),
  submitted_at          timestamptz not null default now(),
  reviewed_at           timestamptz,
  reviewed_by           uuid,
  reviewed_by_email     text,
  check ((status = 'approved') = (approved_status is not null))
);
create index supervisor_settlements_supervisor on public.supervisor_settlements (supervisor_id);
create index supervisor_settlements_status on public.supervisor_settlements (status);

create table public.supervisor_settlement_history (
  id                    bigint generated always as identity primary key,
  settlement_id         uuid not null,
  invoice_id            uuid not null,
  action                text not null check (action in ('submitted', 'resubmitted', 'returned', 'approved', 'closed')),
  version               integer not null,
  proposed_use_type     text,
  proposed_nid          text,
  nid_warning_accepted  boolean,
  note                  text,
  invoice_before        jsonb,
  invoice_after         jsonb,
  by_supervisor         boolean not null,
  at                    timestamptz not null default now(),
  by_user               uuid default auth.uid(),
  by_email              text                              -- admins only; a supervisor's address is internal
);
create index supervisor_settlement_history_invoice on public.supervisor_settlement_history (invoice_id, id);

create table public.supervisor_account_log (
  id             bigint generated always as identity primary key,
  supervisor_id  uuid not null,
  action         text not null,
  details        jsonb,
  at             timestamptz not null default now(),
  by_user        uuid default auth.uid(),
  by_email       text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user)
);
create index supervisor_account_log_supervisor on public.supervisor_account_log (supervisor_id, id);

create table public.supervisor_portal_settings (
  id          boolean primary key default true check (id),
  start_date  date not null
);
insert into public.supervisor_portal_settings (start_date) values (date '2026-12-29');

create table public.supervisor_login_attempts (
  nid            text primary key,
  failed         integer not null,
  window_start   timestamptz not null,
  locked_until   timestamptz,
  last_at        timestamptz not null
);

create trigger supervisor_settlement_history_append_only before update or delete on public.supervisor_settlement_history
  for each row execute function private.portal_append_only();
create trigger supervisor_settlement_history_no_truncate before truncate on public.supervisor_settlement_history
  for each statement execute function private.portal_append_only();
create trigger supervisor_account_log_append_only before update or delete on public.supervisor_account_log
  for each row execute function private.portal_append_only();
create trigger supervisor_account_log_no_truncate before truncate on public.supervisor_account_log
  for each statement execute function private.portal_append_only();


-- ---------------------------------------------------------------------
-- 3) Access to the tables: admins read; nobody writes directly
--    (Supabase gives authenticated and service_role everything on a new table: taken away.)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['supervisors', 'supervisor_cards', 'supervisor_settlements', 'supervisor_settlement_history',
                           'supervisor_account_log', 'supervisor_portal_settings', 'supervisor_login_attempts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    if t <> 'supervisor_login_attempts' then
      execute format('grant select on public.%I to authenticated', t);
      execute format('create policy "supervisor portal: admin reads" on public.%I for select to authenticated using (private.is_admin())', t);
    end if;
  end loop;
end $$;

-- A portal account is "authenticated", so it could read every table whose policy is open to
-- any signed-in account.  A restrictive policy closes them to that role only.
do $$
declare t text;
begin
  for t in
    select distinct p.tablename from pg_policies p
    where p.schemaname = 'public'
      and (p.tablename in ('stations', 'vehicles')
           or (p.permissive = 'PERMISSIVE' and p.roles && array['authenticated', 'public']::name[]
               and coalesce(p.qual, p.with_check, '') !~ 'private\.|app_metadata'))
  loop
    execute format('create policy "supervisor portal: accounts blocked" on public.%I as restrictive for all to authenticated
                    using (not private.is_portal_supervisor()) with check (not private.is_portal_supervisor())', t);
  end loop;
end $$;


-- ---------------------------------------------------------------------
-- 4) Who is calling, whose invoice it is
-- ---------------------------------------------------------------------

-- The supervisor of this request: an active account whose session still exists.  A token
-- lives up to an hour after its session was ended (password reset); this refuses it at once.
create function private.portal_supervisor(p_before_password_change boolean default false) returns public.supervisors
language plpgsql stable
security definer
set search_path = ''
as $$
declare v public.supervisors;
begin
  if private.is_portal_supervisor() then
    select s.* into v from public.supervisors s
    where s.user_id = auth.uid() and s.is_active
      and exists (select 1 from auth.sessions x
                  where x.id::text = auth.jwt() ->> 'session_id' and x.user_id = s.user_id);
  end if;
  if v.id is null then
    raise exception 'SUP_PORTAL_NO_ACCESS' using errcode = '42501';
  end if;
  if v.must_change_password and not p_before_password_change then
    raise exception 'SUP_PORTAL_PASSWORD_CHANGE_REQUIRED' using errcode = '42501';
  end if;
  return v;
end;
$$;

-- The office has finished with it: nothing for a supervisor to do.
create function private.portal_office_done(p public.fuel_invoice_records) returns boolean
language sql stable
security definer
set search_path = ''
as $$
  select btrim(coalesce(p.status, '')) in ('Added', 'Not Required')
      or nullif(btrim(p.deduction_code), '') is not null
      or exists (select 1 from public.petroapp_settlement_batch_invoices b where b.invoice_id = p.id)
      -- completed on the Invoices page, company-vehicle fuel included
      or btrim(coalesce(p.use_type, '')) not in ('', 'DA Use', 'SUP Use')
      or (btrim(coalesce(p.status, '')) = 'Being Processed' and btrim(coalesce(p.use_type, '')) <> '' and btrim(coalesce(p.nid, '')) <> '')
$$;

-- THE ownership rule, the only copy: every PetroApp invoice from the start date, its card,
-- the holder on its date, and why nobody may see it (problem is null = the holder sees it).
create function private.portal_invoice_owners()
returns table (invoice_id uuid, card_no integer, holder_id uuid, user_name_nid text, problem text)
language sql stable
security definer
set search_path = ''
as $$
  select i.id, c.card_no, s.id, u.nid,
         case when c.internal_no <> c.branch_no then 'two_cards'
              when c.card_no is null then 'no_card'
              when s.id is null then 'no_holder'
              when u.nid <> s.nid then 'other_nid' end
  from public.fuel_invoice_records i
  cross join lateral (select private.fuel_card_no(i.internal_number) as internal_no, private.fuel_card_no(i.branch) as branch_no,
                             coalesce(private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch)) as card_no) c
  cross join lateral (select private.portal_user_name_nid(i.user_name) as nid) u
  left join public.supervisor_cards h on h.card_no = c.card_no and i.entry_date >= h.valid_from and (h.valid_to is null or i.entry_date <= h.valid_to)
  left join public.supervisors s on s.id = h.supervisor_id
  where i.data_source = 'PetroApp'
    and i.entry_date >= (select x.start_date from public.supervisor_portal_settings x)
$$;

-- The invoice fields a submission depends on.  Not here on purpose: da_name (072 rewrites it),
-- remarks, row_color, batch, sort_order, updated_at.
create function private.portal_snapshot(p public.fuel_invoice_records) returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'data_source', p.data_source, 'invoice_number', p.invoice_number, 'internal_number', p.internal_number, 'branch', p.branch,
    'entry_date', p.entry_date, 'cost', p.cost, 'amount', p.amount, 'vat', p.vat, 'fuel_type', p.fuel_type, 'card_type', p.card_type,
    'user_name', p.user_name, 'status', p.status, 'use_type', p.use_type, 'nid', p.nid, 'deduction_code', p.deduction_code)
$$;

create function private.portal_changed_fields(p_before jsonb, p_now jsonb) returns text[]
language sql immutable
set search_path = ''
as $$
  select coalesce(array_agg(k order by k), '{}') from jsonb_object_keys(p_before) k where p_before -> k is distinct from p_now -> k
$$;


-- ---------------------------------------------------------------------
-- 5) The supervisor's functions.  No name of any driver is ever returned.
-- ---------------------------------------------------------------------

create function public.supervisor_portal_me() returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_supervisor(true);
begin
  return jsonb_build_object('full_name', v.full_name, 'nid', v.nid, 'must_change_password', v.must_change_password,
    'use_types', jsonb_build_array('DA Use', 'SUP Use'),
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('card', 'GBE-CRD-' || c.card_no, 'from', c.valid_from, 'to', c.valid_to)
                                        order by c.card_no, c.valid_from), '[]'::jsonb)
              from public.supervisor_cards c where c.supervisor_id = v.id));
end;
$$;

-- state: to_complete | office | submitted | resubmitted | returned | approved | closed
create function public.supervisor_portal_invoices(p_from date default null, p_to date default null, p_state text default null)
returns table (invoice_id uuid, invoice_number text, card text, fuel_type text, cost numeric, amount numeric, vat numeric,
               entry_date date, card_type text, state text, version integer, use_type text, nid text, note text, admin_note text,
               submitted_at timestamptz, reviewed_at timestamptz)
language plpgsql stable
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_supervisor();
begin
  return query
  select r.* from (
    select i.id, i.invoice_number, 'GBE-CRD-' || coalesce(st.card_no, o.card_no), i.fuel_type, i.cost, i.amount, i.vat,
           i.entry_date, i.card_type,
           coalesce(st.status, case when private.portal_office_done(i) then 'office' else 'to_complete' end) as state,
           coalesce(st.version, 0), st.proposed_use_type, st.proposed_nid, st.supervisor_note, st.admin_note, st.submitted_at, st.reviewed_at
    from private.portal_invoice_owners() o
    join public.fuel_invoice_records i on i.id = o.invoice_id
    left join public.supervisor_settlements st on st.invoice_id = i.id
    -- after the first submission the supervisor on the settlement decides, not the card
    where case when st.id is not null then st.supervisor_id = v.id else o.holder_id = v.id and o.problem is null end
      and (p_from is null or i.entry_date >= p_from) and (p_to is null or i.entry_date <= p_to)
  ) r
  where p_state is null or r.state = p_state
  order by r.entry_date desc, r.invoice_number;
end;
$$;

-- First submission (p_version empty or 0) and resubmission of a returned one (its version).
-- Returns { saved: true, status, version }, or, with nothing saved,
--         { saved: false, warning: 'NID_NOT_IN_DIRECTORY' } until p_accept_unknown_nid.
create function public.supervisor_portal_submit(
  p_invoice uuid, p_use_type text, p_nid text default null, p_note text default null, p_version integer default null,
  p_accept_unknown_nid boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me       public.supervisors := private.portal_supervisor();
  v_st       public.supervisor_settlements;
  v_inv      public.fuel_invoice_records;
  v_use      text := btrim(coalesce(p_use_type, ''));
  v_nid      text;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_card     integer;
  v_unknown  boolean := false;
begin
  -- whose is it?  The same answer for "not yours" and "does not exist".
  select * into v_st from public.supervisor_settlements where invoice_id = p_invoice for update;
  if v_st.id is not null then
    if v_st.supervisor_id <> v_me.id then
      raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
    end if;
  else
    select o.card_no into v_card from private.portal_invoice_owners() o
    where o.invoice_id = p_invoice and o.holder_id = v_me.id and o.problem is null;
    if v_card is null then
      raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
    end if;
  end if;

  if v_st.id is not null then
    if v_st.status in ('approved', 'closed') then
      raise exception 'SUP_PORTAL_FINISHED';
    elsif v_st.status <> 'returned' then
      raise exception 'SUP_PORTAL_ALREADY_SUBMITTED';
    elsif p_version is distinct from v_st.version then
      raise exception 'SUP_PORTAL_CHANGED_RELOAD';
    end if;
  elsif coalesce(p_version, 0) <> 0 then
    raise exception 'SUP_PORTAL_CHANGED_RELOAD';
  end if;

  if v_use not in ('DA Use', 'SUP Use') then
    raise exception 'SUP_PORTAL_USE_TYPE_NOT_ALLOWED';
  end if;
  if length(v_note) > 1000 then
    raise exception 'SUP_PORTAL_NOTE_TOO_LONG';
  end if;

  select * into v_inv from public.fuel_invoice_records where id = p_invoice for update;
  if v_inv.id is null then
    raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
  end if;
  if private.portal_office_done(v_inv) then
    raise exception 'SUP_PORTAL_DONE_BY_OFFICE';
  end if;

  if v_use = 'SUP Use' then
    v_nid := v_me.nid;                       -- always his own; p_nid is not read
  else
    v_nid := private.portal_nid(p_nid);
    if length(v_nid) <> 10 then
      raise exception 'SUP_PORTAL_NID_INVALID';
    end if;
    -- the lookup of the trigger that fills DA Name (054)
    v_unknown := not exists (select 1 from public.fuel_invoice_da_directory d where d.national_id = v_nid);
    if v_unknown and not coalesce(p_accept_unknown_nid, false) then
      return jsonb_build_object('saved', false, 'warning', 'NID_NOT_IN_DIRECTORY');
    end if;
  end if;

  if v_st.id is null then
    insert into public.supervisor_settlements
      (invoice_id, supervisor_id, card_no, status, proposed_use_type, proposed_nid, supervisor_note, nid_warning_accepted, original)
    values (p_invoice, v_me.id, v_card, 'submitted', v_use, v_nid, v_note, v_unknown, private.portal_snapshot(v_inv))
    on conflict (invoice_id) do nothing
    returning * into v_st;
    if v_st.id is null then
      raise exception 'SUP_PORTAL_ALREADY_SUBMITTED';
    end if;
  else
    update public.supervisor_settlements
       set status = 'resubmitted', version = version + 1, proposed_use_type = v_use, proposed_nid = v_nid, supervisor_note = v_note,
           nid_warning_accepted = v_unknown, original = private.portal_snapshot(v_inv), submitted_at = now()
     where id = v_st.id
    returning * into v_st;
  end if;

  insert into public.supervisor_settlement_history
    (settlement_id, invoice_id, action, version, proposed_use_type, proposed_nid, nid_warning_accepted, note, invoice_before, by_supervisor)
  values (v_st.id, p_invoice, v_st.status, v_st.version, v_use, v_nid, v_unknown, v_note, v_st.original, true);

  return jsonb_build_object('saved', true, 'status', v_st.status, 'version', v_st.version);
end;
$$;

create function public.supervisor_portal_history(p_invoice uuid)
returns table (action text, version integer, use_type text, nid text, note text, at timestamptz, by_supervisor boolean)
language plpgsql stable
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_supervisor();
begin
  if not exists (select 1 from public.supervisor_settlements st where st.invoice_id = p_invoice and st.supervisor_id = v.id) then
    raise exception 'SUP_PORTAL_INVOICE_NOT_FOUND';
  end if;
  return query
  select h.action, h.version, h.proposed_use_type, h.proposed_nid, h.note, h.at, h.by_supervisor
  from public.supervisor_settlement_history h where h.invoice_id = p_invoice order by h.id;
end;
$$;


-- ---------------------------------------------------------------------
-- 6) The admin's functions: review, approve, return, close
-- ---------------------------------------------------------------------

-- flags: own_nid (DA Use with the supervisor's own NID), warning_accepted, user_name_no_nid,
--        user_name_other_nid, invoice_changed, invoice_deleted
create function public.supervisor_admin_review(p_status text default null)
returns table (settlement_id uuid, invoice_id uuid, status text, version integer, supervisor_id uuid, supervisor_name text, supervisor_nid text,
               card text, invoice jsonb, original jsonb, changed_fields text[], proposed_use_type text, proposed_nid text,
               directory_state text, directory_name text, flags text[], supervisor_note text, admin_note text,
               submitted_at timestamptz, reviewed_at timestamptz, reviewed_by_email text)
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  perform private.portal_require_admin();
  return query
  select st.id, st.invoice_id, st.status, st.version, s.id, s.full_name, s.nid, 'GBE-CRD-' || st.card_no,
         case when i.id is not null then private.portal_snapshot(i) end, st.original, ch.fields, st.proposed_use_type, st.proposed_nid,
         case when d.national_id is null then 'missing' when nullif(btrim(d.english_name), '') is null then 'no_name' else 'found' end,
         nullif(btrim(d.english_name), ''),
         array_remove(array[
           case when st.proposed_use_type = 'DA Use' and st.proposed_nid = s.nid then 'own_nid' end,
           case when st.nid_warning_accepted then 'warning_accepted' end,
           case when i.id is not null and u.nid is null then 'user_name_no_nid' end,
           case when u.nid <> s.nid then 'user_name_other_nid' end,
           case when cardinality(ch.fields) > 0 then 'invoice_changed' end,
           case when i.id is null then 'invoice_deleted' end], null),
         st.supervisor_note, st.admin_note, st.submitted_at, st.reviewed_at, st.reviewed_by_email
  from public.supervisor_settlements st
  join public.supervisors s on s.id = st.supervisor_id
  left join public.fuel_invoice_records i on i.id = st.invoice_id
  left join public.fuel_invoice_da_directory d on d.national_id = st.proposed_nid
  cross join lateral (select private.portal_user_name_nid(i.user_name) as nid) u
  cross join lateral (select case when i.id is not null and st.status in ('submitted', 'resubmitted')
                                  then private.portal_changed_fields(st.original, private.portal_snapshot(i)) else '{}'::text[] end as fields) ch
  where p_status is null or st.status = p_status
  order by st.submitted_at, st.id;
end;
$$;

-- The settlement an admin is acting on, locked, exactly as he saw it.
create function private.portal_lock_settlement(p_settlement uuid, p_version integer, p_from text[]) returns public.supervisor_settlements
language plpgsql
security definer
set search_path = ''
as $$
declare v public.supervisor_settlements;
begin
  perform private.portal_require_admin();
  select * into v from public.supervisor_settlements where id = p_settlement for update;
  if v.id is null then
    raise exception 'SUP_PORTAL_SETTLEMENT_NOT_FOUND';
  end if;
  if v.version is distinct from p_version or not (v.status = any (p_from)) then
    raise exception 'SUP_PORTAL_CHANGED_RELOAD' using hint = v.status;
  end if;
  return v;
end;
$$;

create function public.supervisor_admin_approve(p_settlement uuid, p_version integer) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_st      public.supervisor_settlements := private.portal_lock_settlement(p_settlement, p_version, array['submitted', 'resubmitted']);
  v_inv     public.fuel_invoice_records;
  v_before  jsonb;
  v_fields  text[];
  v_email   text := auth.jwt() ->> 'email';
begin
  select * into v_inv from public.fuel_invoice_records where id = v_st.invoice_id for update;
  if v_inv.id is null then
    raise exception 'SUP_PORTAL_INVOICE_DELETED';
  end if;
  if btrim(coalesce(v_inv.status, '')) = 'Added' or nullif(btrim(v_inv.deduction_code), '') is not null
     or exists (select 1 from public.petroapp_settlement_batch_invoices b where b.invoice_id = v_inv.id) then
    raise exception 'SUP_PORTAL_INVOICE_SETTLED';
  end if;
  v_before := private.portal_snapshot(v_inv);
  v_fields := private.portal_changed_fields(v_st.original, v_before);
  if cardinality(v_fields) > 0 then
    raise exception 'SUP_PORTAL_INVOICE_CHANGED' using hint = array_to_string(v_fields, ', ');
  end if;

  update public.fuel_invoice_records
     set status = 'Being Processed', use_type = v_st.proposed_use_type, nid = v_st.proposed_nid, updated_at = now(), updated_by = v_email
   where id = v_inv.id
  returning * into v_inv;

  update public.supervisor_settlements
     set status = 'approved', version = version + 1, approved_status = 'Being Processed', admin_note = null,
         reviewed_at = now(), reviewed_by = auth.uid(), reviewed_by_email = v_email
   where id = v_st.id
  returning * into v_st;

  insert into public.supervisor_settlement_history
    (settlement_id, invoice_id, action, version, proposed_use_type, proposed_nid, nid_warning_accepted, invoice_before, invoice_after, by_supervisor, by_email)
  values (v_st.id, v_st.invoice_id, 'approved', v_st.version, v_st.proposed_use_type, v_st.proposed_nid, v_st.nid_warning_accepted,
          v_before, private.portal_snapshot(v_inv), false, v_email);
  return jsonb_build_object('status', v_st.status, 'version', v_st.version);
end;
$$;

-- Return and close: a comment is required, the invoice is not touched.
create function private.portal_decide(p_settlement uuid, p_version integer, p_comment text, p_to text, p_from text[]) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_st     public.supervisor_settlements := private.portal_lock_settlement(p_settlement, p_version, p_from);
  v_note   text := nullif(btrim(coalesce(p_comment, '')), '');
  v_email  text := auth.jwt() ->> 'email';
begin
  if v_note is null then
    raise exception 'SUP_PORTAL_COMMENT_REQUIRED';
  end if;
  update public.supervisor_settlements
     set status = p_to, version = version + 1, admin_note = v_note, reviewed_at = now(), reviewed_by = auth.uid(), reviewed_by_email = v_email
   where id = v_st.id
  returning * into v_st;
  insert into public.supervisor_settlement_history
    (settlement_id, invoice_id, action, version, proposed_use_type, proposed_nid, nid_warning_accepted, note, invoice_before, by_supervisor, by_email)
  select v_st.id, v_st.invoice_id, p_to, v_st.version, v_st.proposed_use_type, v_st.proposed_nid, v_st.nid_warning_accepted, v_note,
         (select private.portal_snapshot(i) from public.fuel_invoice_records i where i.id = v_st.invoice_id), false, v_email;
  return jsonb_build_object('status', v_st.status, 'version', v_st.version);
end;
$$;

create function public.supervisor_admin_return(p_settlement uuid, p_version integer, p_comment text) returns jsonb
language sql
security definer
set search_path = ''
as $$ select private.portal_decide(p_settlement, p_version, p_comment, 'returned', array['submitted', 'resubmitted']) $$;

-- Deleted or completed by hand (company-vehicle fuel): final, the invoice stays as it is.
create function public.supervisor_admin_close(p_settlement uuid, p_version integer, p_comment text) returns jsonb
language sql
security definer
set search_path = ''
as $$ select private.portal_decide(p_settlement, p_version, p_comment, 'closed', array['submitted', 'resubmitted', 'returned']) $$;

-- Invoices still to complete that no supervisor can see, and why:
-- two_cards | no_card | no_holder | other_nid.
create function public.supervisor_admin_exceptions()
returns table (invoice_id uuid, invoice_number text, entry_date date, cost numeric, card text, internal_number text, branch text,
               user_name text, problem text, holder_name text)
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  perform private.portal_require_admin();
  return query
  select i.id, i.invoice_number, i.entry_date, i.cost, 'GBE-CRD-' || o.card_no, i.internal_number, i.branch, i.user_name, o.problem, s.full_name
  from private.portal_invoice_owners() o
  join public.fuel_invoice_records i on i.id = o.invoice_id
  left join public.supervisors s on s.id = o.holder_id
  where o.problem is not null
    and not private.portal_office_done(i)
    and not exists (select 1 from public.supervisor_settlements st where st.invoice_id = i.id)
    -- a supervisor's invoice: by Card Type, by User Name, or a card a supervisor has held
    and (i.card_type ilike '%superv%' or i.user_name ~* '^\s*SUP\s*-'
         or exists (select 1 from public.supervisor_cards c
                    where c.card_no in (private.fuel_card_no(i.internal_number), private.fuel_card_no(i.branch))))
  order by i.entry_date, i.invoice_number;
end;
$$;


-- ---------------------------------------------------------------------
-- 7) The admin's functions: supervisors, cards, accounts
-- ---------------------------------------------------------------------

create function private.portal_log(p_supervisor uuid, p_action text, p_details jsonb default null) returns void
language sql
security definer
set search_path = ''
as $$ insert into public.supervisor_account_log (supervisor_id, action, details) values (p_supervisor, p_action, p_details) $$;

create function private.portal_get_supervisor(p_id uuid) returns public.supervisors
language plpgsql
security definer
set search_path = ''
as $$
declare v public.supervisors;
begin
  perform private.portal_require_admin();
  select * into v from public.supervisors where id = p_id for update;
  if v.id is null then
    raise exception 'SUP_PORTAL_SUPERVISOR_NOT_FOUND';
  end if;
  return v;
end;
$$;

-- p_id empty = a new supervisor (no account yet, so not active).
create function public.supervisor_admin_save(p_id uuid, p_full_name text, p_nid text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g')), '');
  v_nid  text := private.portal_nid(p_nid);
  v_old  public.supervisors;
  v_id   uuid;
begin
  perform private.portal_require_admin();
  if v_name is null then
    raise exception 'SUP_PORTAL_NAME_REQUIRED';
  end if;
  if length(v_nid) <> 10 then
    raise exception 'SUP_PORTAL_NID_INVALID';
  end if;
  if exists (select 1 from public.supervisors s where s.nid = v_nid and s.id is distinct from p_id) then
    raise exception 'SUP_PORTAL_NID_USED';
  end if;
  if p_id is null then
    insert into public.supervisors (full_name, nid) values (v_name, v_nid) returning id into v_id;
    perform private.portal_log(v_id, 'created', jsonb_build_object('full_name', v_name, 'nid', v_nid));
  else
    v_old := private.portal_get_supervisor(p_id);
    v_id := v_old.id;
    if v_old.full_name <> v_name or v_old.nid <> v_nid then
      update public.supervisors set full_name = v_name, nid = v_nid, updated_at = now(), updated_by_email = auth.jwt() ->> 'email' where id = v_id;
      perform private.portal_log(v_id, 'edited', jsonb_build_object(
        'old', jsonb_build_object('full_name', v_old.full_name, 'nid', v_old.nid), 'new', jsonb_build_object('full_name', v_name, 'nid', v_nid)));
    end if;
  end if;
  return v_id;
end;
$$;

-- p_id empty = give a card; otherwise correct the dates or the holder of that row, or end it.
create function public.supervisor_admin_set_card(p_id uuid, p_supervisor uuid, p_card_no integer, p_from date, p_to date default null) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old  public.supervisor_cards;
  v_new  public.supervisor_cards;
begin
  perform private.portal_get_supervisor(p_supervisor);
  if p_card_no is null or p_card_no <= 0 then
    raise exception 'SUP_PORTAL_CARD_INVALID';
  end if;
  if p_from is null or p_to < p_from then
    raise exception 'SUP_PORTAL_CARD_DATES_INVALID';
  end if;
  if p_id is null then
    insert into public.supervisor_cards (supervisor_id, card_no, valid_from, valid_to) values (p_supervisor, p_card_no, p_from, p_to)
    returning * into v_new;
  else
    select * into v_old from public.supervisor_cards where id = p_id for update;
    if v_old.id is null then
      raise exception 'SUP_PORTAL_CARD_NOT_FOUND';
    end if;
    update public.supervisor_cards set supervisor_id = p_supervisor, card_no = p_card_no, valid_from = p_from, valid_to = p_to,
           updated_at = now(), updated_by_email = auth.jwt() ->> 'email'
     where id = p_id returning * into v_new;
  end if;
  perform private.portal_log(p_supervisor, case when p_id is null then 'card_given' else 'card_edited' end,
    jsonb_build_object('old', case when v_old.id is not null then to_jsonb(v_old) end, 'new', to_jsonb(v_new)));
  return v_new.id;
exception when exclusion_violation then
  raise exception 'SUP_PORTAL_CARD_TAKEN' using hint = 'GBE-CRD-' || p_card_no;
end;
$$;

-- The card goes to another supervisor from p_from: the current period ends the day before.
create function public.supervisor_admin_move_card(p_card_no integer, p_to_supervisor uuid, p_from date) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.supervisor_cards;
  v_new public.supervisor_cards;
begin
  perform private.portal_get_supervisor(p_to_supervisor);
  select * into v_old from public.supervisor_cards where card_no = p_card_no and valid_to is null for update;
  if v_old.id is null then
    raise exception 'SUP_PORTAL_CARD_NOT_FOUND';
  end if;
  if v_old.supervisor_id = p_to_supervisor then
    raise exception 'SUP_PORTAL_CARD_SAME_HOLDER';
  end if;
  if p_from is null or p_from <= v_old.valid_from then
    raise exception 'SUP_PORTAL_CARD_DATES_INVALID' using hint = v_old.valid_from::text;
  end if;
  update public.supervisor_cards set valid_to = p_from - 1, updated_at = now(), updated_by_email = auth.jwt() ->> 'email' where id = v_old.id;
  insert into public.supervisor_cards (supervisor_id, card_no, valid_from) values (p_to_supervisor, p_card_no, p_from) returning * into v_new;
  perform private.portal_log(v_old.supervisor_id, 'card_moved_away', jsonb_build_object('card_no', p_card_no, 'last_day', p_from - 1, 'to', p_to_supervisor));
  perform private.portal_log(p_to_supervisor, 'card_moved_here', jsonb_build_object('card_no', p_card_no, 'from', p_from, 'from_supervisor', v_old.supervisor_id));
  return v_new.id;
end;
$$;

-- The account (made by the supervisor-accounts Edge Function) belongs to this supervisor.
create function public.supervisor_admin_link_account(p_supervisor uuid, p_user_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_get_supervisor(p_supervisor);
begin
  if p_user_id is null then
    raise exception 'SUP_PORTAL_ACCOUNT_REQUIRED';
  end if;
  if v.user_id is not null or exists (select 1 from public.supervisors s where s.user_id = p_user_id) then
    raise exception 'SUP_PORTAL_ALREADY_LINKED';
  end if;
  update public.supervisors set user_id = p_user_id, is_active = true, must_change_password = true,
         updated_at = now(), updated_by_email = auth.jwt() ->> 'email' where id = v.id;
  perform private.portal_log(v.id, 'account_created');
end;
$$;

-- Step 1 of a password reset, BEFORE the new password is set: from here every data request
-- of the old session is refused.  Also lifts a lock.
create function public.supervisor_admin_mark_reset(p_supervisor uuid) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_get_supervisor(p_supervisor);
begin
  if v.user_id is null then
    raise exception 'SUP_PORTAL_ACCOUNT_REQUIRED';
  end if;
  update public.supervisors set must_change_password = true, updated_at = now(), updated_by_email = auth.jwt() ->> 'email' where id = v.id;
  delete from public.supervisor_login_attempts where nid = v.nid;
  perform private.portal_log(v.id, 'password_reset');
  return v.user_id;
end;
$$;

create function public.supervisor_admin_set_active(p_supervisor uuid, p_active boolean) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare v public.supervisors := private.portal_get_supervisor(p_supervisor);
begin
  if p_active is null or (p_active and v.user_id is null) then
    raise exception 'SUP_PORTAL_ACCOUNT_REQUIRED';
  end if;
  if v.is_active <> p_active then
    update public.supervisors set is_active = p_active, updated_at = now(), updated_by_email = auth.jwt() ->> 'email' where id = v.id;
    perform private.portal_log(v.id, case when p_active then 'activated' else 'deactivated' end);
  end if;
  return v.user_id;
end;
$$;


-- ---------------------------------------------------------------------
-- 8) Sign-in, for the Edge Functions only (service_role)
--    5 tries in 15 minutes lock an NID for 15 minutes.  A try is counted BEFORE the password
--    is checked, so parallel guesses cannot slip through; a success clears the count.
--    An unknown NID is counted and locked the same way.
-- ---------------------------------------------------------------------

create function public.supervisor_login_begin(p_nid text) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nid   text := private.portal_nid(p_nid);
  v_try   public.supervisor_login_attempts;
  v_user  uuid;
begin
  if length(v_nid) <> 10 then
    return jsonb_build_object('allowed', true, 'user_id', null);
  end if;
  delete from public.supervisor_login_attempts where last_at < now() - interval '1 day' and nid <> v_nid;
  insert into public.supervisor_login_attempts (nid, failed, window_start, last_at) values (v_nid, 0, now(), now()) on conflict (nid) do nothing;
  select * into v_try from public.supervisor_login_attempts where nid = v_nid for update;
  if v_try.locked_until > now() then
    return jsonb_build_object('allowed', false, 'locked_until', v_try.locked_until);
  end if;
  if v_try.locked_until is not null or v_try.window_start < now() - interval '15 minutes' then
    v_try.failed := 0;
    v_try.window_start := now();
  end if;
  update public.supervisor_login_attempts
     set failed = v_try.failed + 1, window_start = v_try.window_start, last_at = now(),
         locked_until = case when v_try.failed + 1 >= 5 then now() + interval '15 minutes' end
   where nid = v_nid;
  select s.user_id into v_user from public.supervisors s where s.nid = v_nid and s.is_active;
  return jsonb_build_object('allowed', true, 'user_id', v_user);
end;
$$;

create function public.supervisor_login_done(p_nid text) returns void
language sql
security definer
set search_path = ''
as $$ delete from public.supervisor_login_attempts where nid = private.portal_nid(p_nid) $$;

-- After the supervisor chose his own password.
create function public.supervisor_password_changed(p_user_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  update public.supervisors set must_change_password = false, password_set_at = now() where user_id = p_user_id and is_active returning id into v_id;
  if v_id is null then
    raise exception 'SUP_PORTAL_SUPERVISOR_NOT_FOUND';
  end if;
  insert into public.supervisor_account_log (supervisor_id, action, by_user, by_email) values (v_id, 'password_changed', p_user_id, 'supervisor');
end;
$$;


-- ---------------------------------------------------------------------
-- 9) EXECUTE: taken from everyone, then given back one by one
-- ---------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, n.nspname, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'public' and p.proname ~ '^supervisor_(portal|admin|login|password)_')
       or (n.nspname = 'private' and (p.proname ~ '^portal_' or p.proname in ('fuel_card_no', 'is_portal_supervisor')))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
    if f.nspname = 'public' then
      execute format('grant execute on function %s to %s', f.sig,
        case when f.proname ~ '^supervisor_(portal|admin)_' then 'authenticated' else 'service_role' end);
    elsif f.proname = 'is_portal_supervisor' then
      execute format('grant execute on function %s to authenticated', f.sig);   -- the blocking policies call it
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
