// Security hardening (migration 073) against a real Postgres (PGlite), set up like the live
// database of 15 Dec 2026: the real form functions of 028 / 035 / 037 / 051, anon and
// authenticated with every table privilege (the Supabase defaults), the policies found live
// on stations, vehicles and storage (two anon uploads to shift-media), rls_auto_enable behind
// the ensure_rls event trigger, and the default privileges of postgres in public.
//
// It checks that the drivers' signed-out form still works (the requests of
// public/form/index.html, run as anon), that everything else is refused to anon, that
// signed-in users keep what they had, the guards, and that the rollback puts back the exact
// privileges, policies, function definitions and default privileges, after which 073 runs again.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const read = (p) => readFileSync(here(p), "utf8");
const STUB = read("./supabase-stub.sql");
const M028 = read("../migrations/028_prevent_duplicate_shift_migration.sql");
const M035 = read("../migrations/035_reinforcement_cooldown_migration.sql");
const M037 = read("../migrations/037_reinforcement_requires_shift_start_migration.sql");
const M051 = read("../migrations/051_driver_name_lookup.sql");
const ROLLBACK = read("../migrations/073_rollback.sql");

// The live submit_shift_entry is not 028's: it was changed outside the repo (no duplicate
// check; shift_entry_exists does not exist live).  Its live definition (check 9 of 15 Dec)
// is kept in 073_DOC_submit_shift_entry_live.sql and installed here on top of 028.
const LIVE_SUBMIT_SHIFT = read("../migrations/073_DOC_submit_shift_entry_live.sql");
const MIGRATION = read("../migrations/073_security_hardening.sql");

const ACTIVE = "1234567890";     // SAEED ALI IBRAHIM, active
const INACTIVE = "1111111111";   // OLD DRIVER, inactive
const UNKNOWN = "9999999999";

let db;
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
async function asRole(role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); }
}
const anon = (sql, params) => asRole("anon", sql, params);
const signedIn = (sql, params) => asRole("authenticated", sql, params);
async function rejects(promise, text) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected an error containing ${text}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(text);
  return err;
}
// A script that STOPs leaves the transaction aborted; end it like the SQL Editor does.
async function runExpectingStop(sql, text) {
  await rejects(db.exec(sql), text);
  await db.exec("rollback");
}

// Everything the rollback must put back, in a comparable form (ACL items sorted).
const SNAPSHOT = `
select json_build_object(
  'tables', (select json_agg(c.oid::regclass::text || ' ' || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a), '-') order by 1)
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname in ('public', 'storage', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'S')),
  'columns', (select json_agg(c.oid::regclass::text || '.' || att.attname || ' ' || (select string_agg(a::text, ',' order by a::text) from unnest(att.attacl) a) order by 1)
              from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute att on att.attrelid = c.oid
              where n.nspname in ('public', 'storage') and att.attacl is not null),
  'policies', (select json_agg(json_build_object('t', schemaname || '.' || tablename, 'p', policyname, 'perm', permissive, 'roles', roles, 'cmd', cmd, 'qual', qual, 'check', with_check)
               order by schemaname, tablename, policyname) from pg_policies),
  'functions', (select json_agg(pg_get_functiondef(p.oid) || ' ACL ' || (select string_agg(a::text, ',' order by a::text) from unnest(coalesce(p.proacl, acldefault('f', p.proowner))) a) order by p.oid::regprocedure::text)
                from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prokind = 'f'),
  'defaults', (select json_agg(pg_get_userbyid(d.defaclrole) || ' ' || d.defaclnamespace::regnamespace::text || ' ' || d.defaclobjtype::text || ' ' ||
                               (select string_agg(a::text, ',' order by a::text) from unnest(d.defaclacl) a) order by 1)
               from pg_default_acl d)
) as s`;
const snapshot = async () => {
  const s = (await q(SNAPSHOT))[0].s;
  for (const k of ["tables", "columns", "functions", "defaults"]) s[k] = (s[k] || []).slice().sort();
  return s;
};

