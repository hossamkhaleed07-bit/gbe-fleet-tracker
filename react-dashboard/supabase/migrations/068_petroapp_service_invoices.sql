begin;

-- =====================================================================
-- 068  PetroApp service invoices (فواتير خدمات PetroApp: تغيير زيت وغيره)
--
--  PetroApp takes money from the wallet for two things: FUEL (fuel_invoice_records, as in
--  066) and SERVICES (an oil change, ...), billed as a "Selling Receipt" per vehicle.
--  Until now a service could only be entered as an adjustment.  From 068:
--
--    balance = opening + recharges + adjustments - fuel invoices - service invoices
--
--  New objects (ADDITIVE):
--    petroapp_service_invoices        one row per receipt (receipt number unique), append-only;
--                                     the only change allowed is attaching the PDF once
--    petroapp_service_invoice_lines   its lines (description, qty, before VAT, VAT, total), append-only
--    petroapp_service_invoice_voids   a wrong service invoice is voided with a reason (it then
--                                     stops counting); append-only, one void per invoice
--    petroapp_wallet_entries          + reverses_entry_id, service_invoice_id (nullable): a
--                                     reversing adjustment says which adjustment it cancels
--                                     and which service invoice replaced it.  An adjustment
--                                     can be reversed once.
--    oil_changes (058)                + service_invoice_id (nullable, unique): the service
--                                     invoice of an oil change, for its cost on the Oil page
--    storage bucket                   petroapp-service-invoices (private), the receipt PDFs
--    functions                        petroapp_service_invoice_add (the invoice, its lines, the
--                                     reversing adjustment and the oil change in ONE call),
--                                     petroapp_service_invoice_void, petroapp_service_invoice_attach_pdf,
--                                     petroapp_service_oil_matches (same oil change already there?)
--  Replaced (same signature): petroapp_wallet_summary (spent = fuel + services, with
--  spent_fuel / spent_services) and petroapp_wallet_statement (+ one 'services' row per
--  service invoice).  petroapp_cost_split is NOT changed (no page reads it).
--
--  Access: admin writes (through the functions only), admin and fleet manager read, nobody
--  else.  Recharges are never touched.  Changes no existing row.
--  ONE transaction: if anything fails, nothing changes.
--  Needs 066 (PetroApp wallet) and 058 (oil_changes, vehicles.project).
-- =====================================================================

do $$
begin
  if to_regclass('public.petroapp_wallet_entries') is null then
    raise exception 'STOP: 066 (PetroApp wallet) is not installed.';
  end if;
  if to_regclass('public.petroapp_service_invoices') is not null then
    raise exception 'STOP: 068 is already installed (petroapp_service_invoices exists).';
  end if;
  if to_regclass('public.oil_changes') is null then
    raise exception 'STOP: oil_changes (058) not found.';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'vehicles' and column_name = 'project') then
    raise exception 'STOP: vehicles.project (058) not found.';
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) Tables
-- ---------------------------------------------------------------------

create table public.petroapp_service_invoices (
  id                uuid primary key default gen_random_uuid(),
  provider          text not null default 'PetroApp' check (btrim(provider) <> ''),
  receipt_number    text not null check (btrim(receipt_number) <> ''),
  invoice_date      date not null,
  vehicle_plate     text not null check (btrim(vehicle_plate) <> ''),
  odometer          numeric(12, 1) check (odometer is null or odometer > 0),
  provider_name     text,                         -- the workshop, e.g. بنشر الترا الماسي
  provider_city     text,
  service_type      text not null check (service_type in ('oil_change', 'other')),
  project           text not null check (btrim(project) <> ''),   -- from the vehicle when saved
  card              text,                         -- optional (a receipt names no card)
  subtotal          numeric(14, 3) not null check (subtotal >= 0),
  vat               numeric(14, 3) not null check (vat >= 0),
  total             numeric(14, 3) not null check (total > 0),
  pdf_path          text,                         -- path in the petroapp-service-invoices bucket
  note              text,
  source            text not null default 'manual' check (source in ('manual', 'excel')),
  created_by        uuid default auth.uid(),
  created_by_email  text default (auth.jwt() ->> 'email'),
  created_at        timestamptz not null default now(),
  check (total = subtotal + vat),
  check (service_type <> 'oil_change' or odometer is not null)
);
create unique index petroapp_service_receipt_unique on public.petroapp_service_invoices (provider, lower(btrim(receipt_number)));
create index petroapp_service_invoices_date on public.petroapp_service_invoices (provider, invoice_date);
create index petroapp_service_invoices_plate on public.petroapp_service_invoices (vehicle_plate, invoice_date);

