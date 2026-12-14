begin;

-- =====================================================================
-- 069  PetroApp Wallet: edit a recharge, with a full edit history
--      (تعديل شحنة في محفظة PetroApp مع سجل كامل لكل تعديل)
--
--  066 made petroapp_wallet_entries append-only.  069 keeps that principle by logging:
--  every change to an entry writes one row per changed field to a history table that
--  nobody can change or delete.
--
--  New objects (ADDITIVE):
--    petroapp_wallet_entry_history    entry, when, who, field, old value, new value, reason
--                                     (required).  Append-only for everyone.
--    petroapp_wallet_entries          + opening_correction (boolean, default false): an
--                                     adjustment that corrects the opening balance (the
--                                     "Wallet opening balance" card adds it to the opening).
--    petroapp_wallet_edit_recharge(entry_id, changes jsonb, reason)   admin only
--    petroapp_wallet_add_opening_correction(amount, note)             admin only
--
--  What may change in an entry (anything else is refused, and DELETE stays blocked):
--    * a RECHARGE: amount (> 0, 2 decimals), entry_date (>= opening date, not in the
--      future), request_number (not empty, still unique), payment_reference, method.
--      Opening balance and adjustments never: they stay corrected by adjustments.
--    * an adjustment ON THE OPENING DATE may be marked as an opening correction (once).
--    * an entry whose author is missing (created_by is null) may get its author filled in
--      once (the 4 recharges added by SQL on 5 Dec, fixed below).
--  Every change needs a reason (setting petroapp_wallet.edit_reason, set by the functions;
--  in the SQL editor: select set_config('petroapp_wallet.edit_reason', 'why', true);).
--  The app has no direct write access to the table: admins edit through the function.
--
--  One-time data fixes, each logged in the history with its reason:
--    a) the +399.26 adjustment of 1 Nov is marked as the opening correction
--       (only if exactly one such adjustment exists);
--    b) the 4 recharges added by SQL on 5 Dec with "hossam@gbe.sa" and no user get
--       "hossam@gbe.sa.com" and that account's user id (only if the account exists).
--  No amount changes: the balance is the same before and after 069.
--
--  ONE transaction: if anything fails, nothing changes.
--  Needs 066 (PetroApp wallet).  Run BEFORE merging the wallet-recharge-edit branch.
-- =====================================================================

do $$
begin
  if to_regclass('public.petroapp_wallet_entries') is null then
    raise exception 'STOP: 066 (PetroApp wallet) is not installed.';
  end if;
  if to_regclass('public.petroapp_wallet_entry_history') is not null then
    raise exception 'STOP: 069 is already installed (petroapp_wallet_entry_history exists).';
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) History table (append-only for everyone)
-- ---------------------------------------------------------------------

create table public.petroapp_wallet_entry_history (
  id                bigint generated always as identity primary key,
  entry_id          uuid not null references public.petroapp_wallet_entries (id),
  provider          text not null,
  changed_at        timestamptz not null default now(),
  changed_by        uuid default auth.uid(),
  -- the app user's email; a change made in the SQL editor shows "SQL: <database user>"
  changed_by_email  text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user),
  field             text not null check (field in (
                      'amount', 'entry_date', 'request_number', 'payment_reference', 'method',
                      'opening_correction', 'created_by', 'created_by_email')),
  old_value         text,
  new_value         text,
  reason            text not null check (btrim(reason) <> '')
);
create index petroapp_wallet_entry_history_entry on public.petroapp_wallet_entry_history (entry_id, changed_at);
create index petroapp_wallet_entry_history_when  on public.petroapp_wallet_entry_history (provider, changed_at);

create trigger petroapp_wallet_entry_history_append_only before update or delete on public.petroapp_wallet_entry_history
  for each row execute function private.petroapp_wallet_append_only();
create trigger petroapp_wallet_entry_history_no_truncate before truncate on public.petroapp_wallet_entry_history
  for each statement execute function private.petroapp_wallet_append_only();

alter table public.petroapp_wallet_entry_history enable row level security;
revoke all on public.petroapp_wallet_entry_history from public, anon, authenticated;
grant select on public.petroapp_wallet_entry_history to authenticated;
create policy "petroapp wallet read entry history" on public.petroapp_wallet_entry_history
  for select to authenticated using (private.petroapp_wallet_can_read());


-- ---------------------------------------------------------------------
-- 2) Opening correction flag (adding a column changes no row and fires no trigger)
-- ---------------------------------------------------------------------

alter table public.petroapp_wallet_entries
  add column opening_correction boolean not null default false,
  add constraint petroapp_wallet_opening_correction_is_adjustment
    check (not opening_correction or entry_type = 'adjustment');


