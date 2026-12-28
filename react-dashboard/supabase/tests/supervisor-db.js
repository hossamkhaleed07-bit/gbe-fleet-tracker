// A database like live, just before 077: the Supabase default grants (authenticated gets
// everything on a new table), the real DA Name trigger (054), the real 066 / 070 / 071,
// stations and vehicles open to any signed-in account.  Every person and NID is made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const STUB = read("./supabase-stub.sql");
const M054 = read("../migrations/054_DOC_fuel_invoice_records_before_write.sql");
const DEPS = ["066_petroapp_wallet", "070_petroapp_settlement_dates", "071_petroapp_settlement_sheet"].map(f => read(`../migrations/${f}.sql`));
export const DRIVER = "1000000001";      // in the directory: KNOWN DRIVER
export const NAMELESS = "1000000002";    // in the directory without a name

export async function supervisorDb() {
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(`
    create role service_role nologin bypassrls;
    grant usage on schema public, private to service_role;
    grant usage on schema auth to service_role;
    grant execute on all functions in schema auth to service_role;
    alter default privileges in schema public grant all on tables to authenticated, service_role;
    alter default privileges in schema public grant all on sequences to authenticated, service_role;
    alter default privileges in schema public grant all on functions to authenticated, service_role;
    create table auth.sessions (id uuid primary key, user_id uuid not null);
    create table public.fuel_invoice_da_directory (national_id text primary key, english_name text);
    insert into public.fuel_invoice_da_directory values ('${DRIVER}', 'KNOWN DRIVER'), ('${NAMELESS}', null);
    alter table public.fuel_invoice_da_directory enable row level security;
    create policy "read" on public.fuel_invoice_da_directory for select to authenticated using (private.is_admin() or private.is_fleet_manager());
    create table public.stations (station_name text); insert into public.stations values ('S1');
    create table public.vehicles (vehicle_plate text, is_active boolean); insert into public.vehicles values ('V1', true);
    alter table public.stations enable row level security;
    alter table public.vehicles enable row level security;
    create policy "authenticated can view stations" on public.stations for select to authenticated using (true);
    create policy "authenticated can view vehicles" on public.vehicles for select to authenticated using (true);
    revoke all on public.stations, public.vehicles from anon;
    grant select (station_name) on public.stations to anon;
    grant select (vehicle_plate, is_active) on public.vehicles to anon;
    create policy "anon: form station names" on public.stations for select to anon using (true);
    create policy "anon: form active vehicles" on public.vehicles for select to anon using (is_active);
    drop trigger fuel_invoice_records_before_write on public.fuel_invoice_records;`);
  await db.exec(M054);
  await db.exec(`create trigger fuel_invoice_records_before_write before insert or update on public.fuel_invoice_records
    for each row execute function private.fuel_invoice_records_before_write();`);
  for (const m of DEPS) await db.exec(m);
  return db;
}
