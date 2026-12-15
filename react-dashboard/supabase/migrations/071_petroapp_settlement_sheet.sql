begin;

-- =====================================================================
-- 071  PetroApp Wallet: the half-month settlement sheet (export, then import the codes)
--      (شيت تسديد السلف كل نص شهر: تصدير، وبعدين استيراد أكواد الخصم)
--
--  Drivers are settled every half-month (1-15, 16-end); supervisors once, at month end,
--  for the whole month.  The app exports the advances of a settlement as a workbook;
--  payroll fills one deduction code per person; the filled workbook is imported with
--  the settlement date.  071 stores each import as a batch and applies it at once.
--
--  New objects (ADDITIVE):
--    petroapp_settlement_batches          one row per import: type, period, settlement
--                                         date, file, export id and fingerprint,
--                                         totals, who, when.  Append-only.
--    petroapp_settlement_batch_invoices   every invoice of a batch with its code, NID
--                                         and cost at import.  An invoice is in one batch
--                                         at most.  Append-only.
--    petroapp_wallet_import_settlement(batch jsonb)   admin only, all or nothing
--
--  What an import does, in ONE transaction (one problem and nothing is saved):
--    * every invoice must still be PetroApp, "Being Processed", without a code, with
--      the same NID and cost as in the export, and dated in the settlement
--      (SUP Use only in the month-end settlement, for the whole month);
--    * codes: GBE-FD-LON-<number>; one code per person (NID) and one person per code;
--      never used before (on any invoice or in the settlement dates of 070);
--    * the settlement date is required, not in the future, not before the period end;
--    * December 2026 onward only: November and earlier are never changed by an import;
--    * then: deduction code and status "Added" on each invoice (the 066 status history
--      logs it), the batch and its invoices, and the settlement date of each code in
--      petroapp_settlement_dates (070), so the wallet shows the real date.
--
--  No data is changed by 071 itself.
--  ONE transaction: if anything fails, nothing changes.
--  Needs 066 (PetroApp wallet) and 070 (settlement dates).
--  Run BEFORE merging the settlement-sheet branch.
-- =====================================================================

do $$
begin
  if to_regclass('public.petroapp_wallet_entries') is null then
    raise exception 'STOP: 066 (PetroApp wallet) is not installed.';
  end if;
  if to_regclass('public.petroapp_settlement_dates') is null then
    raise exception 'STOP: 070 (settlement dates) is not installed.';
  end if;
  if to_regclass('public.petroapp_settlement_batches') is not null then
    raise exception 'STOP: 071 is already installed (petroapp_settlement_batches exists).';
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) Batches and their invoices (append-only for everyone)
-- ---------------------------------------------------------------------

create table public.petroapp_settlement_batches (
  id                uuid primary key default gen_random_uuid(),
  provider          text not null default 'PetroApp',
  kind              text not null check (kind in ('first_half', 'month_end')),
  period_from       date not null,
  period_to         date not null,
  settled_on        date not null,
  file_name         text,
  export_id         text,
  export_hash       text,
  codes             integer not null,
  invoices          integer not null,
  total             numeric not null,
  created_at        timestamptz not null default now(),
  created_by        uuid default auth.uid(),
  created_by_email  text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  check (period_from >= date '2026-12-01'),
  check (period_to >= period_from and settled_on >= period_to)
);
create index petroapp_settlement_batches_period on public.petroapp_settlement_batches (provider, period_from);

create table public.petroapp_settlement_batch_invoices (
  id              bigint generated always as identity primary key,
  batch_id        uuid not null references public.petroapp_settlement_batches (id),
  invoice_id      uuid not null unique,      -- one batch per invoice, ever
  invoice_number  text,
  entry_date      date,
  group_name      text,
  nid             text not null,
  deduction_code  text not null,
  cost            numeric
);
create index petroapp_settlement_batch_invoices_batch on public.petroapp_settlement_batch_invoices (batch_id);

create trigger petroapp_settlement_batches_append_only before update or delete on public.petroapp_settlement_batches
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_settlement_batches_no_truncate before truncate on public.petroapp_settlement_batches
  for each statement execute function private.petroapp_wallet_append_only();
create trigger petroapp_settlement_batch_invoices_append_only before update or delete on public.petroapp_settlement_batch_invoices
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_settlement_batch_invoices_no_truncate before truncate on public.petroapp_settlement_batch_invoices
  for each statement execute function private.petroapp_wallet_append_only();

