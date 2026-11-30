begin;

-- =====================================================================
-- 066  PetroApp Wallet (محفظة PetroApp)
--
--  The prepaid balance the company holds at PetroApp:
--
--    balance = opening balance + approved recharges + adjustments
--              - cost of the provider's invoices (fuel_invoice_records.data_source = provider)
--                dated on or after the opening date, except invoices cancelled or
--                rejected on Wallet Overview (a 'reversal' in 060's wallet_transactions).
--
--  Nothing is stored as a total: every figure is summed when it is asked for.
--
--  Separate from 060 (Wallet Overview).  060 splits an internal monthly budget across
--  categories and accounts; this tracks real money at the fuel provider.  The only link
--  is read-only: if 060 is installed, invoices it reversed are not deducted here.
--
--  New objects only (ADDITIVE):
--    petroapp_wallet_entries   opening_balance / recharge / adjustment, append-only
--    petroapp_wallet_checks    each reconciliation against the PetroApp app, append-only
--    petroapp_wallet_settings  low-balance threshold (days), one row per provider
--  Access: admin writes (through the functions below only), fleet manager reads,
--  nobody else (viewer included) sees anything.
--
--  Decisions (from the user, 2026-11-30):
--    - append-only; a mistake is corrected with an adjustment that has a reason;
--    - request number unique per provider (the Excel import skips ones already in);
--    - cancelled / rejected invoices are NOT deducted;
--    - viewer: no access;
--    - low-balance alert when days left < threshold (default 5).
--
--  ONE transaction: if anything fails, nothing changes.
--  Needs 044 (fuel_invoice_records) and 053 (private.is_admin, private.is_fleet_manager).
-- =====================================================================

do $$
begin
  if to_regclass('public.petroapp_wallet_entries') is not null then
    raise exception 'STOP: 066 is already installed (petroapp_wallet_entries exists).';
  end if;
  if to_regclass('public.fuel_invoice_records') is null then
    raise exception 'STOP: fuel_invoice_records (044) not found.';
  end if;
  if to_regprocedure('private.is_admin()') is null or to_regprocedure('private.is_fleet_manager()') is null then
    raise exception 'STOP: private.is_admin / private.is_fleet_manager (053) not found.';
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) Helpers
-- ---------------------------------------------------------------------

create function private.petroapp_wallet_can_read() returns boolean
language sql stable
as $$ select coalesce(private.is_admin(), false) or coalesce(private.is_fleet_manager(), false) $$;

-- "Today" in Riyadh.  petroapp_wallet.today can be set for one session (tests only).
create function private.petroapp_wallet_today() returns date
language sql stable
as $$
  select coalesce(nullif(current_setting('petroapp_wallet.today', true), '')::date,
                  (now() at time zone 'Asia/Riyadh')::date)
$$;

create function private.petroapp_wallet_require_admin() returns void
language plpgsql stable
as $$
begin
  if not coalesce(private.is_admin(), false) then
    raise exception 'PETRO_WALLET_ADMIN_ONLY' using errcode = '42501';
  end if;
end;
$$;

create function private.petroapp_wallet_require_reader() returns void
language plpgsql stable
as $$
begin
  if not private.petroapp_wallet_can_read() then
    raise exception 'PETRO_WALLET_NO_ACCESS' using errcode = '42501';
  end if;
end;
$$;

-- Invoices cancelled or rejected on Wallet Overview (060).  Empty when 060 is not installed.
create function private.petroapp_wallet_reversed_invoices() returns setof uuid
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  if to_regclass('public.wallet_transactions') is not null then
    return query execute
      'select invoice_id from public.wallet_transactions where tx_type = ''reversal'' and invoice_id is not null';
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- 2) Tables
-- ---------------------------------------------------------------------

