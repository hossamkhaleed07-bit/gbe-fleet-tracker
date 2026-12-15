begin;

-- =====================================================================
-- 072  DA Directory: add and edit the names of the driver directory from the dashboard
--      (دليل السواقين: إضافة وتعديل الأسماء من البرنامج)
--
--  public.fuel_invoice_da_directory (NID -> English name) is what the invoice trigger
--  (054) uses to fill DA Name when an invoice is saved; an NID that is not in it gets
--  'N/A'.  Until now it could only be edited in Supabase.
--
--  New objects (ADDITIVE; no row of the directory is changed):
--    unique index on fuel_invoice_da_directory.national_id   (skipped if one already exists;
--                                          072 STOPS if the table has duplicate NIDs)
--    fuel_invoice_da_directory_history     every change: who, when, NID, field, old -> new,
--                                          how many invoices got the name.  Append-only.
--    da_directory_save(nid, name, arabic, mode, partner_ids)   admin only: add one NID or edit
--                                          its names and partner IDs (saee, imile_lms, imile_adm,
--                                          jnt, noon, ajex, naqel, landmark, jdl; optional)
--    da_directory_rules()                  what the page must ask for (is the Arabic name required)
--    da_directory_import(rows, file_name)          admin only: a whole Excel file at once
--
--  Rules: a NEW NID is exactly 10 digits and not in the directory yet; the English name is
--  required; nothing is deleted; an NID is never changed.  The fleet manager stays
--  read-only (no write policy is added: writes go through the two functions only).
--
--  Invoices: after a name is added or changed, every invoice of that NID (any data source)
--  whose DA Name is 'N/A' or the old name gets the new name, in the same transaction.
--  Nothing else on the invoice changes (not even updated_at).  The number is logged.
--
--  No data is changed by 072 itself.  ONE transaction.
--  Run BEFORE merging the da-directory branch.
-- =====================================================================

do $$
begin
  if to_regclass('public.fuel_invoice_da_directory') is null then
    raise exception 'STOP: public.fuel_invoice_da_directory not found.';
  end if;
  if to_regclass('public.fuel_invoice_da_directory_history') is not null then
    raise exception 'STOP: 072 is already installed (fuel_invoice_da_directory_history exists).';
  end if;
  if exists (select 1 from public.fuel_invoice_da_directory group by national_id having count(*) > 1) then
    raise exception 'STOP: the directory has duplicate NIDs (072_verify.sql query 0e lists them). Fix them first; nothing was changed.';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.fuel_invoice_da_directory'::regclass and not a.attisdropped
         and a.attname = any (array['saee_id', 'imile_lms_id', 'imile_adm_id', 'jnt_id', 'noon_id', 'ajex_id', 'naqel_id', 'landmark_id', 'jdl_id'])
         and format_type(a.atttypid, a.atttypmod) in ('text', 'character varying')) <> 9 then
    raise exception 'STOP: the directory does not have the 9 partner ID columns as text (072_verify.sql query 0c).';
  end if;
end $$;

-- One row per NID from now on (skipped if the table already has a unique key on national_id).
do $$
begin
  if not exists (
    select 1 from pg_index i
    where i.indrelid = 'public.fuel_invoice_da_directory'::regclass and i.indisunique and i.indnatts = 1
      and i.indkey[0] = (select attnum from pg_attribute where attrelid = 'public.fuel_invoice_da_directory'::regclass and attname = 'national_id')) then
    create unique index fuel_invoice_da_directory_national_id_uniq on public.fuel_invoice_da_directory (national_id);
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1) The change log (append-only for everyone)
-- ---------------------------------------------------------------------

create table public.fuel_invoice_da_directory_history (
  id                bigint generated always as identity primary key,
  national_id       text not null,
  change            text not null check (change in ('insert', 'update')),
  field             text not null check (field in ('english_name', 'arabic_name', 'saee_id', 'imile_lms_id', 'imile_adm_id', 'jnt_id',
                                                     'noon_id', 'ajex_id', 'naqel_id', 'landmark_id', 'jdl_id')),
  old_value         text,
  new_value         text,
  invoices_updated  integer not null default 0,
  source            text not null default 'form' check (source in ('form', 'import')),
  batch_id          uuid,
  file_name         text,
  changed_at        timestamptz not null default now(),
  changed_by        uuid default auth.uid(),
  changed_by_email  text default coalesce(auth.jwt() ->> 'email', 'SQL: ' || session_user)
);
create index fuel_invoice_da_directory_history_nid on public.fuel_invoice_da_directory_history (national_id, changed_at);

