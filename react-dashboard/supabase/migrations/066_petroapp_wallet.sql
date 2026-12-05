begin;

-- =====================================================================
-- 066  PetroApp Wallet (محفظة PetroApp)
--
--  The prepaid balance the company holds at PetroApp:
--
--    balance = opening balance + approved recharges + adjustments
--              - cost of EVERY one of the provider's invoices (fuel_invoice_records,
--                data_source = provider) dated on or after the opening date.
--
--  Nothing is stored as a total: every figure is summed when it is asked for, so an
--  invoice corrected or deleted on the Invoices page changes the balance at once.
--
--  Independent of 060 (Wallet Overview, an internal monthly budget across categories
--  and accounts): nothing here reads or needs 060's tables.
--
--  New objects only (ADDITIVE):
--    petroapp_wallet_entries   opening_balance / recharge / adjustment, append-only
--    petroapp_wallet_checks    each reconciliation against the PetroApp app, append-only
--    petroapp_wallet_settings  low-balance threshold (days), one row per provider
--    petroapp_branch_projects  invoice Branch value -> project (seeded: FDP, ADM,
--                              JDL Van -> JDL, LMS), plus petroapp_branch_project_log
--    fuel_invoice_status_history  every new invoice and every change of its Status,
--                              NID or Deduction code (database time), append-only;
--                              filled by a new AFTER trigger on fuel_invoice_records
--    petroapp_cost_split()     company cost vs advances per project and per person,
--                              settlements per deduction code, outstanding advances
--                              by month and use type, and the warnings
--  Access: admin writes (through the functions below only), fleet manager reads,
--  nobody else (viewer included) sees anything.
--
--  Decisions (from the user, 2026-11-30 and 2026-12-05):
--    - append-only; a mistake is corrected with an adjustment that has a reason;
--    - request number unique per provider (the Excel import skips ones already in);
--    - every PetroApp invoice is deducted: PetroApp does not refund transactions, and a
--      wrong invoice is fixed by editing or deleting it on the Invoices page;
--    - viewer: no access;
--    - low-balance alert when days left < threshold (default 5);
--    - who pays comes from Status (section 9); an advance is owed by the NID when one
--      is entered, otherwise by the card; empty status that is neither "DA Use without
--      NID" nor "SUP Use" is unclassified, never company cost;
--    - the settlement date is when the status became Added, by the database clock;
--      invoices settled before 066 use their last edit, marked estimated.
--  Changes no existing row.  The only change to fuel_invoice_records is the new
--  history trigger (it writes to the history table, never to the invoice).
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
    into v_spent, v_count, v_no_cost, v_loaded_to
  from public.fuel_invoice_records i
  where i.data_source = p_provider and i.entry_date >= v_open_date;

  v_balance := v_open_amount + v_recharged + v_adjust - v_spent;

  if v_loaded_to is not null then
    v_window_from := greatest(v_loaded_to - 13, v_open_date);
    v_window_days := v_loaded_to - v_window_from + 1;
    select coalesce(sum(i.cost), 0) into v_window_sum
    from public.fuel_invoice_records i
    where i.data_source = p_provider and i.entry_date between v_window_from and v_loaded_to;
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
  )
  select r.d, r.kind, r.id, r.request_number, r.payment_reference, r.method, r.note, r.source,
         r.created_by_email, r.created_at, r.n, r.m_in, r.m_out,
         sum(r.m_in - r.m_out) over (order by r.d, r.ord, r.created_at nulls last, r.id
                                     rows between unbounded preceding and current row)
  from rows_ r
  order by r.d, r.ord, r.created_at nulls last, r.id;
end;
$$;

