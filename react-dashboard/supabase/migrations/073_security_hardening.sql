begin;

-- =====================================================================
-- 073  Security hardening before Phase 2
--      (تقفيل الوصول من غير تسجيل دخول، قبل المرحلة التانية)
--
--  What the signed-out drivers' form (public/form/index.html) uses, and keeps:
--    stations?select=station_name, vehicles?select=vehicle_plate&is_active=eq.true,
--    rpc get_driver_name, get_reinforcement_cooldown, submit_shift_entry,
--    submit_reinforcement_request, and shift_entry_exists (missing live: the form
--    carries on without it).   (Uploads go to the upload-to-drive Edge Function,
--    not to storage.)
--
--  What 073 changes (decisions of 15 Dec 2026):
--    1a get_driver_name answers only for an ACTIVE driver, with a short name
--       ("SAEED I.").  NIDs are compared after removing every non-digit, on both
--       sides, and must then be 10 digits.
--    1b submit_shift_entry / submit_reinforcement_request save the full name from
--       drivers (p_full_name is ignored; the parameter stays), refuse an unknown NID
--       and refuse an inactive driver.  search_path = ''.
--    2  storage: every signed-out upload/update/delete policy on shift-media goes.
--       Public reading and the bucket limits stay.
--    3/4 stations / vehicles: anon keeps ONLY select (station_name) and
--       select (vehicle_plate, is_active) of active vehicles (column grants).
--       Signed-in users are unchanged.
--    5  anon loses every other table and sequence privilege in public.
--    6  rls_auto_enable (the function of the ensure_rls event trigger): EXECUTE
--       revoked from PUBLIC and anon.  The trigger itself stays.
--    7  default privileges of postgres: new tables, sequences and functions in public
--       no longer go to anon, and new functions no longer go to PUBLIC.  From now on
--       every migration grants explicitly.  supabase_admin / storage defaults untouched.
--    8  the six unused tables (shifts, form_submissions, media_audits, trip_kpis,
--       vendors, fuel_invoice_records_backup_empty_rows): no access for anon or
--       authenticated.  Nothing is dropped.
--
--  Every change pushes the statement that undoes it on private.hardening_073_undo;
--  073_rollback.sql runs them in reverse order.
--
--  No data is changed.  ONE transaction.  Run BEFORE merging security-hardening-073.
--
--  submit_shift_entry is rewritten from its LIVE body (073_DOC_submit_shift_entry_live.sql),
--  not from 028: live it has no duplicate check, and shift_entry_exists does not exist.
--  073 keeps it that way (the form's duplicate pre-check fails open, as today).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Guards: STOP (and change nothing) if the database is not what 073 was built for.
-- ---------------------------------------------------------------------
do $$
declare
  -- Fingerprints of the live bodies, from check 8 (15 Dec 2026):
  --   md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))
  c_expected constant jsonb := '{
    "submit_shift_entry":           "2e2b1d81256487b79ab2ef4b4c5f25fb",
    "submit_reinforcement_request": "d800b8b6e8c0d8c492c3cab0233a0cb2",
    "get_driver_name":              "d63df159e12c702b4fcbe406591ef3e6"
  }';
  v_sig text;
  v_oid regprocedure;
  v_md5 text;
  v_name text;