create function private.da_directory_append_only() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'DA_DIRECTORY_APPEND_ONLY';
end;
$$;
revoke all on function private.da_directory_append_only() from public, anon, authenticated;

create trigger fuel_invoice_da_directory_history_append_only before update or delete on public.fuel_invoice_da_directory_history
  for each row execute function private.da_directory_append_only();
create trigger fuel_invoice_da_directory_history_no_truncate before truncate on public.fuel_invoice_da_directory_history
  for each statement execute function private.da_directory_append_only();

alter table public.fuel_invoice_da_directory_history enable row level security;
revoke all on public.fuel_invoice_da_directory_history from public, anon, authenticated;
grant select on public.fuel_invoice_da_directory_history to authenticated;
create policy "da directory history read" on public.fuel_invoice_da_directory_history
  for select to authenticated using ((private.is_admin() or private.is_fleet_manager()) and not private.is_viewer());


-- ---------------------------------------------------------------------
-- 2) Saving one NID (used by both functions)
--    p_mode: add (the NID must be new) | edit (it must exist) | upsert (the import)
--    p_arabic: null or empty = keep the Arabic name as it is
--    p_partner: { saee_id: "...", ... }  a key that is there sets the ID (empty clears it);
--               a key that is not there keeps it; null keeps them all
--    Returns { national_id, change: insert | update | same, invoices_updated }
-- ---------------------------------------------------------------------

create function private.da_directory_arabic_required() returns boolean
language sql stable
security definer
set search_path = ''
as $$
  select coalesce((select a.attnotnull from pg_attribute a
                    where a.attrelid = 'public.fuel_invoice_da_directory'::regclass and a.attname = 'arabic_name' and not a.attisdropped), false);
$$;
revoke all on function private.da_directory_arabic_required() from public, anon, authenticated;