-- The invoices of one day, for the statement's expandable row.
create function public.petroapp_wallet_day_invoices(p_date date, p_provider text default 'PetroApp')
returns table (
  invoice_id uuid, invoice_number text, internal_number text, fuel_type text, cost numeric,
  card_type text, branch text, user_name text, da_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_reader();
  return query
  select i.id, i.invoice_number, i.internal_number, i.fuel_type, i.cost, i.card_type, i.branch,
         i.user_name, i.da_name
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
-- 7) Branch -> project mapping
--    The invoice's Branch column is not always a project (supervisor card codes
--    such as GBE-CRD-23, "Supervisor", "Management", empty...), so every Branch
--    value is mapped to a project here.  The admin maps them from the page; a value
--    with no mapping shows as "unmapped".  Matching ignores case and extra spaces.
--    '' is the key for invoices with no Branch.
-- ---------------------------------------------------------------------

create function private.petroapp_branch_key(p_branch text) returns text
language sql immutable
as $$ select lower(regexp_replace(btrim(coalesce(p_branch, '')), '\s+', ' ', 'g')) $$;

create table public.petroapp_branch_projects (
  branch_key        text primary key,
  branch            text not null,            -- as written on the invoices
  project           text not null check (btrim(project) <> '' and length(project) <= 40),
  updated_by_email  text,
  updated_at        timestamptz not null default now()
);
insert into public.petroapp_branch_projects (branch_key, branch, project, updated_by_email) values
  ('fdp',     'FDP',     'FDP', '066'),
  ('adm',     'ADM',     'ADM', '066'),
  ('jdl van', 'JDL Van', 'JDL', '066'),
  ('lms',     'LMS',     'LMS', '066');

-- Every change of the mapping (who, when, from what to what).  Append-only.
create table public.petroapp_branch_project_log (
  id                bigint generated always as identity primary key,
  branch_key        text not null,
  branch            text not null,
  old_project       text,
  new_project       text,
  changed_at        timestamptz not null default now(),
  changed_by_email  text
);
create trigger petroapp_branch_project_log_append_only before update or delete on public.petroapp_branch_project_log
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_branch_project_log_no_truncate before truncate on public.petroapp_branch_project_log
  for each statement execute function private.petroapp_wallet_append_only();

alter table public.petroapp_branch_projects    enable row level security;
alter table public.petroapp_branch_project_log enable row level security;
revoke all on public.petroapp_branch_projects, public.petroapp_branch_project_log from public, anon, authenticated;
grant select on public.petroapp_branch_projects, public.petroapp_branch_project_log to authenticated;
create policy "petroapp branch projects read" on public.petroapp_branch_projects    for select to authenticated using (private.petroapp_wallet_can_read());
create policy "petroapp branch log read"      on public.petroapp_branch_project_log for select to authenticated using (private.petroapp_wallet_can_read());