-- ---------------------------------------------------------------------
-- 3) The guard: replaces "no update at all" with "only these changes, with a reason"
-- ---------------------------------------------------------------------

-- The fields an edit may touch, as text (for comparing and for the history).
create function private.petroapp_wallet_entry_fields(e public.petroapp_wallet_entries)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'amount', e.amount::text, 'entry_date', e.entry_date::text, 'request_number', e.request_number,
    'payment_reference', e.payment_reference, 'method', e.method,
    'opening_correction', e.opening_correction::text, 'created_by', e.created_by::text, 'created_by_email', e.created_by_email)
$$;

create function private.petroapp_wallet_entry_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason   text := nullif(btrim(coalesce(current_setting('petroapp_wallet.edit_reason', true), '')), '');
  v_old      jsonb;
  v_new      jsonb;
  v_details  boolean;
  v_flag     boolean;
  v_author   boolean;
  v_opening  date;
  k          text;
begin
  if tg_op = 'DELETE' then
    raise exception 'PETRO_WALLET_APPEND_ONLY'
      using hint = 'Entries cannot be deleted. Add an adjustment with a reason instead.';
  end if;

  -- tidy the text fields the same way the insert does
  new.request_number    := nullif(btrim(coalesce(new.request_number, '')), '');
  new.payment_reference := nullif(btrim(coalesce(new.payment_reference, '')), '');
  new.method            := nullif(btrim(coalesce(new.method, '')), '');

  -- every column outside the editable fields must stay exactly as it was
  v_old := to_jsonb(old) - array['amount', 'entry_date', 'request_number', 'payment_reference', 'method',
                                 'opening_correction', 'created_by', 'created_by_email'];
  v_new := to_jsonb(new) - array['amount', 'entry_date', 'request_number', 'payment_reference', 'method',
                                 'opening_correction', 'created_by', 'created_by_email'];
  if v_old is distinct from v_new then
    raise exception 'PETRO_WALLET_APPEND_ONLY'
      using hint = 'Only a recharge''s amount, date, request number, payment reference and method can be edited.';
  end if;

  v_details := (new.amount, new.entry_date, new.request_number, new.payment_reference, new.method)
               is distinct from (old.amount, old.entry_date, old.request_number, old.payment_reference, old.method);
  v_flag    := new.opening_correction is distinct from old.opening_correction;
  v_author  := (new.created_by, new.created_by_email) is distinct from (old.created_by, old.created_by_email);

  if not (v_details or v_flag or v_author) then
    return new;                       -- nothing changed: nothing to log
  end if;

  -- an app user must be an admin (the SQL editor has no app user)
  if auth.uid() is not null and not coalesce(private.is_admin(), false) then
    raise exception 'PETRO_WALLET_ADMIN_ONLY' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'PETRO_WALLET_REASON_REQUIRED';
  end if;

  select e.entry_date into v_opening
  from public.petroapp_wallet_entries e
  where e.provider = old.provider and e.entry_type = 'opening_balance';

  if v_details then
    if old.entry_type <> 'recharge' then
      raise exception 'PETRO_WALLET_ONLY_RECHARGE_EDITABLE';
    end if;
    if new.amount is null then
      raise exception 'PETRO_WALLET_AMOUNT_REQUIRED';
    end if;
    if new.amount <= 0 then
      raise exception 'PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE';
    end if;
    if new.entry_date is null then
      raise exception 'PETRO_WALLET_DATE_REQUIRED';
    end if;
    if new.entry_date > private.petroapp_wallet_today() then
      raise exception 'PETRO_WALLET_FUTURE_DATE';
    end if;
    if new.entry_date < v_opening then
      raise exception 'PETRO_WALLET_BEFORE_OPENING' using hint = v_opening::text;
    end if;
    if new.request_number is null then
      raise exception 'PETRO_WALLET_REQUEST_NUMBER_REQUIRED';
    end if;
    if exists (
      select 1 from public.petroapp_wallet_entries e
      where e.provider = old.provider and e.id <> old.id
        and lower(btrim(e.request_number)) = lower(new.request_number)
    ) then
      raise exception 'PETRO_WALLET_DUPLICATE_REQUEST_NUMBER' using hint = new.request_number;
    end if;
  end if;

  -- marking: only an adjustment dated on the opening date, only false -> true
  if v_flag and not (old.entry_type = 'adjustment' and old.entry_date = v_opening
                     and not old.opening_correction and new.opening_correction) then
    raise exception 'PETRO_WALLET_NOT_OPENING_CORRECTION'
      using hint = 'Only an adjustment dated on the opening date can be marked as an opening correction, once.';
  end if;

  -- the author: filled in once, only when it was missing
  if v_author and (old.created_by is not null or new.created_by is null) then
    raise exception 'PETRO_WALLET_APPEND_ONLY'
      using hint = 'Who added an entry can only be filled in when it is missing.';
  end if;

  -- one history row per changed field
  v_old := private.petroapp_wallet_entry_fields(old);
  v_new := private.petroapp_wallet_entry_fields(new);
  for k in select jsonb_object_keys(v_new) loop
    if (v_old ->> k) is distinct from (v_new ->> k) then
      insert into public.petroapp_wallet_entry_history (entry_id, provider, field, old_value, new_value, reason)
      values (old.id, old.provider, k, v_old ->> k, v_new ->> k, v_reason);
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function private.petroapp_wallet_entry_guard() from public, anon, authenticated;
revoke all on function private.petroapp_wallet_entry_fields(public.petroapp_wallet_entries) from public, anon, authenticated;

