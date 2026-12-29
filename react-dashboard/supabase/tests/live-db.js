// The live database as it is on 29 Dec 2026, just before 081 (or with it): the real migrations 053-066,
// 068-073 and 077-080 in the order they were run on live (064, 073, 079 and 080 came last), on
// hand-written tables for what came before them.  Every person, email and NID is made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

export const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const M = (name) => read(`../migrations/${name}.sql`);

const BASE = `
create role service_role nologin bypassrls;
create publication supabase_realtime;
grant usage on schema public, private, auth to service_role; grant usage on schema private to anon;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text, raw_app_meta_data jsonb default '{}', last_sign_in_at timestamptz, banned_until timestamptz, created_at timestamptz default now(), confirmed_at timestamptz);
create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz default now());
create schema storage; grant usage on schema storage to authenticated, anon, service_role;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
alter table storage.objects enable row level security; grant all on storage.objects, storage.buckets to authenticated;
create function storage.foldername(n text) returns text[] language sql as $$ select string_to_array(n,'/') $$;
create function private.app_project() returns text language sql stable as $$
  select nullif((select auth.jwt()) -> 'app_metadata' ->> 'project', '')
$$;
create or replace function private.app_role() returns text language sql stable as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role', '')
$$;
grant execute on function private.app_role(), private.app_project() to anon, authenticated;
create schema cron; create table cron.job (jobid serial primary key, jobname text unique, schedule text, command text, active boolean default true);
create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command) returning jobid $$;
create function cron.unschedule(p_name text) returns boolean language sql as $$ delete from cron.job where jobname = p_name returning true $$;
select cron.schedule('daily-fdp-automatic-fuel','0 9 * * *','select public.allocate_daily_automatic_fuel();');
create table public.vehicles (vehicle_plate text primary key, model text, vehicle_vendor text, fuel_type text, avg_per_liter numeric, is_active boolean not null default true, created_at timestamptz default now());
create table public.stations (station_name text primary key, cod_rate numeric, ppd_rate numeric, pickup_rate numeric, diesel_price numeric, petrol_price numeric);
create table public.drivers (identity_number text primary key, full_name text, project text, is_active boolean not null default true, assigned_vehicle_plate text, pns_status text, date_of_hiring date, job_id text, vendor_name text, city_name text, employee_type text, contract_type text, vehicle_type text, department text, job_title text, vehicle_plate text, nationality text, mobile_number text, petro_app_link text, created_at timestamptz default now());
create table public.shift_entries (id uuid primary key default gen_random_uuid(), identity_number text not null, full_name text, shift_type text not null default 'start', shift_date date, station_name text, vehicle_plate text, odo_reading numeric, odo_photo_url text, condition_video_url text, ofd_count integer, cod_delivered integer, ppd_delivered integer, picked_up integer, client_screenshot_url text, email_address text, area text, cod_count numeric, ppd_count numeric, pickup_count numeric, notes text, created_at timestamptz not null default now());
create table public.reinforcement_requests (id uuid primary key default gen_random_uuid(), request_no bigserial, identity_number text not null, full_name text, vehicle_plate text, station_name text, odo_reading numeric, odo_photo_url text, amount numeric, loan_adjustment numeric, shift_date date not null default current_date, status text not null default 'pending', reviewed_by text, reviewed_at timestamptz, rejection_reason text, created_at timestamptz not null default now());
create table public.driver_attendance (id uuid primary key default gen_random_uuid(), identity_number text not null, project text, attendance_date date not null, status text not null default 'NM', marked_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (identity_number, attendance_date));
create table public.automatic_fuel_allocations (id uuid primary key default gen_random_uuid(), identity_number text not null, full_name text, project text not null, vehicle_plate text, allocation_date date not null default current_date, amount numeric not null default 20, fuel_type text not null default 'automatic', source text not null default 'system', status text not null default 'processed', created_at timestamptz not null default now(), processed_at timestamptz not null default now(), unique (identity_number, allocation_date));
create table public.submission_reasons (id uuid primary key default gen_random_uuid(), identity_number text not null, project text, shift_date date not null, reason text, notes text, updated_by text, created_at timestamptz default now(), updated_at timestamptz default now(), unique (identity_number, shift_date));
create table public.fuel_invoice_da_directory (national_id text primary key, english_name text, arabic_name text, saee_id text, imile_lms_id text, imile_adm_id text, jnt_id text, noon_id text, ajex_id text, naqel_id text, landmark_id text, jdl_id text, created_at timestamptz default now());
do $$ declare t text; begin foreach t in array array['vehicles','stations','drivers','shift_entries','reinforcement_requests','driver_attendance','automatic_fuel_allocations','submission_reasons','fuel_invoice_da_directory'] loop
 execute format('alter table public.%I enable row level security', t); end loop; end $$;
create policy "authenticated can view stations" on public.stations for select to authenticated using (true);
create policy "authenticated can view vehicles" on public.vehicles for select to authenticated using (true);
create policy "read only" on public.stations for select to public using (true);
create policy "anon can view vehicles" on public.vehicles for select to anon using (true);
create policy "anon upload" on storage.objects for insert to anon with check (bucket_id = 'shift-media');
insert into storage.buckets (id, name, public) values ('shift-media', 'shift-media', true);
create function public.rls_auto_enable() returns event_trigger language plpgsql security definer set search_path = 'pg_catalog' as $$
declare c record; begin for c in select * from pg_event_trigger_ddl_commands() where command_tag = 'CREATE TABLE' and schema_name = 'public' loop
  execute format('alter table if exists %s enable row level security', c.object_identity); end loop; end $$;
create event trigger ensure_rls on ddl_command_end when tag in ('CREATE TABLE') execute function public.rls_auto_enable();
create table public.vendors (vendor_id serial primary key, vendor_name text);
create table public.shifts (shift_id serial primary key, shift_date text);
create table public.form_submissions (id serial primary key, x text);
create table public.media_audits (id serial primary key, x text);
create table public.trip_kpis (id serial primary key, x text);
create table public.fuel_invoice_records_backup_empty_rows (id uuid, nid text);
drop policy "read" on public.fuel_invoice_records; drop policy "insert" on public.fuel_invoice_records; drop policy "update" on public.fuel_invoice_records; drop policy "delete" on public.fuel_invoice_records;
drop trigger fuel_invoice_records_before_write on public.fuel_invoice_records;
`;