-- Sets (or, with an empty project, removes) the project of one Branch value.  Admin only.
create function public.petroapp_set_branch_project(p_branch text, p_project text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key     text := private.petroapp_branch_key(p_branch);
  v_branch  text := regexp_replace(btrim(coalesce(p_branch, '')), '\s+', ' ', 'g');
  v_project text := nullif(regexp_replace(btrim(coalesce(p_project, '')), '\s+', ' ', 'g'), '');
  v_old     text;
begin
  perform private.petroapp_wallet_require_admin();
  if v_project is not null and length(v_project) > 40 then
    raise exception 'PETRO_WALLET_PROJECT_TOO_LONG';
  end if;
  select m.project into v_old from public.petroapp_branch_projects m where m.branch_key = v_key;
  if v_old is not distinct from v_project then
    return;
  end if;
  if v_project is null then
    delete from public.petroapp_branch_projects where branch_key = v_key;
  else
    insert into public.petroapp_branch_projects as m (branch_key, branch, project, updated_by_email, updated_at)
    values (v_key, v_branch, v_project, auth.jwt() ->> 'email', now())
    on conflict (branch_key) do update
      set project = excluded.project, branch = excluded.branch,
          updated_by_email = excluded.updated_by_email, updated_at = excluded.updated_at
      where m.branch_key = excluded.branch_key;
  end if;
  insert into public.petroapp_branch_project_log (branch_key, branch, old_project, new_project, changed_at, changed_by_email)
  values (v_key, v_branch, v_old, v_project, now(), auth.jwt() ->> 'email');
end;
$$;

-- Every Branch value seen on the provider's invoices (any date) and every mapped one,
-- with its project, for the "Map branches" dialog.
create function public.petroapp_branch_mapping(p_provider text default 'PetroApp')
returns table (
  branch_key text, branch text, project text, invoices integer, sar numeric,
  last_invoice date, updated_by_email text, updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_reader();
  return query
  with seen as (
    select private.petroapp_branch_key(i.branch) as k,
           min(regexp_replace(btrim(coalesce(i.branch, '')), '\s+', ' ', 'g')) as b,
           count(*)::integer as n, round(coalesce(sum(i.cost), 0), 2) as s, max(i.entry_date) as last_d
    from public.fuel_invoice_records i
    where i.data_source = p_provider
    group by 1
  )
  select coalesce(s.k, m.branch_key), coalesce(m.branch, s.b), m.project,
         coalesce(s.n, 0), coalesce(s.s, 0), s.last_d, m.updated_by_email, m.updated_at
  from seen s
  full join public.petroapp_branch_projects m on m.branch_key = s.k
  order by (m.project is null) desc, coalesce(s.n, 0) desc, 2;
end;
$$;


-- ---------------------------------------------------------------------
-- 8) Invoice status history
--    Every new invoice, and every change of its Status, NID or Deduction code, from
--    any path (the Invoices page, a paste, the SQL Editor).  The time is the
--    database's own clock (now()), never the browser's, so from the day 066 runs an
--    invoice's settlement date (the moment its status became Added) is exact.
--    Invoices settled before that have no such row: their settlement date is
--    estimated from the last edit and marked "estimated".  Append-only.
-- ---------------------------------------------------------------------

create table public.fuel_invoice_status_history (
  id                  bigint generated always as identity primary key,
  invoice_id          uuid not null,            -- no foreign key: the history outlives a deleted invoice
  data_source         text,
  change              text not null check (change in ('insert', 'update')),
  old_status          text,
  new_status          text,
  old_nid             text,
  new_nid             text,
  old_deduction_code  text,
  new_deduction_code  text,
  changed_at          timestamptz not null default now(),
  changed_by_email    text
);
create index fuel_invoice_status_history_invoice on public.fuel_invoice_status_history (invoice_id, changed_at);

create trigger fuel_invoice_status_history_append_only before update or delete on public.fuel_invoice_status_history
  for each row execute function private.petroapp_wallet_append_only();
create trigger fuel_invoice_status_history_no_truncate before truncate on public.fuel_invoice_status_history
  for each statement execute function private.petroapp_wallet_append_only();

alter table public.fuel_invoice_status_history enable row level security;
revoke all on public.fuel_invoice_status_history from public, anon, authenticated;
grant select on public.fuel_invoice_status_history to authenticated;
create policy "invoice status history read" on public.fuel_invoice_status_history for select to authenticated
  using (private.petroapp_wallet_can_read());

create function private.fuel_invoice_status_log() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.fuel_invoice_status_history
      (invoice_id, data_source, change, new_status, new_nid, new_deduction_code, changed_at, changed_by_email)
    values (new.id, new.data_source, 'insert', new.status, new.nid, new.deduction_code, now(), auth.jwt() ->> 'email');
  elsif new.status is distinct from old.status
     or new.nid is distinct from old.nid
     or new.deduction_code is distinct from old.deduction_code then
    insert into public.fuel_invoice_status_history
      (invoice_id, data_source, change, old_status, new_status, old_nid, new_nid,
       old_deduction_code, new_deduction_code, changed_at, changed_by_email)
    values (new.id, new.data_source, 'update', old.status, new.status, old.nid, new.nid,
            old.deduction_code, new.deduction_code, now(), auth.jwt() ->> 'email');
  end if;
  return null;
end;
$$;
revoke all on function private.fuel_invoice_status_log() from public, anon, authenticated;

create trigger fuel_invoice_status_history_log
  after insert or update of status, nid, deduction_code on public.fuel_invoice_records
  for each row execute function private.fuel_invoice_status_log();


-- ---------------------------------------------------------------------
-- 9) Cost split: who paid for the fuel, per project and per person
--
--   Who pays, from the invoice's Status:
--     Not Required     -> company cost
--     Added            -> an advance, settled (deducted, with a Deduction code)
--     Being Processed  -> an advance, still outstanding
--     (empty)          -> DA Use with no NID: waiting for the supervisor (an advance);
--                         SUP Use: outstanding on the card;
--                         anything else: "unclassified" (never counted as company cost)
--   Who owes an advance: the NID when one is entered, otherwise the card (its
--   supervisor) -- for DA Use and SUP Use alike.
--   Project: the invoice's Branch through petroapp_branch_projects (unmapped if none).
--   Overdue: an advance not settled and dated before the current half-month
--   (1-15 / 16-end, Riyadh time).
-- ---------------------------------------------------------------------