async function install() {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(`
    create role service_role nologin;
    grant usage on schema public to service_role;

    -- Supabase's defaults: everything postgres creates in public goes to anon too.
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;

    create table public.drivers (
      id uuid primary key default gen_random_uuid(), identity_number text not null unique, full_name text,
      is_active boolean not null default true, project text, mobile_number text);
    alter table public.drivers enable row level security;
    create policy "authenticated can view drivers" on public.drivers for select to authenticated using (true);
    revoke select on public.drivers from anon;   -- 052
    insert into public.drivers (identity_number, full_name, is_active, project, mobile_number) values
      ('${ACTIVE}', 'SAEED ALI IBRAHIM', true, 'LMS', '0500000001'),
      ('${INACTIVE}', 'OLD DRIVER', false, 'JDL', '0500000002'),
      (' 22-2222-2222 ', 'Mohamed', true, 'SHC', null);

    create table public.shift_entries (
      id uuid primary key default gen_random_uuid(), identity_number text, full_name text, vehicle_plate text, station_name text,
      shift_type text, odo_reading numeric, odo_photo_url text, condition_video_url text, ofd_count integer, cod_delivered integer,
      ppd_delivered integer, picked_up integer, client_screenshot_url text, email_address text, area text,
      shift_date date not null default current_date, created_at timestamptz not null default now());
    alter table public.shift_entries enable row level security;
    create policy "authenticated read" on public.shift_entries for select to authenticated using (true);

    create table public.reinforcement_requests (
      id uuid primary key default gen_random_uuid(), identity_number text not null, full_name text not null, vehicle_plate text not null,
      station_name text, odo_reading numeric, odo_photo_url text, amount numeric, shift_date date not null default current_date,
      status text default 'pending', created_at timestamptz not null default now());
    alter table public.reinforcement_requests enable row level security;
    create policy "authenticated read" on public.reinforcement_requests for select to authenticated using (true);

    create table public.stations (station_id serial primary key, station_name text, city text, latitude numeric);
    alter table public.stations enable row level security;
    create policy "authenticated can view stations" on public.stations for select to authenticated using (true);
    create policy "read only" on public.stations for select to public using (true);
    create policy "viewer is read only (insert)" on public.stations as restrictive for insert to authenticated with check (not private.is_viewer());
    insert into public.stations (station_name, city) values ('Riyadh North', 'Riyadh'), ('Dammam', 'Dammam');

    create table public.vehicles (id uuid primary key default gen_random_uuid(), vehicle_plate text, is_active boolean, project text, chassis_number text);
    alter table public.vehicles enable row level security;
    create policy "anon can view vehicles" on public.vehicles for select to anon using (true);
    create policy "authenticated can view vehicles" on public.vehicles for select to authenticated using (true);
    insert into public.vehicles (vehicle_plate, is_active, project, chassis_number) values ('ABC 123', true, 'LMS', 'CH1'), ('OLD 999', false, 'JDL', 'CH2');

    -- another table anon can reach today (like driver_attendance)
    create table public.driver_attendance (id serial primary key, identity_number text, day date);
    alter table public.driver_attendance enable row level security;
    create policy "anyone" on public.driver_attendance for select to public using (true);

    -- three of the six unused tables
    create table public.vendors (vendor_id serial primary key, vendor_name text, city_name text);
    create table public.shifts (shift_id serial primary key, shift_date text, identity_number text);
    create table public.fuel_invoice_records_backup_empty_rows (id uuid, nid text);
    alter table public.vendors enable row level security;
    alter table public.shifts enable row level security;
    alter table public.fuel_invoice_records_backup_empty_rows enable row level security;
    create policy "viewer is read only (insert)" on public.vendors as restrictive for insert to authenticated with check (not private.is_viewer());

    -- storage, as found live (two signed-out uploads to shift-media)
    create schema storage;
    grant usage on schema storage to anon, authenticated, service_role;
    create table storage.buckets (id text primary key, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid,
      metadata jsonb, created_at timestamptz default now());
    alter table storage.objects enable row level security;
    grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
    insert into storage.buckets values ('shift-media', true, 52428800, '{image/*,video/*}'), ('oil-invoices', false, 5242880, null);
    insert into storage.objects (bucket_id, name) values ('shift-media', 'odo/.emptyFolderPlaceholder');
    create policy "anon upload to shift-media" on storage.objects for insert to anon with check (bucket_id = 'shift-media'::text);
    create policy "public upload to shift-media" on storage.objects for insert to anon with check (bucket_id = 'shift-media'::text);
    create policy "oil invoices: admin or fleet manager read" on storage.objects for select to authenticated
      using (bucket_id = 'oil-invoices'::text and (private.is_admin() or private.is_fleet_manager()));
  `);
  await db.exec(M028);
  await db.exec(M035);
  await db.exec(M037);
  await db.exec(M051);
  await db.exec(LIVE_SUBMIT_SHIFT);
  await db.exec("drop function public.shift_entry_exists(text, date, text)");   // missing live
  await db.exec(`
    -- rls_auto_enable behind the ensure_rls event trigger, granted like live
    create function public.rls_auto_enable() returns event_trigger
    language plpgsql security definer set search_path = pg_catalog as $$
    declare cmd record;
    begin
      for cmd in select * from pg_event_trigger_ddl_commands() where command_tag = 'CREATE TABLE' and object_type = 'table' loop
        execute format('alter table %s enable row level security', cmd.object_identity);
      end loop;
    end $$;
    create event trigger ensure_rls on ddl_command_end when tag in ('CREATE TABLE') execute function public.rls_auto_enable();
  `);
}