create table public.petroapp_service_invoice_lines (
  id           uuid primary key default gen_random_uuid(),
  invoice_id   uuid not null references public.petroapp_service_invoices (id),
  line_no      integer not null check (line_no > 0),
  description  text not null check (btrim(description) <> ''),
  quantity     numeric(12, 3) not null check (quantity > 0),
  before_vat   numeric(14, 3) not null check (before_vat >= 0),
  vat          numeric(14, 3) not null check (vat >= 0),
  total        numeric(14, 3) not null,
  check (total = before_vat + vat),
  unique (invoice_id, line_no)
);

create table public.petroapp_service_invoice_voids (
  id                uuid primary key default gen_random_uuid(),
  invoice_id        uuid not null unique references public.petroapp_service_invoices (id),
  reason            text not null check (btrim(reason) <> ''),
  created_by        uuid default auth.uid(),
  created_by_email  text default (auth.jwt() ->> 'email'),
  created_at        timestamptz not null default now()
);

-- A reversing adjustment: which adjustment it cancels and which service invoice replaced it.
-- (Adding nullable columns changes no row; the append-only triggers stay.)
alter table public.petroapp_wallet_entries
  add column reverses_entry_id  uuid references public.petroapp_wallet_entries (id),
  add column service_invoice_id uuid references public.petroapp_service_invoices (id);
create unique index petroapp_wallet_reversed_once on public.petroapp_wallet_entries (reverses_entry_id)
  where reverses_entry_id is not null;

-- The service invoice of an oil change (one each way).
alter table public.oil_changes
  add column service_invoice_id uuid references public.petroapp_service_invoices (id);
create unique index oil_changes_service_invoice_unique on public.oil_changes (service_invoice_id)
  where service_invoice_id is not null;


-- ---------------------------------------------------------------------
-- 2) Append-only.  The one change allowed on an invoice: attaching its PDF when it has none.
-- ---------------------------------------------------------------------

create function private.petroapp_service_invoice_guard() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and old.pdf_path is null and new.pdf_path is not null
     and (to_jsonb(new) - 'pdf_path') = (to_jsonb(old) - 'pdf_path') then
    return new;
  end if;
  raise exception 'PETRO_WALLET_APPEND_ONLY'
    using hint = 'Service invoices cannot be changed or deleted. Void a wrong one with a reason.';
end;
$$;

create trigger petroapp_service_invoices_append_only before update or delete on public.petroapp_service_invoices
  for each row execute function private.petroapp_service_invoice_guard();
create trigger petroapp_service_invoices_no_truncate before truncate on public.petroapp_service_invoices
  for each statement execute function private.petroapp_wallet_append_only();
create trigger petroapp_service_lines_append_only before update or delete on public.petroapp_service_invoice_lines
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_service_lines_no_truncate before truncate on public.petroapp_service_invoice_lines
  for each statement execute function private.petroapp_wallet_append_only();
create trigger petroapp_service_voids_append_only before update or delete on public.petroapp_service_invoice_voids
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_service_voids_no_truncate before truncate on public.petroapp_service_invoice_voids
  for each statement execute function private.petroapp_wallet_append_only();


-- ---------------------------------------------------------------------
-- 3) Access: read for admin and fleet manager; no direct writes for anyone
-- ---------------------------------------------------------------------