create function private.petroapp_half_start(p_day date) returns date
language sql immutable
as $$ select case when extract(day from p_day) <= 15 then date_trunc('month', p_day)::date
                  else date_trunc('month', p_day)::date + 15 end $$;

create function private.petroapp_invoice_kind(p_status text, p_use_type text, p_nid text) returns text
language sql immutable
as $$
  select case btrim(coalesce(p_status, ''))
    when 'Not Required'    then 'company'
    when 'Added'           then 'settled'
    when 'Being Processed' then 'outstanding'
    when '' then case
      when btrim(coalesce(p_use_type, '')) = 'DA Use' and btrim(coalesce(p_nid, '')) = '' then 'waiting'
      when btrim(coalesce(p_use_type, '')) = 'SUP Use' then 'outstanding'
      else 'unclassified' end
    else 'unclassified' end
$$;

-- One row per invoice of the provider (any date) with everything the split needs.
-- settled_at: when its status last became Added (from the history); null when that
-- happened before 066 (the page then shows the last edit, marked estimated).
create function private.petroapp_invoices(p_provider text)
returns table (
  id uuid, entry_date date, invoice_number text, cost numeric, no_cost boolean,
  status text, use_type text, branch text, branch_key text, card_type text,
  nid text, person_name text, deduction_code text, kind text, project text,
  person_key text, settled_at timestamptz, last_edit timestamptz
)
language sql
stable
as $$
  select i.id, i.entry_date, i.invoice_number, coalesce(i.cost, 0), i.cost is null,
         nullif(btrim(i.status), ''), nullif(btrim(i.use_type), ''),
         nullif(regexp_replace(btrim(coalesce(i.branch, '')), '\s+', ' ', 'g'), ''), private.petroapp_branch_key(i.branch),
         nullif(btrim(i.card_type), ''), nullif(btrim(i.nid), ''), nullif(nullif(btrim(i.da_name), ''), 'N/A'),
         nullif(btrim(i.deduction_code), ''),
         private.petroapp_invoice_kind(i.status, i.use_type, i.nid),
         m.project,
         coalesce('nid:' || nullif(btrim(i.nid), ''), 'card:' || coalesce(nullif(btrim(i.card_type), ''), '?')),
         h.settled_at, i.updated_at
  from public.fuel_invoice_records i
  left join public.petroapp_branch_projects m on m.branch_key = private.petroapp_branch_key(i.branch)
  left join lateral (
    select max(x.changed_at) as settled_at
    from public.fuel_invoice_status_history x
    where x.invoice_id = i.id and x.change = 'update'
      and x.new_status = 'Added' and x.old_status is distinct from 'Added'
  ) h on true
  where i.data_source = p_provider