drop trigger petroapp_wallet_entries_append_only on public.petroapp_wallet_entries;
create trigger petroapp_wallet_entries_guard before update or delete on public.petroapp_wallet_entries
  for each row execute function private.petroapp_wallet_entry_guard();
-- (petroapp_wallet_entries_no_truncate from 066 stays)


-- ---------------------------------------------------------------------
-- 4) Functions (admin only)
-- ---------------------------------------------------------------------

-- Edit a recharge.  p_changes holds only the fields to change, e.g.
--   {"amount": 2500, "entry_date": "2026-12-01", "request_number": "1254304",
--    "payment_reference": "PI1DTG0Y6HCR", "method": "Al Rajhi bank"}
-- Returns {changed: <fields changed>, checks_after: <reconciliation checks on or after the
-- earlier of the old and new date>, recheck_from: <the first of those checks' date>}.
create function public.petroapp_wallet_edit_recharge(p_entry_id uuid, p_changes jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  v_old     public.petroapp_wallet_entries;
  v_new     public.petroapp_wallet_entries;
  v_bad     text;
  v_amount  numeric;
  v_date    date;
  v_changed integer;
  v_from    date;
  v_checks  integer;
  v_first   date;
begin
  perform private.petroapp_wallet_require_admin();
  if v_reason is null then
    raise exception 'PETRO_WALLET_REASON_REQUIRED';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb then
    raise exception 'PETRO_WALLET_EDIT_NOTHING_CHANGED';
  end if;
  select k into v_bad from jsonb_object_keys(p_changes) k
  where k not in ('amount', 'entry_date', 'request_number', 'payment_reference', 'method') limit 1;
  if v_bad is not null then
    raise exception 'PETRO_WALLET_EDIT_BAD_FIELD' using hint = v_bad;
  end if;

  select * into v_old from public.petroapp_wallet_entries e where e.id = p_entry_id for update;
  if not found then
    raise exception 'PETRO_WALLET_ENTRY_NOT_FOUND';
  end if;
  if v_old.entry_type <> 'recharge' then
    raise exception 'PETRO_WALLET_ONLY_RECHARGE_EDITABLE';
  end if;

  v_amount := v_old.amount;
  if p_changes ? 'amount' then
    if coalesce(p_changes ->> 'amount', '') !~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' then
      raise exception 'PETRO_WALLET_AMOUNT_REQUIRED';
    end if;
    v_amount := (p_changes ->> 'amount')::numeric;
    if v_amount <> round(v_amount, 2) then
      raise exception 'PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS';
    end if;
  end if;
  v_date := v_old.entry_date;
  if p_changes ? 'entry_date' then
    if coalesce(p_changes ->> 'entry_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'PETRO_WALLET_DATE_REQUIRED';
    end if;
    v_date := (p_changes ->> 'entry_date')::date;
  end if;

  perform set_config('petroapp_wallet.edit_reason', v_reason, true);
  update public.petroapp_wallet_entries e set
    amount            = v_amount,
    entry_date        = v_date,
    request_number    = case when p_changes ? 'request_number'    then p_changes ->> 'request_number'    else e.request_number end,
    payment_reference = case when p_changes ? 'payment_reference' then p_changes ->> 'payment_reference' else e.payment_reference end,
    method            = case when p_changes ? 'method'            then p_changes ->> 'method'            else e.method end
  where e.id = p_entry_id
  returning * into v_new;
  perform set_config('petroapp_wallet.edit_reason', '', true);

  select count(*) into v_changed
  from jsonb_each_text(private.petroapp_wallet_entry_fields(v_old)) o
  join jsonb_each_text(private.petroapp_wallet_entry_fields(v_new)) n using (key)
  where o.value is distinct from n.value;
  if v_changed = 0 then
    raise exception 'PETRO_WALLET_EDIT_NOTHING_CHANGED';
  end if;

  v_from := least(v_old.entry_date, v_new.entry_date);
  select count(*), min(c.checked_on) into v_checks, v_first
  from public.petroapp_wallet_checks c
  where c.provider = v_old.provider and c.checked_on >= v_from;

  return jsonb_build_object('changed', v_changed, 'checks_after', v_checks, 'recheck_from', v_first);
end;
$$;

-- An adjustment that corrects the opening balance: dated on the opening date, marked.
create function public.petroapp_wallet_add_opening_correction(p_amount numeric, p_note text, p_provider text default 'PetroApp')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_opening date;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
  v_id      uuid;
begin
  perform private.petroapp_wallet_require_admin();
  select e.entry_date into v_opening
  from public.petroapp_wallet_entries e
  where e.provider = p_provider and e.entry_type = 'opening_balance';
  if v_opening is null then
    raise exception 'PETRO_WALLET_NO_OPENING_BALANCE';
  end if;
  if p_amount is null then
    raise exception 'PETRO_WALLET_AMOUNT_REQUIRED';
  end if;
  if p_amount = 0 then
    raise exception 'PETRO_WALLET_AMOUNT_MUST_NOT_BE_ZERO';
  end if;
  if p_amount <> round(p_amount, 2) then
    raise exception 'PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS';
  end if;
  if v_note is null then
    raise exception 'PETRO_WALLET_REASON_REQUIRED';
  end if;
  insert into public.petroapp_wallet_entries (provider, entry_type, amount, entry_date, note, source, opening_correction)
  values (p_provider, 'adjustment', p_amount, v_opening, v_note, 'manual', true)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.petroapp_wallet_edit_recharge(uuid, jsonb, text) from public, anon;
revoke all on function public.petroapp_wallet_add_opening_correction(numeric, text, text) from public, anon;
grant execute on function public.petroapp_wallet_edit_recharge(uuid, jsonb, text) to authenticated;
grant execute on function public.petroapp_wallet_add_opening_correction(numeric, text, text) to authenticated;


-- ---------------------------------------------------------------------
-- 5) One-time data fixes (logged in the history; no amount changes)
-- ---------------------------------------------------------------------

do $$
declare
  v_opening date;
  v_ids     uuid[];
  v_user    uuid;
  v_n       integer;
begin
  select e.entry_date into v_opening
  from public.petroapp_wallet_entries e
  where e.provider = 'PetroApp' and e.entry_type = 'opening_balance';

  -- a) the +399.26 opening correction of 1 Nov
  select array_agg(e.id) into v_ids
  from public.petroapp_wallet_entries e
  where e.provider = 'PetroApp' and e.entry_type = 'adjustment'
    and e.entry_date = v_opening and e.amount = 399.26;
  if coalesce(array_length(v_ids, 1), 0) = 1 then
    perform set_config('petroapp_wallet.edit_reason',
      '069: marked as the opening balance correction (PetroApp official opening balance 18,645.207)', true);
    update public.petroapp_wallet_entries set opening_correction = true where id = v_ids[1];
    raise notice '069: opening correction marked (1 adjustment).';
  else
    raise notice '069: opening correction NOT marked (% matching adjustments, expected 1).', coalesce(array_length(v_ids, 1), 0);
  end if;

  -- b) the 4 recharges added by SQL on 5 Dec with a mistyped email and no user
  if to_regclass('auth.users') is not null then
    execute 'select id from auth.users where lower(email) = $1 limit 1' into v_user using 'hossam@gbe.sa.com';
  end if;
  if v_user is null then
    raise notice '069: "Added by" NOT fixed (no account hossam@gbe.sa.com).';
  else
    perform set_config('petroapp_wallet.edit_reason',
      '069: added by SQL on 5 Dec 2026 with a mistyped email (hossam@gbe.sa) and no user id', true);
    update public.petroapp_wallet_entries
    set created_by = v_user, created_by_email = 'hossam@gbe.sa.com'
    where provider = 'PetroApp' and created_by is null and lower(btrim(created_by_email)) = 'hossam@gbe.sa';
    get diagnostics v_n = row_count;
    raise notice '069: "Added by" fixed on % entries.', v_n;
  end if;
  perform set_config('petroapp_wallet.edit_reason', '', true);
end $$;

notify pgrst, 'reload schema';

commit;
