begin;

-- =====================================================================
-- 070  PetroApp Wallet: the real settlement date of each deduction code
--      (تاريخ التسديد الفعلي لكل كود خصم)
--
--  Until now a settled invoice ("Added") took its settlement date from the status
--  history (exact) or, before the history started, from its last edit ("estimated").
--  The last edit is not a settlement date: all 80 codes of November show 5 Dec.
--  070 lets an admin record the real date per deduction code, for one code or a
--  range of codes at once (GBE-FD-LON-6783 to 6817 = <date>).
--
--  New objects (ADDITIVE):
--    petroapp_settlement_dates   code, settlement date, note, who, when, which row it
--                                replaces.  Append-only for everyone: a wrong date is
--                                corrected by a newer row (with a reason).  The newest
--                                row of a code is its date.
--    petroapp_wallet_set_settlement_date(from_code, to_code, date, note)   admin only
--
--  Rules (checked in the function; one bad code and nothing is saved):
--    * admins only; the date is required and not in the future;
--    * a range: both codes end in a number and start the same (GBE-FD-LON-6783 to
--      GBE-FD-LON-6817 or to 6817); at most 1,000 numbers; only codes that exist on
--      settled ("Added") PetroApp invoices are touched, the rest are listed as missing;
--    * never before the latest settled invoice under that code;
--    * replacing a date that is already set needs a note (the reason);
--    * the same date again changes nothing.
--  The app has no direct write access to the table: admins set dates through the function.
--
--  No data is changed: the dates are set afterwards from the Settlements page.
--  ONE transaction: if anything fails, nothing changes.
--  Needs 066 (PetroApp wallet).  Run BEFORE merging the settlement-dates branch.
-- =====================================================================

do $$
begin
  if to_regclass('public.petroapp_wallet_entries') is null then
    raise exception 'STOP: 066 (PetroApp wallet) is not installed.';
  end if;
  if to_regclass('public.petroapp_settlement_dates') is not null then
    raise exception 'STOP: 070 is already installed (petroapp_settlement_dates exists).';
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) The log of settlement dates (append-only for everyone)
-- ---------------------------------------------------------------------

create table public.petroapp_settlement_dates (
  id              bigint generated always as identity primary key,
  provider        text not null default 'PetroApp',
  deduction_code  text not null check (btrim(deduction_code) <> ''),
  code_key        text generated always as (upper(btrim(deduction_code))) stored,
  settled_on      date not null,
  note            text,
  batch_id        uuid not null,            -- the rows of one range share it
  replaces        bigint references public.petroapp_settlement_dates (id),
  set_at          timestamptz not null default now(),
  set_by          uuid default auth.uid(),
  -- the app user's email; a row added in the SQL editor shows "SQL: <database user>"
  set_by_email    text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user)
);
create index petroapp_settlement_dates_code on public.petroapp_settlement_dates (provider, code_key, id);

create trigger petroapp_settlement_dates_append_only before update or delete on public.petroapp_settlement_dates
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_settlement_dates_no_truncate before truncate on public.petroapp_settlement_dates
  for each statement execute function private.petroapp_wallet_append_only();

alter table public.petroapp_settlement_dates enable row level security;
revoke all on public.petroapp_settlement_dates from public, anon, authenticated;
grant select on public.petroapp_settlement_dates to authenticated;
create policy "petroapp settlement dates read" on public.petroapp_settlement_dates
  for select to authenticated using (private.petroapp_wallet_can_read());


-- ---------------------------------------------------------------------
-- 2) Setting a date for one code or a range of codes
--    Returns { batch, set: [codes], unchanged: [codes], missing: [codes] }.
-- ---------------------------------------------------------------------

create function public.petroapp_wallet_set_settlement_date(
  p_from_code text, p_to_code text, p_date date, p_note text default null, p_provider text default 'PetroApp')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from   text := upper(btrim(coalesce(p_from_code, '')));
  v_to     text := upper(btrim(coalesce(p_to_code, '')));
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_a      text[];
  v_b      text[];
  v_prefix text;
  v_lo     bigint;
  v_hi     bigint;
  v_range  boolean := false;
  v_batch  uuid := gen_random_uuid();
  v_bad    text;
  v_set    jsonb;
  v_same   jsonb;
  v_miss   jsonb := '[]'::jsonb;
  v_found  integer;