$$;
revoke all on function private.petroapp_invoices(text) from public, anon, authenticated;

-- The project split, the people, the settlements and every warning, for one date range.
-- Projects, people and totals: invoices dated in the range.  Settlements: settled in
-- the range.  Outstanding advances and the warnings: every invoice, any date (old
-- ones from before the opening balance included).
create function public.petroapp_cost_split(p_from date, p_to date, p_provider text default 'PetroApp')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today       date := private.petroapp_wallet_today();
  v_cur         date := private.petroapp_half_start(private.petroapp_wallet_today());
  v_totals      jsonb;
  v_projects    jsonb;
  v_people      jsonb;
  v_settlements jsonb;
  v_outstanding jsonb;
  v_attention   jsonb;
begin
  perform private.petroapp_wallet_require_reader();
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'PETRO_WALLET_BAD_RANGE';
  end if;

  -- totals for the range
  select jsonb_build_object(
      'count',        count(*),
      'spent',        round(coalesce(sum(x.cost), 0), 2),
      'company',      round(coalesce(sum(x.cost) filter (where x.kind = 'company'), 0), 2),
      'advances',     round(coalesce(sum(x.cost) filter (where x.kind in ('settled', 'outstanding', 'waiting')), 0), 2),
      'settled',      round(coalesce(sum(x.cost) filter (where x.kind = 'settled'), 0), 2),
      'outstanding',  round(coalesce(sum(x.cost) filter (where x.kind in ('outstanding', 'waiting')), 0), 2),
      'waiting',      round(coalesce(sum(x.cost) filter (where x.kind = 'waiting'), 0), 2),
      'unclassified', round(coalesce(sum(x.cost) filter (where x.kind = 'unclassified'), 0), 2),
      'no_cost',      count(*) filter (where x.no_cost))
    into v_totals
  from private.petroapp_invoices(p_provider) x
  where x.entry_date between p_from and p_to;

  -- per project
  select coalesce(jsonb_agg(p.j order by p.unmapped, p.total desc, p.project), '[]'::jsonb)
    into v_projects
  from (
    select x.project, x.project is null as unmapped, round(sum(x.cost), 2) as total,
           jsonb_build_object(
             'project',      x.project,
             'unmapped',     x.project is null,
             'count',        count(*),
             'total',        round(sum(x.cost), 2),
             'company',      round(coalesce(sum(x.cost) filter (where x.kind = 'company'), 0), 2),
             'advances',     round(coalesce(sum(x.cost) filter (where x.kind in ('settled', 'outstanding', 'waiting')), 0), 2),
             'settled',      round(coalesce(sum(x.cost) filter (where x.kind = 'settled'), 0), 2),
             'outstanding',  round(coalesce(sum(x.cost) filter (where x.kind in ('outstanding', 'waiting')), 0), 2),
             'unclassified', round(coalesce(sum(x.cost) filter (where x.kind = 'unclassified'), 0), 2)) as j
    from private.petroapp_invoices(p_provider) x
    where x.entry_date between p_from and p_to
    group by x.project
  ) p;

  -- per person (advances dated in the range).  `key` is a hash, never the NID itself;
  -- only the last 4 digits of the NID leave the database.
  with a as (
    select * from private.petroapp_invoices(p_provider) x
    where x.entry_date between p_from and p_to and x.kind in ('settled', 'outstanding', 'waiting')
  ),
  per as (
    select a.person_key,
           max(a.person_name) filter (where a.nid is not null)            as name,
           right(max(a.nid), 4)                                          as nid_last4,
           count(*)                                                      as invoices,
           round(sum(a.cost), 2)                                         as fuel,
           round(coalesce(sum(a.cost) filter (where a.kind = 'settled'), 0), 2) as settled,
           min(a.entry_date) filter (where a.kind <> 'settled')          as oldest,
           coalesce(bool_or(a.kind <> 'settled' and a.entry_date < v_cur), false) as overdue
    from a group by a.person_key
  ),
  card as (
    select distinct on (a.person_key) a.person_key, a.card_type
    from a group by a.person_key, a.card_type
    order by a.person_key, count(*) desc, a.card_type nulls last
  ),
  proj as (
    select distinct on (a.person_key) a.person_key, a.project
    from a group by a.person_key, a.project
    order by a.person_key, count(*) desc, a.project nulls last
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'key',         md5(per.person_key),
           'name',        per.name,
           'nid_last4',   per.nid_last4,
           'card',        card.card_type,
           'project',     proj.project,
           'invoices',    per.invoices,
           'fuel',        per.fuel,
           'settled',     per.settled,
           'remaining',   per.fuel - per.settled,
           'status',      case when per.fuel - per.settled <= 0 then 'settled' when per.overdue then 'overdue' else 'waiting' end,
           'oldest_days', v_today - per.oldest)
         order by per.fuel - per.settled desc, per.fuel desc), '[]'::jsonb)
    into v_people
  from per
  join card on card.person_key = per.person_key
  join proj on proj.person_key = per.person_key;

  -- settlements made in the range, per deduction code
  with s as (
    select x.*, coalesce((x.settled_at at time zone 'Asia/Riyadh')::date,
                         (x.last_edit  at time zone 'Asia/Riyadh')::date) as settled_on
    from private.petroapp_invoices(p_provider) x
    where x.kind = 'settled'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'deduction_code', g.code,
           'name',           g.name,
           'nid_last4',      g.nid_last4,
           'card',           g.card,
           'people',         g.people,
           'invoices',       g.invoices,
           'sar',            g.sar,
           'settled_on',     g.settled_on,
           'estimated',      g.estimated,
           'first_invoice',  g.first_invoice,
           'last_invoice',   g.last_invoice)
         order by g.settled_on desc, g.code nulls last), '[]'::jsonb)
    into v_settlements
  from (
    select s.deduction_code as code,
           max(s.person_name) filter (where s.nid is not null) as name,
           right(max(s.nid), 4) as nid_last4,
           max(s.card_type) as card,
           count(distinct s.person_key) as people,
           count(*) as invoices,
           round(sum(s.cost), 2) as sar,
           max(s.settled_on) as settled_on,
           bool_or(s.settled_at is null) as estimated,
           min(s.entry_date) as first_invoice,
           max(s.entry_date) as last_invoice
    from s
    where s.settled_on between p_from and p_to
    group by s.deduction_code
  ) g;

  -- every advance not settled yet, any date: per month and use type (the aging view).
  -- Also the subtotals, so people are counted once: month null = every month,
  -- use_type null = every use type ('' = an invoice with no use type).
  select coalesce(jsonb_agg(jsonb_build_object(
           'month',       o.month,
           'use_type',    o.use_type,
           'count',       o.n,
           'sar',         o.sar,
           'waiting',     o.waiting,
           'people',      o.people,
           'oldest_days', v_today - o.oldest)
         order by o.month nulls last, o.use_type nulls first), '[]'::jsonb)
    into v_outstanding
  from (
    select y.month, y.use_type,
           count(*) as n, round(sum(y.cost), 2) as sar,
           count(*) filter (where y.kind = 'waiting') as waiting,
           count(distinct y.person_key) as people, min(y.entry_date) as oldest
    from (select to_char(x.entry_date, 'YYYY-MM') as month, coalesce(x.use_type, '') as use_type,
                 x.cost, x.kind, x.person_key, x.entry_date
          from private.petroapp_invoices(p_provider) x
          where x.kind in ('outstanding', 'waiting')) y
    group by grouping sets ((y.month, y.use_type), (y.month), (y.use_type), ())
  ) o
  where o.n > 0;

  -- warnings, over every invoice of the provider
  with x as (select * from private.petroapp_invoices(p_provider))
  select jsonb_build_object(
    'waiting_by_card', (
      select coalesce(jsonb_agg(jsonb_build_object('card', w.card, 'count', w.n, 'sar', w.sar, 'oldest_days', v_today - w.oldest)
                                order by w.oldest, w.card), '[]'::jsonb)
      from (select coalesce(x.card_type, '') as card, count(*) as n, round(sum(x.cost), 2) as sar, min(x.entry_date) as oldest
            from x where x.kind = 'waiting' group by 1) w),
    'overdue', (
      select jsonb_build_object('count', count(*), 'sar', round(coalesce(sum(x.cost), 0), 2),
                                'people', count(distinct x.person_key), 'oldest_days', v_today - min(x.entry_date))
      from x where x.kind in ('outstanding', 'waiting') and x.entry_date < v_cur),
    'unmapped', (
      select coalesce(jsonb_agg(jsonb_build_object('branch', u.branch, 'count', u.n, 'sar', u.sar) order by u.n desc, u.branch), '[]'::jsonb)
      from (select coalesce(min(x.branch), '') as branch, count(*) as n, round(sum(x.cost), 2) as sar
            from x where x.project is null group by x.branch_key) u),
    'added_no_code', (
      select jsonb_build_object('count', count(*), 'sar', round(coalesce(sum(x.cost), 0), 2))
      from x where x.kind = 'settled' and x.deduction_code is null),
    'code_not_added', (
      select jsonb_build_object('count', count(*), 'sar', round(coalesce(sum(x.cost), 0), 2))
      from x where x.deduction_code is not null and x.kind <> 'settled'),
    'processing_no_nid', (
      select jsonb_build_object('count', count(*), 'sar', round(coalesce(sum(x.cost), 0), 2))
      from x where x.status = 'Being Processed' and x.nid is null),
    'unclassified', (
      select jsonb_build_object('count', count(*), 'sar', round(coalesce(sum(x.cost), 0), 2))
      from x where x.kind = 'unclassified'))
    into v_attention;

  return jsonb_build_object(
    'from',         p_from,
    'to',           p_to,
    'today',        v_today,
    'period_start', v_cur,
    'totals',       v_totals,
    'projects',     v_projects,
    'people',       v_people,
    'settlements',  v_settlements,
    'outstanding',  v_outstanding,
    'attention',    v_attention || jsonb_build_object('period_start', v_cur));