begin
  if to_regclass('private.hardening_073_undo') is not null then
    raise exception 'STOP: 073 is already installed (private.hardening_073_undo exists). Nothing was changed.';
  end if;

  foreach v_sig in array array[
    'public.submit_shift_entry(text,text,text,text,text,numeric,text,text,integer,integer,integer,integer,text,text,text,date)',
    'public.submit_reinforcement_request(text,text,text,text,numeric,text,numeric,date)',
    'public.get_driver_name(text)'] loop
    v_oid := to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'STOP: % not found with this signature. Nothing was changed.', v_sig;
    end if;
    select p.proname, md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) into v_name, v_md5
    from pg_proc p where p.oid = v_oid;
    if v_md5 is distinct from c_expected ->> v_name then
      raise exception 'STOP: the live body of % changed since the check of 15 Dec (fingerprint %, expected %). Nothing was changed.',
        v_name, v_md5, c_expected ->> v_name;
    end if;
  end loop;

  if exists (select 1 from pg_proc p where p.proname = 'rls_auto_enable' and p.pronamespace = 'public'::regnamespace
             and pg_get_function_result(p.oid) <> 'event_trigger') then
    raise exception 'STOP: public.rls_auto_enable is not an event trigger function. Nothing was changed.';
  end if;

  if exists (select 1 from public.drivers where is_active
             group by regexp_replace(coalesce(identity_number, ''), '[^0-9]', '', 'g') having count(*) > 1) then
    raise exception 'STOP: two active drivers have the same NID once spaces and other characters are removed (073_verify.sql query 0c). Nothing was changed.';
  end if;

  if (select count(*) from pg_attribute where not attisdropped and (
        (attrelid = 'public.stations'::regclass and attname = 'station_name')
     or (attrelid = 'public.vehicles'::regclass and attname in ('vehicle_plate', 'is_active'))
     or (attrelid = 'public.drivers'::regclass and attname in ('identity_number', 'full_name', 'is_active')))) <> 6 then
    raise exception 'STOP: stations.station_name, vehicles.vehicle_plate/is_active or drivers.identity_number/full_name/is_active is missing. Nothing was changed.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. The undo stack.  The rollback runs undo_sql in reverse id order.
-- ---------------------------------------------------------------------
create table private.hardening_073_undo (
  id bigserial primary key,
  step text not null,
  undo_sql text not null,
  created_at timestamptz not null default now()
);
revoke all on table private.hardening_073_undo from public, anon, authenticated;
revoke all on sequence private.hardening_073_undo_id_seq from public, anon, authenticated;

-- The three form functions as they are now (the rollback puts these exact definitions back).
insert into private.hardening_073_undo (step, undo_sql)
select 'restore function ' || p.proname, pg_get_functiondef(p.oid)
from pg_proc p
where p.oid in ('public.get_driver_name(text)'::regprocedure,
                'public.submit_reinforcement_request(text,text,text,text,numeric,text,numeric,date)'::regprocedure,
                'public.submit_shift_entry(text,text,text,text,text,numeric,text,text,integer,integer,integer,integer,text,text,text,date)'::regprocedure)
order by p.proname;