alter table public.petroapp_service_invoices      enable row level security;
alter table public.petroapp_service_invoice_lines enable row level security;
alter table public.petroapp_service_invoice_voids enable row level security;

revoke all on public.petroapp_service_invoices, public.petroapp_service_invoice_lines, public.petroapp_service_invoice_voids
  from public, anon, authenticated;
grant select on public.petroapp_service_invoices, public.petroapp_service_invoice_lines, public.petroapp_service_invoice_voids
  to authenticated;

create policy "petroapp service invoices read" on public.petroapp_service_invoices      for select to authenticated using (private.petroapp_wallet_can_read());
create policy "petroapp service lines read"    on public.petroapp_service_invoice_lines for select to authenticated using (private.petroapp_wallet_can_read());
create policy "petroapp service voids read"    on public.petroapp_service_invoice_voids for select to authenticated using (private.petroapp_wallet_can_read());


-- ---------------------------------------------------------------------
-- 4) The service invoices that count: not voided.
-- ---------------------------------------------------------------------

create function private.petroapp_services(p_provider text)
returns setof public.petroapp_service_invoices
language sql
stable
as $$
  select s.* from public.petroapp_service_invoices s
  where s.provider = p_provider
    and not exists (select 1 from public.petroapp_service_invoice_voids v where v.invoice_id = s.id)
$$;
revoke all on function private.petroapp_services(text) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 5) Same oil change already recorded?  The vehicle's oil changes within 3 days or 300 km
--    of this one (a change with no date: within 300 km).  exact = same date and odometer.
-- ---------------------------------------------------------------------