end;
$$;

-- The advances not settled yet, one row per invoice (any date), for the Excel export
-- of the outstanding view.  Optional filter by use type ('' = no use type).
-- Only the last 4 digits of the NID leave the database.
create function public.petroapp_outstanding_invoices(p_use_type text default null, p_provider text default 'PetroApp')
returns table (
  entry_date date, invoice_number text, card_type text, branch text, project text, use_type text,
  status text, person_name text, nid_last4 text, cost numeric, age_days integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.petroapp_wallet_require_reader();
  return query
  select x.entry_date, x.invoice_number, x.card_type, x.branch, x.project, x.use_type,
         coalesce(x.status, ''), x.person_name, right(x.nid, 4), x.cost,
         (private.petroapp_wallet_today() - x.entry_date)::integer
  from private.petroapp_invoices(p_provider) x
  where x.kind in ('outstanding', 'waiting')
    and (p_use_type is null or coalesce(x.use_type, '') = p_use_type)
  order by x.entry_date, x.invoice_number nulls last;
end;
$$;


-- ---------------------------------------------------------------------
-- 10) Function access
-- ---------------------------------------------------------------------

revoke all on function private.petroapp_wallet_insert(text, text, numeric, date, text, text, text, text, text) from public, anon, authenticated;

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
    'public.petroapp_wallet_save_check(numeric, text, text)',
    'public.petroapp_set_branch_project(text, text)',
    'public.petroapp_branch_mapping(text)',
    'public.petroapp_cost_split(date, date, text)',
    'public.petroapp_outstanding_invoices(text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