alter table public.petroapp_settlement_batches enable row level security;
alter table public.petroapp_settlement_batch_invoices enable row level security;
revoke all on public.petroapp_settlement_batches, public.petroapp_settlement_batch_invoices from public, anon, authenticated;
grant select on public.petroapp_settlement_batches, public.petroapp_settlement_batch_invoices to authenticated;
create policy "petroapp settlement batches read" on public.petroapp_settlement_batches
  for select to authenticated using (private.petroapp_wallet_can_read());
create policy "petroapp settlement batch invoices read" on public.petroapp_settlement_batch_invoices
  for select to authenticated using (private.petroapp_wallet_can_read());


-- ---------------------------------------------------------------------
-- 2) The import
--    p_batch: { kind, period_from, period_to, settled_on, file_name, export_id, export_hash,
--               rows: [{ invoice_id, code, nid, cost, group }] }
--    Returns { batch, codes, invoices, total }.
-- ---------------------------------------------------------------------

create function public.petroapp_wallet_import_settlement(p_batch jsonb, p_provider text default 'PetroApp')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind    text := btrim(coalesce(p_batch ->> 'kind', ''));
  v_from    date;
  v_to      date;
  v_month1  date;
  v_month9  date;
  v_settled date;
  v_bad     text;
  v_id      uuid;
  v_codes   integer;
  v_count   integer;
  v_total   numeric;