-- ---------------------------------------------------------------------
-- 2. Two small helpers for the form functions.
-- ---------------------------------------------------------------------
-- The NID with every non-digit removed (spaces, dashes, hidden characters).
create function private.form_nid(p_value text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select regexp_replace(coalesce(p_value, ''), '[^0-9]', '', 'g')
$$;

-- First word + initial of the last word: 'SAEED ALI IBRAHIM' -> 'SAEED I.'.
create function private.form_short_name(p_full_name text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case
           when w is null then null
           when cardinality(w) = 1 then w[1]
           else w[1] || ' ' || upper(left(w[cardinality(w)], 1)) || '.'
         end
  from (select regexp_split_to_array(nullif(btrim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g')), ''), ' ') as w) s
$$;

revoke all on function private.form_nid(text) from public, anon, authenticated;
revoke all on function private.form_short_name(text) from public, anon, authenticated;

insert into private.hardening_073_undo (step, undo_sql) values
  ('drop helper form_nid', 'drop function if exists private.form_nid(text)'),
  ('drop helper form_short_name', 'drop function if exists private.form_short_name(text)');

-- ---------------------------------------------------------------------
-- 3. The form functions (1a, 1b).  create or replace keeps their grants.
-- ---------------------------------------------------------------------
create or replace function public.get_driver_name(p_identity_number text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  -- h073: active drivers only, short name, NID compared without non-digits
  select private.form_short_name(d.full_name)
  from public.drivers d
  where d.is_active
    and length(private.form_nid(p_identity_number)) = 10
    and private.form_nid(d.identity_number) = private.form_nid(p_identity_number)
  limit 1
$$;

create or replace function public.submit_shift_entry(
  p_identity_number text,
  p_full_name text,
  p_vehicle_plate text,
  p_station_name text default null,
  p_shift_type text default 'start',
  p_odo_reading numeric default null,
  p_odo_photo_url text default null,
  p_condition_video_url text default null,
  p_ofd_count integer default null,
  p_cod_delivered integer default null,
  p_ppd_delivered integer default null,
  p_picked_up integer default null,
  p_client_screenshot_url text default null,
  p_email_address text default null,
  p_area text default null,
  p_shift_date date default current_date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
-- h073: the name comes from drivers; unknown and inactive NIDs are refused.
-- p_full_name is ignored (kept so the form does not change).
declare
  v_id uuid;
  v_shift_date date := coalesce(p_shift_date, current_date);
  v_nid text := private.form_nid(p_identity_number);
  v_full_name text;
  v_active boolean;
begin
  if p_shift_type not in ('start', 'end') then
    raise exception 'invalid shift_type: %', p_shift_type;
  end if;

  if coalesce(trim(p_identity_number), '') = '' then
    raise exception 'identity_number is required';
  end if;

  if coalesce(trim(p_vehicle_plate), '') = '' then
    raise exception 'vehicle_plate is required';
  end if;

  select d.full_name, d.is_active into v_full_name, v_active
  from public.drivers d
  where length(v_nid) = 10 and private.form_nid(d.identity_number) = v_nid
  order by d.is_active desc nulls last
  limit 1;

  if not found then
    raise exception 'رقم الهوية غير مسجّل لدينا، تواصل مع الإدارة';
  end if;

  if not coalesce(v_active, false) then
    raise exception 'هذا السائق غير مفعّل حاليًا، تواصل مع الإدارة';
  end if;

  -- (no duplicate check: the live function has none, and shift_entry_exists does not exist live)

  insert into public.shift_entries (
    identity_number, full_name, vehicle_plate, station_name, shift_type,
    odo_reading, odo_photo_url, condition_video_url, ofd_count,
    cod_delivered, ppd_delivered, picked_up, client_screenshot_url,
    email_address, area, shift_date
  ) values (
    p_identity_number, v_full_name, p_vehicle_plate, p_station_name, p_shift_type,
    p_odo_reading, p_odo_photo_url, p_condition_video_url, p_ofd_count,
    p_cod_delivered, p_ppd_delivered, p_picked_up, p_client_screenshot_url,
    p_email_address, p_area, v_shift_date
  )
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.submit_reinforcement_request(
  p_identity_number text,
  p_full_name text,
  p_vehicle_plate text,
  p_station_name text default null,
  p_odo_reading numeric default null,
  p_odo_photo_url text default null,
  p_amount numeric default null,
  p_shift_date date default current_date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
-- h073: the name comes from drivers; unknown and inactive NIDs are refused.
-- p_full_name is ignored (kept so the form does not change).
declare
  v_id uuid;
  v_nid text := private.form_nid(p_identity_number);
  v_full_name text;
  v_driver_active boolean;
  v_last_request_at timestamptz;
  v_effective_date date;
begin
  if coalesce(trim(p_identity_number), '') = '' then
    raise exception 'identity_number is required';
  end if;

  if coalesce(trim(p_vehicle_plate), '') = '' then
    raise exception 'vehicle_plate is required';
  end if;

  select d.full_name, d.is_active into v_full_name, v_driver_active
  from public.drivers d
  where length(v_nid) = 10 and private.form_nid(d.identity_number) = v_nid
  order by d.is_active desc nulls last
  limit 1;

  if not found then
    raise exception 'رقم الهوية غير مسجّل لدينا، تواصل مع الإدارة';
  end if;

  if not coalesce(v_driver_active, false) then
    raise exception 'هذا السائق غير مفعّل حاليًا، تواصل مع الإدارة';
  end if;

  v_effective_date := coalesce(p_shift_date, current_date);

  if not exists (
    select 1 from public.shift_entries
    where identity_number = p_identity_number
      and shift_date = v_effective_date
      and shift_type = 'start'
  ) then
    raise exception 'NO_SHIFT_START';
  end if;

  perform pg_advisory_xact_lock(hashtext('reinforcement_cooldown:' || p_identity_number));

  select max(created_at) into v_last_request_at
  from public.reinforcement_requests
  where identity_number = p_identity_number;

  if v_last_request_at is not null and now() < v_last_request_at + interval '2 hours' then
    raise exception 'REINFORCEMENT_COOLDOWN_ACTIVE:%', (v_last_request_at + interval '2 hours')::text;
  end if;

  insert into public.reinforcement_requests (
    identity_number, full_name, vehicle_plate, station_name,
    odo_reading, odo_photo_url, amount, shift_date
  ) values (
    p_identity_number, v_full_name, p_vehicle_plate, p_station_name,
    p_odo_reading, p_odo_photo_url, p_amount, v_effective_date
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Policies (2, 3/4): a policy open to anon or PUBLIC is narrowed.
--      anon only            -> dropped
--      PUBLIC / anon + more -> altered to the other roles, PUBLIC becoming authenticated
--    Applies to: storage.objects policies for shift-media other than SELECT,
--    and every policy on public.stations and public.vehicles.
-- ---------------------------------------------------------------------
do $$
declare
  r record;
  v_new text[];
  v_old text;
  v_cmd text;
begin
  for r in
    select p.oid, p.polname, p.polrelid, p.polpermissive, p.polcmd, p.polroles,
           pg_get_expr(p.polqual, p.polrelid) as qual, pg_get_expr(p.polwithcheck, p.polrelid) as with_check
    from pg_policy p
    where (p.polroles && array[0::oid, 'anon'::regrole::oid])
      and (   (p.polrelid = to_regclass('storage.objects') and p.polcmd <> 'r'
               and coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%shift-media%')
           or p.polrelid in ('public.stations'::regclass, 'public.vehicles'::regclass))
    order by p.polrelid::regclass::text, p.polname
  loop
    select string_agg(case when x = 0 then 'public' else quote_ident(x::regrole::text) end, ', ' order by x)
      into v_old from unnest(r.polroles) x;
    select array_agg(distinct n order by n) into v_new
    from (select case when x = 0 then 'authenticated' else x::regrole::text end as n
          from unnest(r.polroles) x where x <> 'anon'::regrole::oid) s;

    if v_new is null then
      v_cmd := case r.polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'all' end;
      insert into private.hardening_073_undo (step, undo_sql) values (
        format('policy %s on %s: put back', r.polname, r.polrelid::regclass),
        format('create policy %I on %s as %s for %s to %s%s%s', r.polname, r.polrelid::regclass,
               case when r.polpermissive then 'permissive' else 'restrictive' end, v_cmd, v_old,
               coalesce(' using (' || r.qual || ')', ''), coalesce(' with check (' || r.with_check || ')', '')));
      execute format('drop policy %I on %s', r.polname, r.polrelid::regclass);
    else
      insert into private.hardening_073_undo (step, undo_sql) values (
        format('policy %s on %s: roles back', r.polname, r.polrelid::regclass),
        format('alter policy %I on %s to %s', r.polname, r.polrelid::regclass, v_old));
      execute format('alter policy %I on %s to %s', r.polname, r.polrelid::regclass,
                     (select string_agg(quote_ident(n), ', ') from unnest(v_new) n));
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. anon (and PUBLIC) table and sequence privileges in public (5).
--    Saved from the catalogs (table and column ACLs), then revoked.
-- ---------------------------------------------------------------------
do $$
declare
  r record;
begin
  -- table-level
  for r in
    select c.oid::regclass as obj, c.relkind, a.grantee, a.privilege_type, a.is_grantable
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) a
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
      and a.grantee in (0, 'anon'::regrole::oid)
    order by 1, 4
  loop
    insert into private.hardening_073_undo (step, undo_sql) values (
      format('%s: %s back to %s', r.obj, r.privilege_type, case when r.grantee = 0 then 'PUBLIC' else 'anon' end),
      format('grant %s on %s %s to %s%s', r.privilege_type, case when r.relkind = 'S' then 'sequence' else 'table' end, r.obj,
             case when r.grantee = 0 then 'public' else 'anon' end, case when r.is_grantable then ' with grant option' else '' end));
  end loop;

  -- column-level (REVOKE on a table takes these away too)
  for r in
    select c.oid::regclass as obj, att.attname, a.grantee, a.privilege_type, a.is_grantable
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped and att.attacl is not null
    cross join lateral aclexplode(att.attacl) a
    where n.nspname = 'public' and a.grantee in (0, 'anon'::regrole::oid)
    order by 1, 2, 4
  loop
    insert into private.hardening_073_undo (step, undo_sql) values (
      format('%s.%s: %s back to %s', r.obj, r.attname, r.privilege_type, case when r.grantee = 0 then 'PUBLIC' else 'anon' end),
      format('grant %s (%I) on table %s to %s%s', r.privilege_type, r.attname, r.obj,
             case when r.grantee = 0 then 'public' else 'anon' end, case when r.is_grantable then ' with grant option' else '' end));
  end loop;

  -- revoke (tables first: that also clears their column grants)
  for r in
    select distinct c.oid::regclass as obj, c.relkind, a.grantee
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) a
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S') and a.grantee in (0, 'anon'::regrole::oid)
  loop
    execute format('revoke all on %s %s from %s', case when r.relkind = 'S' then 'sequence' else 'table' end, r.obj,
                   case when r.grantee = 0 then 'public' else 'anon' end);
  end loop;
  for r in
    select distinct c.oid::regclass as obj, a.grantee,
           string_agg(distinct quote_ident(att.attname), ', ') as cols
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped and att.attacl is not null
    cross join lateral aclexplode(att.attacl) a
    where n.nspname = 'public' and a.grantee in (0, 'anon'::regrole::oid)
    group by 1, 2
  loop
    execute format('revoke all (%s) on table %s from %s', r.cols, r.obj, case when r.grantee = 0 then 'public' else 'anon' end);
  end loop;
end $$;

-- What the form needs (3/4, option A).  The undo of these runs before the grants above come back.
grant select (station_name) on table public.stations to anon;
grant select (vehicle_plate, is_active) on table public.vehicles to anon;
create policy "anon: form station names" on public.stations for select to anon using (true);
create policy "anon: form active vehicles" on public.vehicles for select to anon using (is_active);

insert into private.hardening_073_undo (step, undo_sql) values
  ('form column grants: remove', 'revoke select (station_name) on table public.stations from anon; revoke select (vehicle_plate, is_active) on table public.vehicles from anon'),
  ('form policies: remove', 'drop policy if exists "anon: form station names" on public.stations; drop policy if exists "anon: form active vehicles" on public.vehicles');

-- ---------------------------------------------------------------------
-- 6. Functions anon can call in public, other than the five the form uses (6),
--    and has_full_access in any schema (none on 15 Dec).  Signed-in users and the
--    service role keep EXECUTE explicitly; then PUBLIC and anon lose it.
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  v_role text;
  v_acl aclitem[];
begin
  for f in
    select p.oid, p.oid::regprocedure as sig, p.proowner, p.proacl, pg_get_function_result(p.oid) as result
    from pg_proc p
    where ((p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')
            and p.proname not in ('get_driver_name', 'shift_entry_exists', 'get_reinforcement_cooldown',
                                  'submit_shift_entry', 'submit_reinforcement_request'))
           or p.proname = 'has_full_access')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
    order by p.oid::regprocedure::text
  loop
    v_acl := coalesce(f.proacl, acldefault('f', f.proowner));

    if f.result not in ('trigger', 'event_trigger') then
      foreach v_role in array array['authenticated', 'service_role'] loop
        continue when to_regrole(v_role) is null;
        if has_function_privilege(v_role, f.oid, 'execute')
           and not exists (select 1 from aclexplode(v_acl) a where a.grantee = to_regrole(v_role)::oid) then
          execute format('grant execute on routine %s to %I', f.sig, v_role);
          insert into private.hardening_073_undo (step, undo_sql) values (
            format('%s: explicit grant to %s removed', f.sig, v_role),
            format('revoke execute on routine %s from %I', f.sig, v_role));
        end if;
      end loop;
    end if;

    if exists (select 1 from aclexplode(v_acl) a where a.grantee = 0) then
      insert into private.hardening_073_undo (step, undo_sql) values (
        format('%s: EXECUTE back to PUBLIC', f.sig), format('grant execute on routine %s to public', f.sig));
      execute format('revoke execute on routine %s from public', f.sig);
    end if;
    if exists (select 1 from aclexplode(v_acl) a where a.grantee = 'anon'::regrole::oid) then
      insert into private.hardening_073_undo (step, undo_sql) values (
        format('%s: EXECUTE back to anon', f.sig), format('grant execute on routine %s to anon', f.sig));
      execute format('revoke execute on routine %s from anon', f.sig);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7. The six unused tables (8): no access for anon (done in 5) or authenticated.
-- ---------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select c.oid::regclass as obj, a.privilege_type, a.is_grantable
    from pg_class c
    cross join lateral aclexplode(c.relacl) a
    where c.oid in (select to_regclass('public.' || t) from unnest(array['shifts', 'form_submissions', 'media_audits', 'trip_kpis',
                                                                      'vendors', 'fuel_invoice_records_backup_empty_rows']) t)
      and a.grantee = 'authenticated'::regrole::oid
    order by 1, 2
  loop
    insert into private.hardening_073_undo (step, undo_sql) values (
      format('%s: %s back to authenticated', r.obj, r.privilege_type),
      format('grant %s on table %s to authenticated%s', r.privilege_type, r.obj, case when r.is_grantable then ' with grant option' else '' end));
  end loop;
  for r in
    select c.oid::regclass as obj
    from pg_class c
    where c.oid in (select to_regclass('public.' || t) from unnest(array['shifts', 'form_submissions', 'media_audits', 'trip_kpis',
                                                                      'vendors', 'fuel_invoice_records_backup_empty_rows']) t)
  loop
    execute format('revoke all on table %s from authenticated', r.obj);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 8. Default privileges of postgres (7).  Last, so nothing above is affected.
--    a) in schema public: nothing for anon on new tables, sequences and functions;
--    b) everywhere: no EXECUTE for PUBLIC on new functions.  (PostgreSQL keeps that
--       default per role, not per schema, so it also covers new functions postgres
--       creates in private: from now on each migration grants what it needs.)
-- ---------------------------------------------------------------------
do $$
declare
  r record;
  v_kind text;
begin
  if to_regrole('postgres') is null then
    return;
  end if;

  for r in
    select d.defaclobjtype, string_agg(a.privilege_type, ', ' order by a.privilege_type) as privs
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
      and d.defaclobjtype in ('r', 'S', 'f') and a.grantee = 'anon'::regrole::oid
    group by 1
  loop
    v_kind := case r.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' else 'functions' end;
    insert into private.hardening_073_undo (step, undo_sql) values (
      format('default privileges in public: %s back to anon', v_kind),
      format('alter default privileges for role postgres in schema public grant %s on %s to anon', r.privs, v_kind));
    execute format('alter default privileges for role postgres in schema public revoke all on %s from anon', v_kind);
  end loop;

  -- PUBLIC has EXECUTE on new functions unless a role-wide entry says otherwise.
  if not exists (select 1 from pg_default_acl d
                 where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f')
     or exists (select 1 from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
                where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f' and a.grantee = 0) then
    insert into private.hardening_073_undo (step, undo_sql) values (
      'default privileges: EXECUTE on new functions back to PUBLIC',
      'alter default privileges for role postgres grant execute on functions to public');
    alter default privileges for role postgres revoke execute on functions from public;
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