create table public.petroapp_wallet_entries (
  id                uuid primary key default gen_random_uuid(),
  provider          text not null default 'PetroApp' check (btrim(provider) <> ''),
  entry_type        text not null check (entry_type in ('opening_balance', 'recharge', 'adjustment')),
  amount            numeric(14, 2) not null,
  entry_date        date not null,
  request_number    text check (request_number is null or btrim(request_number) <> ''),
  payment_reference text,
  method            text,
  note              text,
  source            text not null default 'manual' check (source in ('manual', 'excel')),
  created_by        uuid default auth.uid(),
  created_by_email  text default (auth.jwt() ->> 'email'),
  created_at        timestamptz not null default now(),
  check (entry_type <> 'opening_balance' or amount >= 0),
  check (entry_type <> 'recharge'        or (amount > 0 and request_number is not null)),
  check (entry_type <> 'adjustment'      or (amount <> 0 and note is not null and btrim(note) <> ''))
);
create unique index petroapp_wallet_one_opening on public.petroapp_wallet_entries (provider)
  where entry_type = 'opening_balance';
create unique index petroapp_wallet_request_unique on public.petroapp_wallet_entries (provider, lower(btrim(request_number)))
  where request_number is not null;
create index petroapp_wallet_entries_date on public.petroapp_wallet_entries (provider, entry_date);

create table public.petroapp_wallet_checks (
  id                  uuid primary key default gen_random_uuid(),
  provider            text not null default 'PetroApp',
  checked_on          date not null,
  app_balance         numeric(14, 2) not null,
  system_balance      numeric(14, 2) not null,
  difference          numeric(14, 2) generated always as (app_balance - system_balance) stored,
  invoices_loaded_to  date,
  note                text,
  created_by          uuid default auth.uid(),
  created_by_email    text default (auth.jwt() ->> 'email'),
  created_at          timestamptz not null default now()
);

create table public.petroapp_wallet_settings (
  provider            text primary key,
  low_days_threshold  integer not null default 5 check (low_days_threshold between 1 and 60),
  updated_by_email    text,
  updated_at          timestamptz not null default now()
);
insert into public.petroapp_wallet_settings (provider) values ('PetroApp');

-- Invoices are summed per provider and day: index for that.
create index if not exists fuel_invoice_records_source_date on public.fuel_invoice_records (data_source, entry_date);


-- ---------------------------------------------------------------------
-- 3) Append-only
-- ---------------------------------------------------------------------

create function private.petroapp_wallet_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'PETRO_WALLET_APPEND_ONLY'
    using hint = 'Entries cannot be changed or deleted. Add an adjustment with a reason instead.';
end;
$$;

create trigger petroapp_wallet_entries_append_only before update or delete on public.petroapp_wallet_entries
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_wallet_entries_no_truncate before truncate on public.petroapp_wallet_entries
  for each statement execute function private.petroapp_wallet_append_only();
create trigger petroapp_wallet_checks_append_only before update or delete on public.petroapp_wallet_checks
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_wallet_checks_no_truncate before truncate on public.petroapp_wallet_checks
  for each statement execute function private.petroapp_wallet_append_only();


-- ---------------------------------------------------------------------
-- 4) Access: read for admin and fleet manager; no direct writes for anyone
-- ---------------------------------------------------------------------

alter table public.petroapp_wallet_entries  enable row level security;
alter table public.petroapp_wallet_checks   enable row level security;
alter table public.petroapp_wallet_settings enable row level security;

revoke all on public.petroapp_wallet_entries, public.petroapp_wallet_checks, public.petroapp_wallet_settings from public, anon, authenticated;
grant select on public.petroapp_wallet_entries, public.petroapp_wallet_checks, public.petroapp_wallet_settings to authenticated;

create policy "petroapp wallet read entries"  on public.petroapp_wallet_entries  for select to authenticated using (private.petroapp_wallet_can_read());
create policy "petroapp wallet read checks"   on public.petroapp_wallet_checks   for select to authenticated using (private.petroapp_wallet_can_read());
create policy "petroapp wallet read settings" on public.petroapp_wallet_settings for select to authenticated using (private.petroapp_wallet_can_read());

grant execute on function private.petroapp_wallet_can_read() to authenticated;


-- ---------------------------------------------------------------------
-- 5) Writing (admin only)
-- ---------------------------------------------------------------------