const submitShift = (role, nid, extra = {}) => asRole(role,
  `select public.submit_shift_entry(p_identity_number => $1, p_full_name => $2, p_vehicle_plate => 'ABC 123',
     p_station_name => null, p_shift_type => $3, p_odo_reading => 1000, p_odo_photo_url => 'https://drive.google.com/x',
     p_shift_date => $4::date) as id`,
  [nid, extra.name ?? "FAKE NAME", extra.type ?? "start", extra.date ?? "2026-12-15"]).then(r => r[0].id);
const submitFuel = (role, nid, extra = {}) => asRole(role,
  `select public.submit_reinforcement_request(p_identity_number => $1, p_full_name => $2, p_vehicle_plate => 'ABC 123',
     p_station_name => 'Dammam', p_odo_reading => 1010, p_odo_photo_url => 'https://drive.google.com/y', p_amount => 50,
     p_shift_date => $3::date) as id`,
  [nid, extra.name ?? "FAKE NAME", extra.date ?? "2026-12-15"]).then(r => r[0].id);

beforeEach(install);

describe("before 073 (the live problems)", () => {
  it("anon gets full names of any driver and can read every column of stations and vehicles", async () => {
    expect((await anon("select public.get_driver_name($1) as n", [INACTIVE]))[0].n).toBe("OLD DRIVER");
    expect(await anon("select chassis_number from public.vehicles order by 1")).toHaveLength(2);
    expect(await anon("select city from public.stations")).toHaveLength(2);
    expect(await anon("select * from public.driver_attendance")).toEqual([]);
  });
  it("the fingerprints of the three form functions computed in Postgres are the live ones (same normalisation as check 8)", async () => {
    const rows = await q(`select p.proname, md5(btrim(regexp_replace(p.prosrc, '\\s+', ' ', 'g'))) as m from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname in ('submit_shift_entry', 'submit_reinforcement_request', 'get_driver_name') order by 1`);
    expect(rows).toEqual([
      { proname: "get_driver_name", m: "d63df159e12c702b4fcbe406591ef3e6" },
      { proname: "submit_reinforcement_request", m: "d800b8b6e8c0d8c492c3cab0233a0cb2" },
      { proname: "submit_shift_entry", m: "2e2b1d81256487b79ab2ef4b4c5f25fb" },
    ]);
  });
});