-- partner IDs: set the keys that are there, log every change; returns whether anything changed
create function private.da_directory_partner_ids(p_nid text, p_partner jsonb, p_change text,
                                                 p_source text, p_batch uuid, p_file text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key   text;
  v_new   text;
  v_prev  text;
  v_any   boolean := false;
begin
  if p_partner is null or jsonb_typeof(p_partner) <> 'object' then
    return false;
  end if;
  foreach v_key in array array['saee_id', 'imile_lms_id', 'imile_adm_id', 'jnt_id', 'noon_id', 'ajex_id', 'naqel_id', 'landmark_id', 'jdl_id'] loop
    continue when not (p_partner ? v_key);
    v_new := nullif(btrim(coalesce(p_partner ->> v_key, '')), '');
    execute format('select %I from public.fuel_invoice_da_directory where national_id = $1', v_key) into v_prev using p_nid;
    continue when v_prev is not distinct from v_new;
    execute format('update public.fuel_invoice_da_directory set %I = $1 where national_id = $2', v_key) using v_new, p_nid;
    insert into public.fuel_invoice_da_directory_history (national_id, change, field, old_value, new_value, source, batch_id, file_name)
    values (p_nid, p_change, v_key, v_prev, v_new, p_source, p_batch, p_file);
    v_any := true;
  end loop;
  return v_any;
end;
$$;
revoke all on function private.da_directory_partner_ids(text, jsonb, text, text, uuid, text) from public, anon, authenticated;

create function private.da_directory_apply(p_nid text, p_name text, p_arabic text, p_mode text,
                                           p_source text, p_batch uuid, p_file text, p_partner jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nid     text := btrim(coalesce(p_nid, ''));
  v_name    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_arabic  text := nullif(btrim(regexp_replace(coalesce(p_arabic, ''), '\s+', ' ', 'g')), '');
  v_old     record;
  v_found   boolean;
  v_count   integer := 0;
  v_col     text;
  v_partner boolean;
begin
  if v_name = '' then
    raise exception 'DA_DIRECTORY_NAME_REQUIRED' using hint = v_nid;
  end if;
  if v_name = 'N/A' then
    raise exception 'DA_DIRECTORY_NAME_REQUIRED' using hint = v_nid;
  end if;

  select d.english_name, d.arabic_name into v_old
  from public.fuel_invoice_da_directory d where d.national_id = v_nid
  for update;
  v_found := found;

  if not v_found then
    if p_mode = 'edit' then
      raise exception 'DA_DIRECTORY_NID_NOT_FOUND' using hint = v_nid;
    end if;
    if v_nid !~ '^[0-9]{10}$' then
      raise exception 'DA_DIRECTORY_NID_INVALID' using hint = v_nid;
    end if;
    if v_arabic is null and private.da_directory_arabic_required() then
      raise exception 'DA_DIRECTORY_ARABIC_REQUIRED' using hint = v_nid;
    end if;
    begin
      insert into public.fuel_invoice_da_directory (national_id, english_name, arabic_name, created_at)
      values (v_nid, v_name, v_arabic, now());
    exception when not_null_violation then
      -- a column the live table requires (072_verify.sql query 0c lists them)
      get stacked diagnostics v_col = column_name;
      raise exception 'DA_DIRECTORY_COLUMN_REQUIRED' using hint = coalesce(v_col, '?');
    when unique_violation then
      raise exception 'DA_DIRECTORY_NID_EXISTS' using hint = v_nid;
    end;
    update public.fuel_invoice_records r set da_name = v_name
     where btrim(r.nid) = v_nid and btrim(coalesce(r.da_name, '')) = 'N/A';
    get diagnostics v_count = row_count;
    insert into public.fuel_invoice_da_directory_history (national_id, change, field, old_value, new_value, invoices_updated, source, batch_id, file_name)
    values (v_nid, 'insert', 'english_name', null, v_name, v_count, p_source, p_batch, p_file);
    if v_arabic is not null then
      insert into public.fuel_invoice_da_directory_history (national_id, change, field, old_value, new_value, source, batch_id, file_name)
      values (v_nid, 'insert', 'arabic_name', null, v_arabic, p_source, p_batch, p_file);
    end if;
    perform private.da_directory_partner_ids(v_nid, p_partner, 'insert', p_source, p_batch, p_file);
    return jsonb_build_object('national_id', v_nid, 'change', 'insert', 'invoices_updated', v_count);
  end if;

  if p_mode = 'add' then
    raise exception 'DA_DIRECTORY_NID_EXISTS' using hint = v_nid;
  end if;
  v_partner := private.da_directory_partner_ids(v_nid, p_partner, 'update', p_source, p_batch, p_file);
  if v_old.english_name is not distinct from v_name and (v_arabic is null or v_old.arabic_name is not distinct from v_arabic) then
    return jsonb_build_object('national_id', v_nid, 'change', case when v_partner then 'update' else 'same' end, 'invoices_updated', 0);
  end if;

  update public.fuel_invoice_da_directory d
     set english_name = v_name, arabic_name = coalesce(v_arabic, d.arabic_name)
   where d.national_id = v_nid;
  if v_old.english_name is distinct from v_name then
    update public.fuel_invoice_records r set da_name = v_name
     where btrim(r.nid) = v_nid
       and (btrim(coalesce(r.da_name, '')) = 'N/A' or r.da_name = v_old.english_name);
    get diagnostics v_count = row_count;
    insert into public.fuel_invoice_da_directory_history (national_id, change, field, old_value, new_value, invoices_updated, source, batch_id, file_name)
    values (v_nid, 'update', 'english_name', v_old.english_name, v_name, v_count, p_source, p_batch, p_file);
  end if;
  if v_arabic is not null and v_old.arabic_name is distinct from v_arabic then
    insert into public.fuel_invoice_da_directory_history (national_id, change, field, old_value, new_value, source, batch_id, file_name)
    values (v_nid, 'update', 'arabic_name', v_old.arabic_name, v_arabic, p_source, p_batch, p_file);
  end if;
  return jsonb_build_object('national_id', v_nid, 'change', 'update', 'invoices_updated', v_count);
end;
$$;
revoke all on function private.da_directory_apply(text, text, text, text, text, uuid, text, jsonb) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 3) Add or edit one NID (the Add / Edit dialog)
-- ---------------------------------------------------------------------

create function public.da_directory_save(p_national_id text, p_english_name text, p_arabic_name text default null, p_mode text default 'add',
                                         p_partner_ids jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r jsonb;
begin
  if not private.is_admin() then
    raise exception 'DA_DIRECTORY_ADMIN_ONLY';
  end if;
  if p_mode not in ('add', 'edit') then
    raise exception 'DA_DIRECTORY_BAD_MODE';
  end if;
  perform pg_advisory_xact_lock(hashtext('da_directory'));
  v_r := private.da_directory_apply(p_national_id, p_english_name, p_arabic_name, p_mode, 'form', null, null, p_partner_ids);
  if v_r ->> 'change' = 'same' then
    raise exception 'DA_DIRECTORY_NOTHING_CHANGED' using hint = v_r ->> 'national_id';
  end if;
  return v_r;
end;
$$;
revoke all on function public.da_directory_save(text, text, text, text, jsonb) from public, anon;
grant execute on function public.da_directory_save(text, text, text, text, jsonb) to authenticated;

-- What the page must ask for: { arabic_required }
create function public.da_directory_rules() returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
begin
  if not ((private.is_admin() or private.is_fleet_manager()) and not private.is_viewer()) then
    raise exception 'DA_DIRECTORY_ADMIN_ONLY';
  end if;
  return jsonb_build_object('arabic_required', private.da_directory_arabic_required());
end;
$$;
revoke all on function public.da_directory_rules() from public, anon;
grant execute on function public.da_directory_rules() to authenticated;


-- ---------------------------------------------------------------------
-- 4) Import a whole file: rows [{ national_id, english_name, arabic_name, partner_ids? }]
--    New NIDs are added, changed names updated, the same skipped.  One bad row and
--    nothing is saved.  Returns { batch, added, changed, same, invoices_updated }
-- ---------------------------------------------------------------------

create function public.da_directory_import(p_rows jsonb, p_file_name text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch  uuid := gen_random_uuid();
  v_row    jsonb;
  v_n      integer := 0;
  v_r      jsonb;
  v_add    integer := 0;
  v_chg    integer := 0;
  v_same   integer := 0;
  v_inv    integer := 0;
  v_dup    text;
begin
  if not private.is_admin() then
    raise exception 'DA_DIRECTORY_ADMIN_ONLY';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'DA_DIRECTORY_IMPORT_EMPTY';
  end if;
  select string_agg(k, ', ') into v_dup from (
    select btrim(x ->> 'national_id') as k from jsonb_array_elements(p_rows) x
    group by 1 having count(*) > 1) d;
  if v_dup is not null then
    raise exception 'DA_DIRECTORY_IMPORT_DUPLICATE' using hint = v_dup;
  end if;
  perform pg_advisory_xact_lock(hashtext('da_directory'));
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_n := v_n + 1;
    v_r := private.da_directory_apply(v_row ->> 'national_id', v_row ->> 'english_name', v_row ->> 'arabic_name',
                                      'upsert', 'import', v_batch, nullif(btrim(coalesce(p_file_name, '')), ''), v_row -> 'partner_ids');
    if v_r ->> 'change' = 'insert' then v_add := v_add + 1;
    elsif v_r ->> 'change' = 'update' then v_chg := v_chg + 1;
    else v_same := v_same + 1; end if;
    v_inv := v_inv + (v_r ->> 'invoices_updated')::integer;
  end loop;
  return jsonb_build_object('batch', v_batch, 'added', v_add, 'changed', v_chg, 'same', v_same, 'invoices_updated', v_inv);
end;
$$;
revoke all on function public.da_directory_import(jsonb, text) from public, anon;
grant execute on function public.da_directory_import(jsonb, text) to authenticated;

notify pgrst, 'reload schema';

commit;