create function public.petroapp_service_oil_matches(p_plate text, p_date date, p_odometer numeric)
returns table (
  oil_change_id uuid, change_date date, change_odo numeric, change_interval_km integer,
  linked_receipt text, exact boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_reader();
  return query
  select o.id, o.change_date, o.change_odo, o.change_interval_km, s.receipt_number,
         (o.change_date is not distinct from p_date and o.change_odo = p_odometer)
  from public.oil_changes o
  left join public.petroapp_service_invoices s on s.id = o.service_invoice_id
  where o.vehicle_plate = p_plate
    and ((p_date is not null and o.change_date is not null and abs(o.change_date - p_date) <= 3)
         or (p_odometer is not null and abs(o.change_odo - p_odometer) <= 300))
  order by o.change_date desc nulls last, o.created_at desc;
end;
$$;


-- ---------------------------------------------------------------------
-- 6) Adding a service invoice (admin only).  ONE call, ONE transaction:
--      the invoice and its lines;
--      optionally the reversing adjustment of an adjustment entered by mistake for it
--        (amount = minus that adjustment, its date, the reason), so the balance never jumps;
--      optionally the oil change (create one, or link an existing one).
--
--    p_invoice: receipt_number, invoice_date, vehicle_plate, odometer, provider_name,
--               provider_city, service_type ('oil_change' | 'other'), project (default: the
--               vehicle's), card, note, source ('manual' | 'excel')
--    p_lines:   [{description, quantity, before_vat, vat, total}, ...] (at least one)
--    p_oil:     null, {"action":"create","interval_km":10000,"force":false}
--               or {"action":"link","oil_change_id":"..."}
--  Returns {id, reversal_id, oil_change_id}.
-- ---------------------------------------------------------------------

create function public.petroapp_service_invoice_add(
  p_invoice          jsonb,
  p_lines            jsonb,
  p_reverse_entry_id uuid default null,
  p_reverse_note     text default null,
  p_oil              jsonb default null,
  p_provider         text default 'PetroApp'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt   text := nullif(btrim(coalesce(p_invoice ->> 'receipt_number', '')), '');
  v_date      date;
  v_plate     text := nullif(btrim(coalesce(p_invoice ->> 'vehicle_plate', '')), '');
  v_odo       numeric;
  v_type      text := coalesce(nullif(btrim(coalesce(p_invoice ->> 'service_type', '')), ''), 'other');
  v_project   text := nullif(btrim(coalesce(p_invoice ->> 'project', '')), '');
  v_source    text := coalesce(nullif(btrim(coalesce(p_invoice ->> 'source', '')), ''), 'manual');
  v_opening   date;
  v_line      jsonb;
  v_n         integer := 0;
  v_qty       numeric; v_before numeric; v_vat numeric; v_total numeric;
  v_sub_sum   numeric := 0; v_vat_sum numeric := 0;
  v_id        uuid;
  v_target    public.petroapp_wallet_entries;
  v_note      text := nullif(btrim(coalesce(p_reverse_note, '')), '');
  v_rev_id    uuid;
  v_action    text := nullif(btrim(coalesce(p_oil ->> 'action', '')), '');
  v_interval  integer;
  v_oil_id    uuid;
  v_near      text;
begin
  perform private.petroapp_wallet_require_admin();

  -- the invoice
  if v_receipt is null then raise exception 'PETRO_SERVICE_RECEIPT_REQUIRED'; end if;
  begin
    v_date := (p_invoice ->> 'invoice_date')::date;
    v_odo  := nullif(btrim(coalesce(p_invoice ->> 'odometer', '')), '')::numeric;
  exception when others then
    raise exception 'PETRO_SERVICE_BAD_VALUE';
  end;
  if v_date is null then raise exception 'PETRO_WALLET_DATE_REQUIRED'; end if;
  if v_date > private.petroapp_wallet_today() then raise exception 'PETRO_WALLET_FUTURE_DATE'; end if;
  select e.entry_date into v_opening from public.petroapp_wallet_entries e
  where e.provider = p_provider and e.entry_type = 'opening_balance';
  if v_opening is null then raise exception 'PETRO_WALLET_NO_OPENING_BALANCE'; end if;
  if v_date < v_opening then raise exception 'PETRO_WALLET_BEFORE_OPENING' using hint = v_opening::text; end if;
  if v_type not in ('oil_change', 'other') then raise exception 'PETRO_SERVICE_BAD_TYPE'; end if;
  if v_source not in ('manual', 'excel') then raise exception 'PETRO_SERVICE_BAD_VALUE'; end if;
  if v_plate is null then raise exception 'PETRO_SERVICE_VEHICLE_REQUIRED'; end if;
  if not exists (select 1 from public.vehicles v where v.vehicle_plate = v_plate) then
    raise exception 'PETRO_SERVICE_VEHICLE_NOT_FOUND' using hint = v_plate;
  end if;
  if v_odo is not null and v_odo <= 0 then raise exception 'PETRO_SERVICE_BAD_VALUE'; end if;
  if v_type = 'oil_change' and v_odo is null then raise exception 'PETRO_SERVICE_ODOMETER_REQUIRED'; end if;
  if v_project is null then
    select nullif(btrim(v.project), '') into v_project from public.vehicles v where v.vehicle_plate = v_plate;
  end if;
  if v_project is null then raise exception 'PETRO_SERVICE_PROJECT_REQUIRED'; end if;
  if exists (select 1 from public.petroapp_service_invoices s
             where s.provider = p_provider and lower(btrim(s.receipt_number)) = lower(v_receipt)) then
    raise exception 'PETRO_SERVICE_DUPLICATE_RECEIPT' using hint = v_receipt;
  end if;

  -- the lines: each before VAT + VAT = total, at most 3 decimals
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'PETRO_SERVICE_NO_LINES';
  end if;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    begin
      v_qty    := (v_line ->> 'quantity')::numeric;
      v_before := (v_line ->> 'before_vat')::numeric;
      v_vat    := coalesce((v_line ->> 'vat')::numeric, 0);
      v_total  := (v_line ->> 'total')::numeric;
    exception when others then
      raise exception 'PETRO_SERVICE_LINE_INVALID' using hint = v_n::text;
    end;
    if nullif(btrim(coalesce(v_line ->> 'description', '')), '') is null
       or v_qty is null or v_qty <= 0 or v_before is null or v_before < 0 or v_vat < 0 or v_total is null
       or v_before <> round(v_before, 3) or v_vat <> round(v_vat, 3) or v_total <> round(v_total, 3) or v_qty <> round(v_qty, 3) then
      raise exception 'PETRO_SERVICE_LINE_INVALID' using hint = v_n::text;
    end if;
    if v_total <> v_before + v_vat then
      raise exception 'PETRO_SERVICE_LINE_TOTAL_MISMATCH' using hint = v_n::text;
    end if;
    v_sub_sum := v_sub_sum + v_before;
    v_vat_sum := v_vat_sum + v_vat;
  end loop;
  if v_sub_sum + v_vat_sum <= 0 then raise exception 'PETRO_SERVICE_NO_LINES'; end if;

  insert into public.petroapp_service_invoices
    (provider, receipt_number, invoice_date, vehicle_plate, odometer, provider_name, provider_city,
     service_type, project, card, subtotal, vat, total, note, source)
  values
    (p_provider, v_receipt, v_date, v_plate, v_odo,
     nullif(btrim(coalesce(p_invoice ->> 'provider_name', '')), ''), nullif(btrim(coalesce(p_invoice ->> 'provider_city', '')), ''),
     v_type, v_project, nullif(btrim(coalesce(p_invoice ->> 'card', '')), ''),
     v_sub_sum, v_vat_sum, v_sub_sum + v_vat_sum, nullif(btrim(coalesce(p_invoice ->> 'note', '')), ''), v_source)
  returning id into v_id;

  v_n := 0;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    insert into public.petroapp_service_invoice_lines (invoice_id, line_no, description, quantity, before_vat, vat, total)
    values (v_id, v_n, btrim(v_line ->> 'description'), (v_line ->> 'quantity')::numeric, (v_line ->> 'before_vat')::numeric,
            coalesce((v_line ->> 'vat')::numeric, 0), (v_line ->> 'total')::numeric);
  end loop;

  -- the reversing adjustment: cancels an adjustment entered for this invoice by mistake
  if p_reverse_entry_id is not null then
    select * into v_target from public.petroapp_wallet_entries e
    where e.id = p_reverse_entry_id and e.provider = p_provider;
    if v_target.id is null or v_target.entry_type <> 'adjustment' or v_target.reverses_entry_id is not null then
      raise exception 'PETRO_SERVICE_REVERSE_NOT_ADJUSTMENT';
    end if;
    if exists (select 1 from public.petroapp_wallet_entries e where e.reverses_entry_id = v_target.id) then
      raise exception 'PETRO_SERVICE_REVERSE_ALREADY';
    end if;
    -- it must be the money this invoice took: minus its total, to the halala
    if v_target.amount >= 0 or abs(-v_target.amount - (v_sub_sum + v_vat_sum)) > 0.01 then
      raise exception 'PETRO_SERVICE_REVERSE_AMOUNT_MISMATCH' using hint = v_target.amount::text;
    end if;
    if v_note is null then
      v_note := format('Entered as fee by mistake, recorded as service invoice %s', v_receipt);
    end if;
    insert into public.petroapp_wallet_entries
      (provider, entry_type, amount, entry_date, note, source, reverses_entry_id, service_invoice_id)
    values (p_provider, 'adjustment', -v_target.amount, v_target.entry_date, v_note, 'manual', v_target.id, v_id)
    returning id into v_rev_id;
  end if;

  -- the oil change
  if v_action is not null then
    if v_type <> 'oil_change' then raise exception 'PETRO_SERVICE_OIL_ONLY_FOR_OIL_CHANGE'; end if;
    if v_action = 'create' then
      begin
        v_interval := (p_oil ->> 'interval_km')::integer;
      exception when others then
        raise exception 'PETRO_SERVICE_OIL_INTERVAL_REQUIRED';
      end;
      if v_interval is null or v_interval <= 0 then raise exception 'PETRO_SERVICE_OIL_INTERVAL_REQUIRED'; end if;
      select string_agg(coalesce(m.change_date::text, '?') || ' @ ' || m.change_odo::text, ', ') into v_near
      from public.petroapp_service_oil_matches(v_plate, v_date, v_odo) m;
      if v_near is not null and not coalesce((p_oil ->> 'force')::boolean, false) then
        raise exception 'PETRO_SERVICE_OIL_NEAR_DUPLICATE' using hint = v_near;
      end if;
      if exists (select 1 from public.oil_changes o
                 where o.vehicle_plate = v_plate and o.change_date is not distinct from v_date and o.change_odo = v_odo) then
        raise exception 'PETRO_SERVICE_OIL_DUPLICATE';
      end if;
      insert into public.oil_changes
        (vehicle_plate, change_date, change_odo, change_interval_km, notes, recorded_by, recorded_by_email, service_invoice_id)
      values (v_plate, v_date, v_odo, v_interval, format('PetroApp service invoice %s', v_receipt),
              auth.uid(), auth.jwt() ->> 'email', v_id)
      returning id into v_oil_id;
    elsif v_action = 'link' then
      begin
        v_oil_id := (p_oil ->> 'oil_change_id')::uuid;
      exception when others then
        raise exception 'PETRO_SERVICE_OIL_NOT_FOUND';
      end;
      if not exists (select 1 from public.oil_changes o where o.id = v_oil_id and o.vehicle_plate = v_plate) then
        raise exception 'PETRO_SERVICE_OIL_NOT_FOUND';
      end if;
      if exists (select 1 from public.oil_changes o where o.id = v_oil_id and o.service_invoice_id is not null) then
        raise exception 'PETRO_SERVICE_OIL_ALREADY_LINKED';
      end if;
      update public.oil_changes set service_invoice_id = v_id where id = v_oil_id;
    else
      raise exception 'PETRO_SERVICE_BAD_VALUE';
    end if;
  end if;

  return jsonb_build_object('id', v_id, 'reversal_id', v_rev_id, 'oil_change_id', v_oil_id);
end;
$$;

-- Voids a wrong service invoice (it stops counting).  Its lines, its reversing adjustment
-- and its oil change stay as they are.
create function public.petroapp_service_invoice_void(p_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.petroapp_wallet_require_admin();
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'PETRO_WALLET_REASON_REQUIRED'; end if;
  if not exists (select 1 from public.petroapp_service_invoices s where s.id = p_id) then
    raise exception 'PETRO_SERVICE_NOT_FOUND';
  end if;
  if exists (select 1 from public.petroapp_service_invoice_voids v where v.invoice_id = p_id) then
    raise exception 'PETRO_SERVICE_ALREADY_VOIDED';
  end if;
  insert into public.petroapp_service_invoice_voids (invoice_id, reason) values (p_id, btrim(p_reason))
  returning id into v_id;
  return v_id;
end;
$$;

-- Attaches the receipt PDF to an invoice that has none (once).
create function public.petroapp_service_invoice_attach_pdf(p_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_admin();
  if nullif(btrim(coalesce(p_path, '')), '') is null then raise exception 'PETRO_SERVICE_BAD_VALUE'; end if;
  if not exists (select 1 from public.petroapp_service_invoices s where s.id = p_id) then
    raise exception 'PETRO_SERVICE_NOT_FOUND';
  end if;
  if exists (select 1 from public.petroapp_service_invoices s where s.id = p_id and s.pdf_path is not null) then
    raise exception 'PETRO_SERVICE_PDF_ALREADY_ATTACHED';
  end if;
  update public.petroapp_service_invoices set pdf_path = btrim(p_path) where id = p_id;
end;
$$;


-- ---------------------------------------------------------------------
-- 7) Summary and statement: spent = fuel + services
-- ---------------------------------------------------------------------

create or replace function public.petroapp_wallet_summary(p_provider text default 'PetroApp')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_open_date   date;
  v_open_amount numeric := 0;
  v_recharged   numeric := 0;
  v_adjust      numeric := 0;
  v_fuel        numeric := 0;
  v_services    numeric := 0;
  v_svc_count   integer := 0;
  v_spent       numeric := 0;
  v_count       integer := 0;
  v_no_cost     integer := 0;
  v_loaded_to   date;
  v_window_from date;
  v_window_days integer;
  v_window_sum  numeric := 0;
  v_avg         numeric;
  v_balance     numeric;
  v_days_left   numeric;
  v_threshold   integer;
  v_last_check  jsonb;
begin
  perform private.petroapp_wallet_require_reader();

  select low_days_threshold into v_threshold from public.petroapp_wallet_settings where provider = p_provider;
  v_threshold := coalesce(v_threshold, 5);

  select entry_date, amount into v_open_date, v_open_amount
  from public.petroapp_wallet_entries where provider = p_provider and entry_type = 'opening_balance';

  if v_open_date is null then
    return jsonb_build_object('has_opening', false, 'provider', p_provider, 'low_days_threshold', v_threshold,
                              'today', private.petroapp_wallet_today());
  end if;

  select coalesce(sum(amount) filter (where entry_type = 'recharge'), 0),
         coalesce(sum(amount) filter (where entry_type = 'adjustment'), 0)
    into v_recharged, v_adjust
  from public.petroapp_wallet_entries where provider = p_provider;

  select coalesce(sum(i.cost), 0), count(*), count(*) filter (where i.cost is null), max(i.entry_date)
    into v_fuel, v_count, v_no_cost, v_loaded_to
  from public.fuel_invoice_records i
  where i.data_source = p_provider and i.entry_date >= v_open_date;

  select coalesce(sum(s.total), 0), count(*) into v_services, v_svc_count
  from private.petroapp_services(p_provider) s
  where s.invoice_date >= v_open_date;

  v_spent := v_fuel + v_services;
  v_balance := v_open_amount + v_recharged + v_adjust - v_spent;

  if v_loaded_to is not null then
    v_window_from := greatest(v_loaded_to - 13, v_open_date);
    v_window_days := v_loaded_to - v_window_from + 1;
    select coalesce(sum(i.cost), 0) into v_window_sum
    from public.fuel_invoice_records i
    where i.data_source = p_provider and i.entry_date between v_window_from and v_loaded_to;
    v_window_sum := v_window_sum + coalesce((
      select sum(s.total) from private.petroapp_services(p_provider) s
      where s.invoice_date between v_window_from and v_loaded_to), 0);
    v_avg := round(v_window_sum / v_window_days, 2);
  end if;

  if coalesce(v_avg, 0) > 0 then
    v_days_left := round(greatest(v_balance, 0) / v_avg, 1);
  end if;

  select to_jsonb(c) - 'created_by' into v_last_check
  from public.petroapp_wallet_checks c where c.provider = p_provider
  order by c.created_at desc limit 1;

  return jsonb_build_object(
    'has_opening',        true,
    'provider',           p_provider,
    'today',              private.petroapp_wallet_today(),
    'opening_date',       v_open_date,
    'opening_balance',    v_open_amount,
    'recharged',          v_recharged,
    'adjustments',        v_adjust,
    'spent',              v_spent,
    'spent_fuel',         v_fuel,
    'spent_services',     v_services,
    'service_count',      v_svc_count,
    'balance',            v_balance,
    'invoice_count',      v_count,
    'invoices_no_cost',   v_no_cost,
    'invoices_loaded_to', v_loaded_to,
    'avg_window_from',    v_window_from,
    'avg_window_days',    v_window_days,
    'avg_daily_spend',    v_avg,
    'days_left',          v_days_left,
    'low_days_threshold', v_threshold,
    'is_low',             (v_balance <= 0) or (v_days_left is not null and v_days_left < v_threshold),
    'last_check',         v_last_check
  );
end;
$$;

-- Statement: as in 066, plus one 'services' row per service invoice (after the day's fuel):
--   entry_id = the service invoice, request_number = receipt number, payment_reference =
--   vehicle plate, method = service type, note = the workshop.
create or replace function public.petroapp_wallet_statement(p_provider text default 'PetroApp')
returns table (
  row_date        date,
  row_kind        text,          -- opening_balance | recharge | adjustment | invoices | services
  entry_id        uuid,
  request_number  text,
  payment_reference text,
  method          text,
  note            text,
  source          text,
  created_by_email text,
  created_at      timestamptz,
  invoice_count   integer,
  money_in        numeric,
  money_out       numeric,
  running_balance numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_open_date date;
begin
  perform private.petroapp_wallet_require_reader();
  select e.entry_date into v_open_date
  from public.petroapp_wallet_entries e where e.provider = p_provider and e.entry_type = 'opening_balance';
  if v_open_date is null then
    return;
  end if;

  return query
  with rows_ as (
    select e.entry_date as d,
           case e.entry_type when 'opening_balance' then 0 when 'recharge' then 1 else 2 end as ord,
           e.entry_type as kind, e.id, e.request_number, e.payment_reference, e.method, e.note, e.source,
           e.created_by_email, e.created_at, null::integer as n,
           case when e.amount >= 0 then e.amount else 0 end as m_in,
           case when e.amount <  0 then -e.amount else 0 end as m_out
    from public.petroapp_wallet_entries e
    where e.provider = p_provider
    union all
    select i.entry_date, 3, 'invoices', null, null, null, null, null, null, null, null,
           count(*)::integer, 0::numeric, coalesce(sum(i.cost), 0)
    from public.fuel_invoice_records i
    where i.data_source = p_provider and i.entry_date >= v_open_date
    group by i.entry_date
    union all
    select s.invoice_date, 4, 'services', s.id, s.receipt_number, s.vehicle_plate, s.service_type,
           s.provider_name, s.source, s.created_by_email, s.created_at, 1, 0::numeric, s.total
    from private.petroapp_services(p_provider) s
    where s.invoice_date >= v_open_date
  )
  select r.d, r.kind, r.id, r.request_number, r.payment_reference, r.method, r.note, r.source,
         r.created_by_email, r.created_at, r.n, r.m_in, r.m_out,
         sum(r.m_in - r.m_out) over (order by r.d, r.ord, r.created_at nulls last, r.id
                                     rows between unbounded preceding and current row)
  from rows_ r
  order by r.d, r.ord, r.created_at nulls last, r.id;
end;
$$;


-- ---------------------------------------------------------------------
-- 8) Receipt PDFs: a PRIVATE bucket.  Admin uploads, admin and fleet manager read; nobody can
--    overwrite or delete through the API.  (Skipped where there is no storage schema: tests.)
-- ---------------------------------------------------------------------

do $$
begin
  if to_regclass('storage.buckets') is null then
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('petroapp-service-invoices', 'petroapp-service-invoices', false, 10485760,
          array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do nothing;
  execute 'drop policy if exists "petroapp service pdf: read" on storage.objects';
  execute $p$create policy "petroapp service pdf: read" on storage.objects for select to authenticated
           using (bucket_id = 'petroapp-service-invoices' and private.petroapp_wallet_can_read())$p$;
  execute 'drop policy if exists "petroapp service pdf: admin upload" on storage.objects';
  execute $p$create policy "petroapp service pdf: admin upload" on storage.objects for insert to authenticated
           with check (bucket_id = 'petroapp-service-invoices' and private.is_admin())$p$;
end $$;


-- ---------------------------------------------------------------------
-- 9) Function access
-- ---------------------------------------------------------------------

revoke all on function private.petroapp_service_invoice_guard() from public, anon, authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.petroapp_service_invoice_add(jsonb, jsonb, uuid, text, jsonb, text)',
    'public.petroapp_service_invoice_void(uuid, text)',
    'public.petroapp_service_invoice_attach_pdf(uuid, text)',
    'public.petroapp_service_oil_matches(text, date, numeric)',
    'public.petroapp_wallet_summary(text)',
    'public.petroapp_wallet_statement(text)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