-- Checks one entry and inserts it.  Shared by the form and the Excel import.
create function private.petroapp_wallet_insert(
  p_provider text, p_type text, p_amount numeric, p_date date, p_request_number text,
  p_payment_reference text, p_method text, p_note text, p_source text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_opening date;
  v_req     text := nullif(btrim(coalesce(p_request_number, '')), '');
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_id      uuid;
begin
  if p_type is null or p_type not in ('opening_balance', 'recharge', 'adjustment') then
    raise exception 'PETRO_WALLET_BAD_TYPE';
  end if;
  if p_date is null then
    raise exception 'PETRO_WALLET_DATE_REQUIRED';
  end if;
  if p_date > private.petroapp_wallet_today() then
    raise exception 'PETRO_WALLET_FUTURE_DATE';
  end if;
  if p_amount is null then
    raise exception 'PETRO_WALLET_AMOUNT_REQUIRED';
  end if;
  if p_amount <> round(p_amount, 2) then
    raise exception 'PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS';
  end if;

  select e.entry_date into v_opening
  from public.petroapp_wallet_entries e
  where e.provider = p_provider and e.entry_type = 'opening_balance';

  if p_type = 'opening_balance' then
    if v_opening is not null then
      raise exception 'PETRO_WALLET_OPENING_ALREADY_SET';
    end if;
    if p_amount < 0 then
      raise exception 'PETRO_WALLET_AMOUNT_MUST_NOT_BE_NEGATIVE';
    end if;
  else
    if v_opening is null then
      raise exception 'PETRO_WALLET_NO_OPENING_BALANCE';
    end if;
    if p_date < v_opening then
      raise exception 'PETRO_WALLET_BEFORE_OPENING' using hint = v_opening::text;
    end if;
  end if;

  if p_type = 'recharge' then
    if p_amount <= 0 then
      raise exception 'PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE';
    end if;
    if v_req is null then
      raise exception 'PETRO_WALLET_REQUEST_NUMBER_REQUIRED';
    end if;
  end if;
  if p_type = 'adjustment' then
    if p_amount = 0 then
      raise exception 'PETRO_WALLET_AMOUNT_MUST_NOT_BE_ZERO';
    end if;
    if v_note is null then
      raise exception 'PETRO_WALLET_REASON_REQUIRED';
    end if;
  end if;

  if v_req is not null and exists (
    select 1 from public.petroapp_wallet_entries e
    where e.provider = p_provider and lower(btrim(e.request_number)) = lower(v_req)
  ) then
    raise exception 'PETRO_WALLET_DUPLICATE_REQUEST_NUMBER' using hint = v_req;
  end if;

  insert into public.petroapp_wallet_entries
    (provider, entry_type, amount, entry_date, request_number, payment_reference, method, note, source)
  values
    (p_provider, p_type, p_amount, p_date, v_req,
     nullif(btrim(coalesce(p_payment_reference, '')), ''), nullif(btrim(coalesce(p_method, '')), ''), v_note, p_source)
  returning id into v_id;
  return v_id;
end;
$$;

create function public.petroapp_wallet_add_entry(
  p_type              text,
  p_amount            numeric,
  p_date              date,
  p_request_number    text default null,
  p_payment_reference text default null,
  p_method            text default null,
  p_note              text default null,
  p_provider          text default 'PetroApp'
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_admin();
  return private.petroapp_wallet_insert(p_provider, p_type, p_amount, p_date, p_request_number,
                                        p_payment_reference, p_method, p_note, 'manual');
end;
$$;

-- Approved recharges from the PetroApp "Recharge Requests" Excel, already filtered by
-- the page.  p_rows: [{request_number, amount, entry_date, payment_reference, method, note}].
-- Request numbers already in the wallet (or repeated in the file) are skipped.  Any
-- other bad row refuses the whole file and nothing is saved; the message ends with
-- "(PETRO_WALLET_IMPORT_ROW_INVALID row N)", N = its 1-based position in p_rows.
create function public.petroapp_wallet_import_recharges(p_rows jsonb, p_provider text default 'PetroApp')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row      jsonb;
  v_i        integer := 0;
  v_req      text;
  v_inserted integer := 0;
  v_skipped  integer := 0;
  v_amount   numeric;
  v_date     date;
  v_hint     text;
begin
  perform private.petroapp_wallet_require_admin();
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'PETRO_WALLET_IMPORT_EMPTY';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_i := v_i + 1;
    v_req := nullif(btrim(coalesce(v_row ->> 'request_number', '')), '');
    if v_req is not null and exists (
      select 1 from public.petroapp_wallet_entries e
      where e.provider = p_provider and lower(btrim(e.request_number)) = lower(v_req)
    ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    begin
      v_amount := (v_row ->> 'amount')::numeric;
      v_date   := (v_row ->> 'entry_date')::date;
    exception when others then
      raise exception 'PETRO_WALLET_IMPORT_ROW_INVALID row %', v_i;
    end;

    begin
      perform private.petroapp_wallet_insert(p_provider, 'recharge', v_amount, v_date, v_req,
        v_row ->> 'payment_reference', v_row ->> 'method', v_row ->> 'note', 'excel');
    exception when raise_exception then
      -- keep the real reason and its hint, add which row it was
      get stacked diagnostics v_hint = pg_exception_hint;
      raise exception '% (PETRO_WALLET_IMPORT_ROW_INVALID row %)', sqlerrm, v_i using hint = coalesce(v_hint, '');
    end;
    v_inserted := v_inserted + 1;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'skipped_duplicates', v_skipped);
end;
$$;

create function public.petroapp_wallet_set_threshold(p_days integer, p_provider text default 'PetroApp')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_admin();
  if p_days is null or p_days < 1 or p_days > 60 then
    raise exception 'PETRO_WALLET_THRESHOLD_INVALID';
  end if;
  insert into public.petroapp_wallet_settings as s (provider, low_days_threshold, updated_by_email, updated_at)
  values (p_provider, p_days, auth.jwt() ->> 'email', now())
  on conflict (provider) do update
    set low_days_threshold = excluded.low_days_threshold,
        updated_by_email   = excluded.updated_by_email,
        updated_at         = excluded.updated_at
    where s.provider = excluded.provider;
end;
$$;


-- ---------------------------------------------------------------------
-- 6) Reading (admin and fleet manager)
-- ---------------------------------------------------------------------

-- Cards and the bell alert.
--   spent        invoices dated from the opening date on, minus cancelled / rejected ones
--   loaded_to    latest invoice date counted (invoices arrive late)
--   avg_daily    spend over the 14 days ending on loaded_to, divided by the number of
--                those days that fall on or after the opening date
--   days_left    balance / avg_daily (null when nothing was spent)
create function public.petroapp_wallet_summary(p_provider text default 'PetroApp')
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
  v_spent       numeric := 0;
  v_count       integer := 0;
  v_no_cost     integer := 0;
  v_excluded    integer := 0;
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

  with rev as (select * from private.petroapp_wallet_reversed_invoices() as r(id))
  select coalesce(sum(i.cost) filter (where rev.id is null), 0),
         count(*) filter (where rev.id is null),
         count(*) filter (where rev.id is null and i.cost is null),
         count(*) filter (where rev.id is not null),
         max(i.entry_date) filter (where rev.id is null)
    into v_spent, v_count, v_no_cost, v_excluded, v_loaded_to
  from public.fuel_invoice_records i
  left join rev on rev.id = i.id
  where i.data_source = p_provider and i.entry_date >= v_open_date;

  v_balance := v_open_amount + v_recharged + v_adjust - v_spent;

  if v_loaded_to is not null then
    v_window_from := greatest(v_loaded_to - 13, v_open_date);
    v_window_days := v_loaded_to - v_window_from + 1;
    with rev as (select * from private.petroapp_wallet_reversed_invoices() as r(id))
    select coalesce(sum(i.cost), 0) into v_window_sum
    from public.fuel_invoice_records i
    where i.data_source = p_provider and i.entry_date between v_window_from and v_loaded_to
      and not exists (select 1 from rev where rev.id = i.id);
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
    'balance',            v_balance,
    'invoice_count',      v_count,
    'invoices_no_cost',   v_no_cost,
    'invoices_excluded',  v_excluded,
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

-- Statement: one row per entry and one row per invoice day, oldest first, with the
-- running balance after each row.  Same day: opening, recharges, adjustments, then invoices.
create function public.petroapp_wallet_statement(p_provider text default 'PetroApp')
returns table (
  row_date        date,
  row_kind        text,          -- opening_balance | recharge | adjustment | invoices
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
  with rev as (select * from private.petroapp_wallet_reversed_invoices() as r(id)),
  rows_ as (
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
      and not exists (select 1 from rev where rev.id = i.id)
    group by i.entry_date
  )
  select r.d, r.kind, r.id, r.request_number, r.payment_reference, r.method, r.note, r.source,
         r.created_by_email, r.created_at, r.n, r.m_in, r.m_out,
         sum(r.m_in - r.m_out) over (order by r.d, r.ord, r.created_at nulls last, r.id
                                     rows between unbounded preceding and current row)
  from rows_ r
  order by r.d, r.ord, r.created_at nulls last, r.id;
end;
$$;

-- The invoices of one day, for the statement's expandable row.  Cancelled / rejected
-- ones are listed too, flagged, so the day can be checked against PetroApp.
create function public.petroapp_wallet_day_invoices(p_date date, p_provider text default 'PetroApp')
returns table (
  invoice_id uuid, invoice_number text, internal_number text, fuel_type text, cost numeric,
  card_type text, branch text, user_name text, da_name text, excluded boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_reader();
  return query
  with rev as (select * from private.petroapp_wallet_reversed_invoices() as r(id))
  select i.id, i.invoice_number, i.internal_number, i.fuel_type, i.cost, i.card_type, i.branch,
         i.user_name, i.da_name, exists (select 1 from rev where rev.id = i.id)
  from public.fuel_invoice_records i
  where i.data_source = p_provider and i.entry_date = p_date
  order by i.invoice_number nulls last, i.id;
end;
$$;

-- Saves one reconciliation: the balance shown in the PetroApp app against ours, now.
create function public.petroapp_wallet_save_check(p_app_balance numeric, p_note text default null, p_provider text default 'PetroApp')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s   jsonb;
  v_row public.petroapp_wallet_checks;
begin
  perform private.petroapp_wallet_require_admin();
  if p_app_balance is null then
    raise exception 'PETRO_WALLET_APP_BALANCE_REQUIRED';
  end if;
  if p_app_balance <> round(p_app_balance, 2) then
    raise exception 'PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS';
  end if;
  v_s := public.petroapp_wallet_summary(p_provider);
  if not (v_s ->> 'has_opening')::boolean then
    raise exception 'PETRO_WALLET_NO_OPENING_BALANCE';
  end if;
  insert into public.petroapp_wallet_checks (provider, checked_on, app_balance, system_balance, invoices_loaded_to, note)
  values (p_provider, private.petroapp_wallet_today(), p_app_balance, (v_s ->> 'balance')::numeric,
          (v_s ->> 'invoices_loaded_to')::date, nullif(btrim(coalesce(p_note, '')), ''))
  returning * into v_row;
  return to_jsonb(v_row) - 'created_by';
end;
$$;


-- ---------------------------------------------------------------------
-- 7) Function access
-- ---------------------------------------------------------------------

revoke all on function private.petroapp_wallet_insert(text, text, numeric, date, text, text, text, text, text) from public, anon, authenticated;
revoke all on function private.petroapp_wallet_reversed_invoices() from public, anon, authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.petroapp_wallet_add_entry(text, numeric, date, text, text, text, text, text)',
    'public.petroapp_wallet_import_recharges(jsonb, text)',
    'public.petroapp_wallet_set_threshold(integer, text)',
    'public.petroapp_wallet_summary(text)',
    'public.petroapp_wallet_statement(text)',
    'public.petroapp_wallet_day_invoices(date, text)',
    'public.petroapp_wallet_save_check(numeric, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