describe("the drivers' form after 073 (as anon)", () => {
  beforeEach(() => db.exec(MIGRATION));

  it("station list: GET stations?select=station_name&order=station_name", async () => {
    expect(await anon("select station_name from public.stations order by station_name")).toEqual([
      { station_name: "Dammam" }, { station_name: "Riyadh North" }]);
  });

  it("vehicle list: GET vehicles?select=vehicle_plate&is_active=eq.true&order=vehicle_plate", async () => {
    expect(await anon("select vehicle_plate from public.vehicles where is_active = true order by vehicle_plate")).toEqual([{ vehicle_plate: "ABC 123" }]);
    // even without the filter, an inactive vehicle is not visible
    expect(await anon("select vehicle_plate from public.vehicles order by 1")).toEqual([{ vehicle_plate: "ABC 123" }]);
  });

  it("name lookup: short name for an active driver, NID compared without spaces and other characters", async () => {
    const name = async (v) => (await anon("select public.get_driver_name($1) as n", [v]))[0].n;
    expect(await name(ACTIVE)).toBe("SAEED I.");
    expect(await name(` ${ACTIVE} `)).toBe("SAEED I.");
    expect(await name("1234-567-890")).toBe("SAEED I.");
    expect(await name("2222222222")).toBe("Mohamed");          // stored as ' 22-2222-2222 ', one word
    expect(await name(INACTIVE)).toBeNull();
    expect(await name(UNKNOWN)).toBeNull();
    expect(await name("123456789")).toBeNull();                // 9 digits
    expect(await name("12345678901")).toBeNull();              // 11 digits
    expect(await name("")).toBeNull();
    expect(await name(null)).toBeNull();
  });

  it("shift submit: saved with the full name from drivers, whatever the browser sent", async () => {
    await submitShift("anon", ACTIVE, { name: "SAEED I." });
    await submitShift("anon", ` ${ACTIVE}`, { name: "Someone Else", type: "end" });
    expect(await q("select identity_number, full_name, shift_type from public.shift_entries order by shift_type desc")).toEqual([
      { identity_number: ACTIVE, full_name: "SAEED ALI IBRAHIM", shift_type: "start" },
      { identity_number: ` ${ACTIVE}`, full_name: "SAEED ALI IBRAHIM", shift_type: "end" }]);
    // as live: no duplicate check
    await submitShift("anon", ACTIVE);
    expect(await q("select count(*)::int as n from public.shift_entries where shift_type = 'start'")).toEqual([{ n: 2 }]);
  });

  it("shift submit: unknown and inactive NIDs are refused in Arabic; empty name is no longer an error", async () => {
    await rejects(submitShift("anon", UNKNOWN), "رقم الهوية غير مسجّل لدينا، تواصل مع الإدارة");
    await rejects(submitShift("anon", "12345"), "رقم الهوية غير مسجّل لدينا");
    await rejects(submitShift("anon", INACTIVE), "هذا السائق غير مفعّل حاليًا، تواصل مع الإدارة");
    expect(await submitShift("anon", ACTIVE, { name: "" })).toBeTruthy();
    expect(await q("select count(*)::int as n from public.shift_entries")).toEqual([{ n: 1 }]);
  });

  it("fuel request: cooldown check, then saved with the full name from drivers", async () => {
    const cd = await anon("select allowed, remaining_seconds from public.get_reinforcement_cooldown($1)", [ACTIVE]);
    expect(cd).toEqual([{ allowed: true, remaining_seconds: 0 }]);
    await rejects(submitFuel("anon", ACTIVE), "NO_SHIFT_START");
    await submitShift("anon", ACTIVE);
    await submitFuel("anon", ACTIVE, { name: "FAKE" });
    expect(await q("select identity_number, full_name, amount::int from public.reinforcement_requests")).toEqual([
      { identity_number: ACTIVE, full_name: "SAEED ALI IBRAHIM", amount: 50 }]);
    expect((await anon("select allowed from public.get_reinforcement_cooldown($1)", [ACTIVE]))[0].allowed).toBe(false);
    await rejects(submitFuel("anon", ACTIVE), "REINFORCEMENT_COOLDOWN_ACTIVE:");
  });

  it("fuel request: unknown and inactive NIDs are refused", async () => {
    await rejects(submitFuel("anon", UNKNOWN), "رقم الهوية غير مسجّل لدينا");
    await rejects(submitFuel("anon", INACTIVE), "هذا السائق غير مفعّل حاليًا");
  });
});

