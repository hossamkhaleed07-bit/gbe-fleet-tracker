begin;

-- =====================================================================
-- 068_rollback.sql   Removes everything 068_petroapp_service_invoices.sql added, and puts
-- back the 066 versions of petroapp_wallet_summary and petroapp_wallet_statement.
--
-- * If a service invoice was already saved, this STOPS: its reversing adjustment stays in
--   the wallet (append-only) and the balance would jump up by the invoice's total.
--   To remove them anyway, export them first, uncomment the set_config line below and run
--   again; then add an adjustment for each service invoice by hand.
-- * Recharges, adjustments, fuel invoices and oil changes are not deleted.  The two new
--   columns on petroapp_wallet_entries and oil_changes are dropped (their links are lost).
-- ONE transaction.
-- =====================================================================

-- select set_config('petroapp_wallet.drop_services', 'yes', true);

do $$
begin
  if to_regclass('public.petroapp_service_invoices') is null then
    raise exception 'STOP: 068 is not installed (petroapp_service_invoices not found).';
  end if;
  if coalesce(current_setting('petroapp_wallet.drop_services', true), '') <> 'yes'
     and exists (select 1 from public.petroapp_service_invoices) then
    raise exception 'STOP: service invoices were already saved. Export them first, then see the top of this file.';
  end if;
end $$;

drop function if exists public.petroapp_service_invoice_add(jsonb, jsonb, uuid, text, jsonb, text);
drop function if exists public.petroapp_service_invoice_void(uuid, text);
drop function if exists public.petroapp_service_invoice_attach_pdf(uuid, text);
drop function if exists public.petroapp_service_oil_matches(text, date, numeric);

-- the 066 summary and statement (the statement keeps its signature; the summary too)
drop function if exists public.petroapp_wallet_summary(text);
drop function if exists public.petroapp_wallet_statement(text);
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

drop function if exists private.petroapp_services(text);

drop index if exists public.oil_changes_service_invoice_unique;
alter table public.oil_changes drop column if exists service_invoice_id;
drop index if exists public.petroapp_wallet_reversed_once;
alter table public.petroapp_wallet_entries drop column if exists service_invoice_id;
alter table public.petroapp_wallet_entries drop column if exists reverses_entry_id;

drop table if exists public.petroapp_service_invoice_voids;
drop table if exists public.petroapp_service_invoice_lines;
drop table if exists public.petroapp_service_invoices;
drop function if exists private.petroapp_service_invoice_guard();

do $$
begin
  if to_regclass('storage.buckets') is null then
    return;
  end if;
  execute 'drop policy if exists "petroapp service pdf: read" on storage.objects';
  execute 'drop policy if exists "petroapp service pdf: admin upload" on storage.objects';
  -- the bucket and its files are kept (Supabase does not let SQL delete stored files)
end $$;

do $$
declare
  f text;
begin
  foreach f in array array['public.petroapp_wallet_summary(text)', 'public.petroapp_wallet_statement(text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