const TRIGGER_054 = `create trigger fuel_invoice_records_before_write before insert or update on public.fuel_invoice_records
  for each row execute function private.fuel_invoice_records_before_write();`;
function sortOrders055() {      // only its function: the rest of 055 is data
  const t = M("055_invoice_sort_order"), i = t.indexOf("create or replace function public.reserve_invoice_sort_orders");
  return `${t.slice(i, t.indexOf("$$;", i) + 3)}
    revoke all on function public.reserve_invoice_sort_orders(integer) from public, anon; grant execute on function public.reserve_invoice_sort_orders(integer) to authenticated;`;
}
export const LIVE_ORDER = [
  "028_prevent_duplicate_shift_migration", "035_reinforcement_cooldown_migration", "037_reinforcement_requires_shift_start_migration", "051_driver_name_lookup", "073_DOC_submit_shift_entry_live",
  "drop function public.shift_entry_exists(text, date, text)",      // it does not exist on live
  "053_fleet_manager_permissions", "054_DOC_fuel_invoice_records_before_write", TRIGGER_054, sortOrders055, "056_viewer_role", "057_viewer_project_performance",
  "058_oil_changes", "059_oil_readings_fix", "060_wallet", "061_automatic_fuel_amounts", "062_automatic_fuel_default_fix", "063_automatic_fuel_final_attendance",
  "065_driver_leaving_details", "066_petroapp_wallet", "068_petroapp_service_invoices", "069_petroapp_wallet_recharge_edit", "070_petroapp_settlement_dates",
  "071_petroapp_settlement_sheet", "072_da_directory_edit", "077_supervisor_portal", "078_supervisor_names_and_list",
  "064_automatic_fuel_void", "073_security_hardening", "079_supervisor_month_total", "080_supervisor_changed_after_approval",
];

// The accounts of 29 Dec, by role and project (nine for the dashboard, two for the portal).
export const uid = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
export const ACCOUNTS = {
  admin1: [1, "admin"], admin2: [2, "admin"], fleet: [3, "fleet_manager"],
  ADM: [4, "project_supervisor", "ADM"], FDP: [5, "project_supervisor", "FDP"], JDL: [6, "project_supervisor", "JDL"],
  LMS: [7, "project_supervisor", "LMS"], MGF: [8, "project_supervisor", "MGF"], viewer: [9, "viewer"],
  portal1: [10, "portal_supervisor"], portal2: [11, "portal_supervisor"],
};
export const ACTIVE = "1000000001", INACTIVE = "1000000002";      // made-up drivers