describe("everything else is refused to anon", () => {
  beforeEach(() => db.exec(MIGRATION));

  it("other columns of stations and vehicles", async () => {
    await rejects(anon("select * from public.stations"), "permission denied");
    await rejects(anon("select station_id, station_name from public.stations"), "permission denied");
    await rejects(anon("select vehicle_plate, chassis_number from public.vehicles"), "permission denied");
    await rejects(anon("insert into public.stations (station_name) values ('x')"), "permission denied");
    await rejects(anon("update public.vehicles set is_active = true"), "permission denied");
    await rejects(anon("delete from public.vehicles"), "permission denied");
  });

  it("every other table and sequence", async () => {
    for (const t of ["drivers", "shift_entries", "reinforcement_requests", "driver_attendance", "vendors", "shifts", "fuel_invoice_records"]) {
      await rejects(anon(`select 1 from public.${t}`), "permission denied");
    }
    await rejects(anon("insert into public.shift_entries (identity_number) values ('x')"), "permission denied");
    await rejects(anon("select nextval('public.stations_station_id_seq')"), "permission denied");
    const left = await q(`select c.relname, a.privilege_type from pg_class c join pg_namespace n on n.oid = c.relnamespace,
      aclexplode(c.relacl) a where n.nspname = 'public' and a.grantee in (0, 'anon'::regrole::oid)`);
    expect(left).toEqual([]);
  });

  it("no upload, update or delete in shift-media", async () => {
    await rejects(anon("insert into storage.objects (bucket_id, name) values ('shift-media', 'odo_x.jpg')"), "row-level security");
    expect(await q("select policyname from pg_policies where schemaname = 'storage' order by 1")).toEqual([
      { policyname: "oil invoices: admin or fleet manager read" }]);
    expect(await q("select id, public, file_size_limit from storage.buckets where id = 'shift-media'")).toEqual([
      { id: "shift-media", public: true, file_size_limit: 52428800 }]);
  });

  it("rls_auto_enable: no EXECUTE for PUBLIC or anon; the event trigger still turns RLS on", async () => {
    const [p] = await q(`select has_function_privilege('anon', 'public.rls_auto_enable()', 'execute') as anon,
      has_function_privilege('authenticated', 'public.rls_auto_enable()', 'execute') as auth,
      exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.proname = 'rls_auto_enable' and a.grantee = 0) as public_grant`);
    expect(p).toEqual({ anon: false, auth: true, public_grant: false });
    await q("create table public.brand_new (id int)");
    expect((await q("select relrowsecurity from pg_class where oid = 'public.brand_new'::regclass"))[0].relrowsecurity).toBe(true);
    expect((await q("select evtenabled from pg_event_trigger where evtname = 'ensure_rls'"))[0].evtenabled).toBe("O");
  });

  it("the five form functions are the only ones anon can call in public", async () => {
    const rows = await q(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
      and has_function_privilege('anon', p.oid, 'execute') order by 1`);
    expect(rows.map(r => r.proname)).toEqual(["get_driver_name", "get_reinforcement_cooldown",
      "submit_reinforcement_request", "submit_shift_entry"]);
    await rejects(anon("select private.form_nid('1')"), "permission denied");
  });

  it("new tables, sequences and functions no longer go to anon; new functions no longer go to PUBLIC", async () => {
    await q("create table public.later_table (id serial primary key, x text)");
    await q("create function public.later_fn() returns int language sql as $$ select 1 $$");
    await q("create function private.later_helper() returns int language sql as $$ select 1 $$");
    const [r] = await q(`select
      has_table_privilege('anon', 'public.later_table', 'select') as anon_table,
      has_table_privilege('authenticated', 'public.later_table', 'select') as auth_table,
      has_sequence_privilege('anon', 'public.later_table_id_seq', 'usage') as anon_seq,
      has_function_privilege('anon', 'public.later_fn()', 'execute') as anon_fn,
      has_function_privilege('authenticated', 'public.later_fn()', 'execute') as auth_fn,
      has_function_privilege('authenticated', 'private.later_helper()', 'execute') as auth_private_fn`);
    expect(r).toEqual({ anon_table: false, auth_table: true, anon_seq: false, anon_fn: false, auth_fn: true, auth_private_fn: false });
  });
});

describe("signed-in users after 073", () => {
  beforeEach(() => db.exec(MIGRATION));

  it("still read every column of stations and vehicles, inactive vehicles included", async () => {
    expect(await signedIn("select * from public.stations")).toHaveLength(2);
    expect(await signedIn("select vehicle_plate, chassis_number from public.vehicles order by 1")).toHaveLength(2);
    expect(await q(`select policyname, roles from pg_policies where tablename = 'stations' and policyname = 'read only'`)).toEqual([
      { policyname: "read only", roles: ["authenticated"] }]);
  });

  it("can still call the form functions and read drivers", async () => {
    expect((await signedIn("select public.get_driver_name($1) as n", [ACTIVE]))[0].n).toBe("SAEED I.");
    expect(await signedIn("select full_name from public.drivers order by 1")).toHaveLength(3);
  });

  it("no longer reach the six unused tables (they saw nothing anyway)", async () => {
    await rejects(signedIn("select * from public.vendors"), "permission denied");
    await rejects(signedIn("select * from public.shifts"), "permission denied");
    await rejects(signedIn("select * from public.fuel_invoice_records_backup_empty_rows"), "permission denied");
    expect(await q("select count(*)::int as n from pg_class where relname in ('vendors', 'shifts', 'fuel_invoice_records_backup_empty_rows')")).toEqual([{ n: 3 }]);
  });
});

describe("guards (STOP and change nothing)", () => {
  it("submit_shift_entry is 028's instead of the live one", async () => {
    await db.exec(M028);
    const before = await snapshot();
    await runExpectingStop(MIGRATION, "STOP: the live body of submit_shift_entry changed");
    expect(await snapshot()).toEqual(before);
  });

  it("a form function changed by hand", async () => {
    await q("create or replace function public.get_driver_name(p_identity_number text) returns text language sql stable security definer set search_path = '' as $$ select 'x'::text $$");
    await runExpectingStop(MIGRATION, "STOP: the live body of get_driver_name changed");
  });

  it("two active drivers with the same NID once cleaned", async () => {
    await q("insert into public.drivers (identity_number, full_name, is_active) values ('1234 567 890', 'COPY', true)");
    const before = await snapshot();
    await runExpectingStop(MIGRATION, "STOP: two active drivers have the same NID");
    expect(await snapshot()).toEqual(before);
  });

  it("already installed", async () => {
    await db.exec(MIGRATION);
    await runExpectingStop(MIGRATION, "STOP: 073 is already installed");
  });

  it("the rollback stops when 073 is not installed", async () => {
    await runExpectingStop(ROLLBACK, "STOP: 073 is not installed");
  });
});

describe("rollback", () => {
  it("puts back the exact privileges, policies, function definitions and default privileges", async () => {
    const before = await snapshot();
    await db.exec(MIGRATION);
    const after = await snapshot();
    expect(after).not.toEqual(before);
    await db.exec(ROLLBACK);
    expect(await snapshot()).toEqual(before);
    // the old behaviour is back
    expect((await anon("select public.get_driver_name($1) as n", [INACTIVE]))[0].n).toBe("OLD DRIVER");
    expect(await anon("select chassis_number from public.vehicles")).toHaveLength(2);
  });

  it("073 runs again after the rollback, with the same result", async () => {
    await db.exec(MIGRATION);
    const first = await snapshot();
    await db.exec(ROLLBACK);
    await db.exec(MIGRATION);
    expect(await snapshot()).toEqual(first);
    expect((await anon("select public.get_driver_name($1) as n", [ACTIVE]))[0].n).toBe("SAEED I.");
  });
});

describe("073_verify.sql", () => {
  const VERIFY = read("../migrations/073_verify.sql");
  const part1 = VERIFY.slice(VERIFY.indexOf("-- 1) AFTER"), VERIFY.indexOf("--    The list of what 073 changed"));
  const part2 = VERIFY.slice(VERIFY.indexOf("-- 2) AFTER"));

  it("query 1 is all true after 073, and not before", async () => {
    // the test database has the six tables only in part: add the three others
    await db.exec("create table public.form_submissions (id int); create table public.media_audits (id int); create table public.trip_kpis (id int)");
    const before = (await q(part1))[0];
    expect(Object.values(before).every(v => v === true)).toBe(false);
    await db.exec(MIGRATION);
    expect(Object.entries((await q(part1))[0]).filter(([, v]) => v !== true)).toEqual([]);
  });

  it("query 2 (the form as anon) is all true and saves nothing", async () => {
    await db.exec(MIGRATION);
    const results = await db.exec(part2);
    const row = results[results.length - 2].rows[0];
    expect(row).toEqual({
      station_list: true, vehicle_list: true, name_lookup: true, unknown_nid_not_found: true, cooldown_check: true,
      shift_submit_name_from_drivers: true, fuel_request_name_from_drivers: true,
    });
    expect(await q("select (select count(*) from public.shift_entries)::int as s, (select count(*) from public.reinforcement_requests)::int as r")).toEqual([{ s: 0, r: 0 }]);
  });
});