begin
  perform private.petroapp_wallet_require_admin();

  -- the settlement
  begin
    v_from := (p_batch ->> 'period_from')::date;
    v_to := (p_batch ->> 'period_to')::date;
    v_settled := nullif(p_batch ->> 'settled_on', '')::date;
  exception when others then
    raise exception 'PETRO_WALLET_SETTLE_PERIOD_INVALID';
  end;
  if v_from is null or v_to is null or v_kind not in ('first_half', 'month_end') then
    raise exception 'PETRO_WALLET_SETTLE_PERIOD_INVALID';
  end if;
  v_month1 := date_trunc('month', v_from)::date;
  v_month9 := (v_month1 + interval '1 month - 1 day')::date;
  if (v_kind = 'first_half' and (v_from <> v_month1 or v_to <> v_month1 + 14))
     or (v_kind = 'month_end' and (v_from <> v_month1 + 15 or v_to <> v_month9)) then
    raise exception 'PETRO_WALLET_SETTLE_PERIOD_INVALID';
  end if;
  if v_from < date '2026-12-01' then
    raise exception 'PETRO_WALLET_SETTLE_BEFORE_DECEMBER';
  end if;
  if v_settled is null then
    raise exception 'PETRO_WALLET_DATE_REQUIRED';
  end if;
  if v_settled > private.petroapp_wallet_today() then
    raise exception 'PETRO_WALLET_FUTURE_DATE';
  end if;
  if v_settled < v_to then
    raise exception 'PETRO_WALLET_SETTLE_DATE_BEFORE_PERIOD_END' using hint = v_to::text;
  end if;

  -- the rows
  if jsonb_typeof(p_batch -> 'rows') is distinct from 'array' or jsonb_array_length(p_batch -> 'rows') = 0 then
    raise exception 'PETRO_WALLET_SETTLE_NO_ROWS';
  end if;

  drop table if exists pg_temp.settle_rows;
  create temporary table pg_temp.settle_rows on commit drop as
  select (x ->> 'invoice_id')::uuid as invoice_id,
         upper(btrim(coalesce(x ->> 'code', ''))) as code,
         btrim(coalesce(x ->> 'nid', '')) as nid,
         (x ->> 'cost')::numeric as cost,
         nullif(btrim(coalesce(x ->> 'group', '')), '') as group_name
  from jsonb_array_elements(p_batch -> 'rows') as x;

  select string_agg(distinct s.code, ', ') into v_bad from pg_temp.settle_rows s where s.code !~ '^GBE-FD-LON-[0-9]+$';
  if v_bad is not null or exists (select 1 from pg_temp.settle_rows where code = '') then
    raise exception 'PETRO_WALLET_SETTLE_CODE_FORMAT' using hint = coalesce(v_bad, '(empty)');
  end if;
  select string_agg(i, ', ') into v_bad from (
    select s.invoice_id::text as i from pg_temp.settle_rows s group by s.invoice_id having count(*) > 1) d;
  if v_bad is not null then
    raise exception 'PETRO_WALLET_SETTLE_DUPLICATE_INVOICE' using hint = v_bad;
  end if;
  select string_agg(c, ', ') into v_bad from (
    select s.code as c from pg_temp.settle_rows s group by s.code having count(distinct s.nid) > 1) d;
  if v_bad is not null then
    raise exception 'PETRO_WALLET_SETTLE_CODE_DUPLICATE' using hint = v_bad;
  end if;
  select string_agg(n, ', ') into v_bad from (
    select s.nid as n from pg_temp.settle_rows s group by s.nid having count(distinct s.code) > 1) d;
  if v_bad is not null or exists (select 1 from pg_temp.settle_rows where nid = '') then
    raise exception 'PETRO_WALLET_SETTLE_NID_TWO_CODES' using hint = coalesce(v_bad, '(no NID)');
  end if;
  select string_agg(distinct s.code, ', ') into v_bad
  from pg_temp.settle_rows s
  where exists (select 1 from public.fuel_invoice_records r where upper(btrim(r.deduction_code)) = s.code)
     or exists (select 1 from public.petroapp_settlement_dates d where d.code_key = s.code);
  if v_bad is not null then
    raise exception 'PETRO_WALLET_SETTLE_CODE_USED' using hint = v_bad;
  end if;

  -- every invoice exactly as exported (locked until the end of the transaction)
  perform 1 from public.fuel_invoice_records r
  where r.id in (select invoice_id from pg_temp.settle_rows) for update;

  select string_agg(coalesce(r.invoice_number, s.invoice_id::text), ', ') into v_bad
  from pg_temp.settle_rows s
  left join public.fuel_invoice_records r on r.id = s.invoice_id
  where r.id is null
     or r.data_source is distinct from p_provider
     or btrim(coalesce(r.status, '')) <> 'Being Processed'
     or nullif(btrim(r.deduction_code), '') is not null
     or btrim(coalesce(r.nid, '')) <> s.nid
     or round(coalesce(r.cost, 0), 3) <> round(coalesce(s.cost, 0), 3)
     or btrim(coalesce(r.use_type, '')) not in ('DA Use', 'FDP use', 'SUP Use')
     or (btrim(r.use_type) = 'SUP Use' and (v_kind <> 'month_end' or r.entry_date not between v_month1 and v_month9))
     or (btrim(r.use_type) <> 'SUP Use' and r.entry_date not between v_from and v_to)
     or exists (select 1 from public.petroapp_settlement_batch_invoices b where b.invoice_id = s.invoice_id);
  if v_bad is not null then
    raise exception 'PETRO_WALLET_SETTLE_INVOICE_CHANGED' using hint = v_bad;
  end if;

  select count(distinct s.code), count(*), coalesce(sum(s.cost), 0) into v_codes, v_count, v_total from pg_temp.settle_rows s;

  insert into public.petroapp_settlement_batches
    (provider, kind, period_from, period_to, settled_on, file_name, export_id, export_hash, codes, invoices, total)
  values (p_provider, v_kind, v_from, v_to, v_settled, nullif(btrim(p_batch ->> 'file_name'), ''),
          nullif(btrim(p_batch ->> 'export_id'), ''), nullif(btrim(p_batch ->> 'export_hash'), ''), v_codes, v_count, v_total)
  returning id into v_id;

  insert into public.petroapp_settlement_batch_invoices (batch_id, invoice_id, invoice_number, entry_date, group_name, nid, deduction_code, cost)
  select v_id, s.invoice_id, r.invoice_number, r.entry_date, s.group_name, s.nid, s.code, r.cost
  from pg_temp.settle_rows s join public.fuel_invoice_records r on r.id = s.invoice_id;

  update public.fuel_invoice_records r
     set deduction_code = s.code, status = 'Added', updated_at = now()
    from pg_temp.settle_rows s
   where r.id = s.invoice_id;

  -- the real settlement date of each code (070), with this batch
  insert into public.petroapp_settlement_dates (provider, deduction_code, settled_on, note, batch_id)
  select distinct p_provider, s.code, v_settled,
         'Settlement import ' || to_char(v_from, 'YYYY-MM-DD') || ' to ' || to_char(v_to, 'YYYY-MM-DD')
           || coalesce(' (' || nullif(btrim(p_batch ->> 'file_name'), '') || ')', ''),
         v_id
  from pg_temp.settle_rows s;

  return jsonb_build_object('batch', v_id, 'codes', v_codes, 'invoices', v_count, 'total', v_total);
end;
$$;

revoke all on function public.petroapp_wallet_import_settlement(jsonb, text) from public, anon;
grant execute on function public.petroapp_wallet_import_settlement(jsonb, text) to authenticated;

notify pgrst, 'reload schema';

commit;