// users: true = also 081, run after everything else, as on live since 29 Dec, 16:12
export async function liveDb({ accounts = true, users = false } = {}) {
  const db = new PGlite();
  await db.exec(read("./supabase-stub.sql")); await db.exec(BASE);
  for (const step of LIVE_ORDER) {
    const sql = typeof step === "function" ? step() : /\s/.test(step) ? step : M(step);
    try { await db.exec(sql); } catch (e) { throw new Error(`${String(step.name || step).slice(0, 60)}: ${e.message}`); }
  }
  if (accounts) {
    for (const [name, [n, role, project]] of Object.entries(ACCOUNTS)) {
      await db.query("insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, $3)",
        [uid(n), `${name.toLowerCase()}@example.com`, { provider: "email", providers: ["email"], role, ...(project ? { project } : {}) }]);
    }
  }
  if (users) await db.exec(M("081_users"));
  return db;
}

// ---- helpers of the tests ----
export const sql = (db, s, p) => db.query(s, p).then(r => r.rows);
export const claims = (name, over = {}) => {
  const [n, role, project] = ACCOUNTS[name] || [99, null];
  return { sub: uid(n), session_id: uid(50 + n), email: `${name.toLowerCase()}@example.com`, app_metadata: { ...(role ? { role } : {}), ...(project ? { project } : {}) }, ...over };
};
export const as = async (db, c, s, p = [], role = "authenticated") => {
  await db.exec("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [c ? JSON.stringify(c) : ""]); await db.exec(`set local role ${role}`);
    const r = (await db.query(s, p)).rows; await db.exec("commit"); return r;
  } catch (e) { await db.exec("rollback"); throw e; }
};
export const refused = async (p) => { try { await p; } catch (e) { return e.message; } return "ALLOWED"; };

// everything a rollback must put back
export const SHAPE = `select json_build_object(
  'tables', (select json_agg(c.oid::regclass::text || ' ' || c.relkind::text || c.relrowsecurity::text || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a), '-') order by c.oid::regclass::text) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private', 'storage')),
  'policies', (select json_agg(p order by schemaname, tablename, policyname) from pg_policies p),
  'functions', (select json_agg(pg_get_functiondef(p.oid) || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), 'default') order by p.oid::regprocedure::text) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)),
  'triggers', (select json_agg(tgrelid::regclass::text || tgname || tgenabled::text order by tgrelid::regclass::text, tgname) from pg_trigger where not tgisinternal),
  'constraints', (select json_agg(conrelid::regclass::text || conname || pg_get_constraintdef(oid) order by conrelid::regclass::text, conname) from pg_constraint where connamespace = 'public'::regnamespace),
  'accounts', (select json_agg(u order by id) from auth.users u))::text as s`;
export const shape = async (db) => (await sql(db, SHAPE))[0].s;

// The drivers' form, signed out: every call it makes, and what each one answered.
export async function driversForm(d) {
  const anon = (s, p) => as(d, null, s, p, "anon"), out = [];
  await d.exec(`insert into public.stations (station_name) values ('S1'); insert into public.vehicles (vehicle_plate, is_active) values ('T 1', true), ('T 2', false);
    insert into public.drivers (identity_number, full_name, project, is_active) values ('${ACTIVE}', 'TEST DRIVER ONE', 'FDP', true), ('${INACTIVE}', 'TEST DRIVER TWO', 'FDP', false);`);
  out.push(await anon("select station_name from public.stations order by station_name"), await anon("select vehicle_plate from public.vehicles where is_active = true order by vehicle_plate"));
  out.push(await anon("select public.get_driver_name($1) as n, public.get_driver_name($2) as gone", [ACTIVE, INACTIVE]), await anon("select allowed, remaining_seconds from public.get_reinforcement_cooldown($1)", [ACTIVE]));
  const fuel = () => anon("select public.submit_reinforcement_request(p_identity_number => $1, p_full_name => 'x', p_vehicle_plate => 'T 1', p_amount => 50) is not null as saved", [ACTIVE]);
  const shift = (nid) => anon("select public.submit_shift_entry(p_identity_number => $1, p_full_name => 'x', p_vehicle_plate => 'T 1', p_station_name => 'S1', p_odo_reading => 100) is not null as saved", [nid]);
  out.push(await refused(fuel()), await shift(ACTIVE), await refused(shift(INACTIVE)), await fuel(), (await refused(fuel())).slice(0, 29));
  for (const s of ["select * from public.drivers", "select model from public.vehicles", "insert into storage.objects (bucket_id, name) values ('shift-media', 'x')"]) out.push(await refused(anon(s)));
  out.push(await sql(d, "select identity_number, full_name, shift_type from public.shift_entries"), await sql(d, "select full_name, amount::int from public.reinforcement_requests"));
  return out;
}