begin
  perform private.petroapp_wallet_require_admin();
  if v_from = '' then
    raise exception 'PETRO_WALLET_CODE_REQUIRED';
  end if;
  if p_date is null then
    raise exception 'PETRO_WALLET_DATE_REQUIRED';
  end if;
  if p_date > private.petroapp_wallet_today() then
    raise exception 'PETRO_WALLET_FUTURE_DATE';
  end if;

  -- A range: "GBE-FD-LON-6783" to "GBE-FD-LON-6817" (or to "6817").
  if v_to <> '' and v_to <> v_from then
    v_a := regexp_match(v_from, '^(.*[^0-9])?([0-9]+)$');
    v_b := regexp_match(v_to, '^(.*[^0-9])?([0-9]+)$');
    if v_a is null or v_b is null or (v_b[1] is not null and v_b[1] <> coalesce(v_a[1], '')) then
      raise exception 'PETRO_WALLET_CODE_RANGE_PREFIX';
    end if;
    v_prefix := coalesce(v_a[1], '');
    if length(v_a[2]) > 15 or length(v_b[2]) > 15 then
      raise exception 'PETRO_WALLET_CODE_RANGE_TOO_BIG';
    end if;
    v_lo := v_a[2]::bigint; v_hi := v_b[2]::bigint;
    if v_lo > v_hi then
      raise exception 'PETRO_WALLET_CODE_RANGE_ORDER';
    end if;
    if v_hi - v_lo >= 1000 then
      raise exception 'PETRO_WALLET_CODE_RANGE_TOO_BIG';
    end if;
    v_range := true;
  end if;

  -- one admin at a time
  perform pg_advisory_xact_lock(hashtext('petroapp_settlement_dates'));

  drop table if exists pg_temp.settle_codes;
  create temporary table pg_temp.settle_codes on commit drop as
  with codes as (
    select upper(btrim(r.deduction_code)) as k, min(btrim(r.deduction_code)) as code, max(r.entry_date) as last_invoice
    from public.fuel_invoice_records r
    where r.data_source = p_provider and btrim(coalesce(r.status, '')) = 'Added' and nullif(btrim(r.deduction_code), '') is not null
    group by 1
  ),
  picked as (
    select c.*, case when v_range then substring(c.k from length(v_prefix) + 1)::bigint end as n
    from codes c
    where (not v_range and c.k = v_from)
       or (v_range and left(c.k, length(v_prefix)) = v_prefix
           and substring(c.k from length(v_prefix) + 1) ~ '^[0-9]{1,15}$'
           and substring(c.k from length(v_prefix) + 1)::bigint between v_lo and v_hi)
  ),
  current_date_of as (
    select distinct on (d.code_key) d.code_key, d.id, d.settled_on
    from public.petroapp_settlement_dates d
    where d.provider = p_provider
    order by d.code_key, d.id desc
  )
  select p.k, p.code, p.last_invoice, p.n, cur.id as current_id, cur.settled_on as current_date
  from picked p left join current_date_of cur on cur.code_key = p.k;

  select count(*) into v_found from pg_temp.settle_codes;
  if v_found = 0 then
    raise exception 'PETRO_WALLET_SETTLEMENT_NO_CODES';
  end if;

  select string_agg(s.code || ' (' || s.last_invoice || ')', ', ' order by s.k) into v_bad
  from pg_temp.settle_codes s where s.last_invoice > p_date;
  if v_bad is not null then
    raise exception 'PETRO_WALLET_SETTLEMENT_BEFORE_INVOICE' using hint = v_bad;
  end if;

  select string_agg(s.code, ', ' order by s.k) into v_bad
  from pg_temp.settle_codes s where s.current_id is not null and s.current_date <> p_date;
  if v_bad is not null and v_note is null then
    raise exception 'PETRO_WALLET_REASON_REQUIRED' using hint = v_bad;
  end if;

  insert into public.petroapp_settlement_dates (provider, deduction_code, settled_on, note, batch_id, replaces)
  select p_provider, s.code, p_date, v_note, v_batch, s.current_id
  from pg_temp.settle_codes s
  where s.current_id is null or s.current_date <> p_date
  order by s.n nulls first, s.k;

  select coalesce(jsonb_agg(s.code order by s.n nulls first, s.k) filter (where s.current_id is null or s.current_date <> p_date), '[]'::jsonb),
         coalesce(jsonb_agg(s.code order by s.n nulls first, s.k) filter (where s.current_id is not null and s.current_date = p_date), '[]'::jsonb)
    into v_set, v_same
  from pg_temp.settle_codes s;

  if v_range then
    select coalesce(jsonb_agg(v_prefix || g.n order by g.n), '[]'::jsonb) into v_miss
    from generate_series(v_lo, v_hi) as g (n)
    where not exists (select 1 from pg_temp.settle_codes s where s.n = g.n);
  end if;

  return jsonb_build_object('batch', v_batch, 'set', v_set, 'unchanged', v_same, 'missing', v_miss);
end;
$$;

revoke all on function public.petroapp_wallet_set_settlement_date(text, text, date, text, text) from public, anon;
grant execute on function public.petroapp_wallet_set_settlement_date(text, text, date, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
