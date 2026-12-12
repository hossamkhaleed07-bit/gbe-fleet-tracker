// PetroApp service invoices (migration 068) against a real Postgres (PGlite): the invoice and
// its lines, spent = fuel + services, the reversing adjustment saved in the same call (the
// balance never jumps), the oil change link and its duplicate warning, append-only, voids,
// access, and the rollback.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const STUB = readFileSync(here("./supabase-stub.sql"), "utf8");
const M066 = readFileSync(here("../migrations/066_petroapp_wallet.sql"), "utf8");
const MIGRATION = readFileSync(here("../migrations/068_petroapp_service_invoices.sql"), "utf8");
const ROLLBACK = readFileSync(here("../migrations/068_rollback.sql"), "utf8");

// What 068 needs from 058: vehicles (plate, project) and oil_changes with its no-duplicate index.
const OIL_058 = `
create table public.vehicles (vehicle_plate text primary key, model text, project text, oil_interval_km integer);
create table public.oil_changes (
  id uuid primary key default gen_random_uuid(),
  vehicle_plate text not null references public.vehicles (vehicle_plate) on update cascade on delete restrict,
  change_date date, change_odo numeric not null check (change_odo > 0),
  change_interval_km integer not null check (change_interval_km > 0),
  next_odo numeric generated always as (change_odo + change_interval_km) stored,
  notes text, invoice_photo_path text, recorded_by uuid, recorded_by_email text,
  created_at timestamptz not null default now());
create unique index oil_changes_no_duplicate on public.oil_changes (vehicle_plate, coalesce(change_date, date '1900-01-01'), change_odo);
insert into public.vehicles values ('DXA-3502', 'Dyna', 'FDP', null), ('NOP-1', 'i10', null, null);
`;

const USERS = {
  admin: { sub: "00000000-0000-0000-0000-00000000000a", email: "admin@gbe.sa", app_metadata: { role: "admin" } },
  fleet: { sub: "00000000-0000-0000-0000-00000000000f", email: "fleet@gbe.sa", app_metadata: { role: "fleet_manager" } },
  viewer: { sub: "00000000-0000-0000-0000-0000000000ee", email: "viewer@gbe.sa", app_metadata: { role: "viewer" } },
};

let db;
async function as(user, sql, params = []) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(USERS[user])]);
  await db.exec("set role authenticated");
  try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); }
}
const admin = (sql, params) => as("admin", sql, params);
async function rejects(promise, code) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected ${code}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(code);
  return err;
}
const num = (v) => (v == null ? v : Number(v));
const entry = (type, amount, date, req = null, note = null) =>
  admin("select public.petroapp_wallet_add_entry($1, $2, $3, $4, null, null, $5) as id", [type, amount, date, req, note]);
const summary = async (user = "admin") => (await as(user, "select public.petroapp_wallet_summary() as s"))[0].s;
const statement = async () => (await admin("select * from public.petroapp_wallet_statement()"))
  .map(r => [r.row_date.toISOString().slice(0, 10), r.row_kind, num(r.money_in), num(r.money_out), num(r.running_balance)]);
const fuel = (date, cost) => db.query("insert into public.fuel_invoice_records (data_source, entry_date, cost, invoice_number) values ('PetroApp', $1, $2, $3)",
  [date, cost, `INV-${Math.random().toString(36).slice(2, 8)}`]);

// Receipt 317652 as the user gave it.
const RECEIPT = {
  receipt_number: "317652", invoice_date: "2026-12-08", vehicle_plate: "DXA-3502", odometer: 355069,
  provider_name: "بنشر الترا الماسي", provider_city: "Taif", service_type: "oil_change",
};
const LINES = [
  { description: "Shell Rimula 15W40", quantity: 9, before_vat: 121.14, vat: 18.171, total: 139.311 },
  { description: "Service fee", quantity: 1, before_vat: 19.8, vat: 2.97, total: 22.77 },
  { description: "Oil filter Mitsubishi ME227821", quantity: 1, before_vat: 71, vat: 10.65, total: 81.65 },
];
const addService = (inv = RECEIPT, lines = LINES, reverse = null, note = null, oil = null, user = "admin") =>
  as(user, "select public.petroapp_service_invoice_add($1, $2, $3, $4, $5) as r",
    [JSON.stringify(inv), JSON.stringify(lines), reverse, note, oil && JSON.stringify(oil)]).then(r => r[0].r);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(OIL_058);
  await db.exec(M066);
  await db.exec(MIGRATION);
  await db.exec("select set_config('petroapp_wallet.today', '2026-12-12', false)");
  await entry("opening_balance", 10000, "2026-11-01");
});

it("every UPDATE and DELETE in 068 has a WHERE (Supabase rejects them otherwise)", () => {
  const statements = [...MIGRATION.matchAll(/\b(?:update|delete\s+from)\s+public\.[^;]*;/gi)].map(m => m[0]);
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter(s => !/\bwhere\b/i.test(s))).toEqual([]);
});

describe("service invoice", () => {
  it("saves receipt 317652 with its lines and totals; the project comes from the vehicle", async () => {
    const r = await addService();
    const [inv] = await admin("select * from public.petroapp_service_invoices where id = $1", [r.id]);
    expect([num(inv.subtotal), num(inv.vat), num(inv.total), inv.project, inv.service_type]).toEqual([211.94, 31.791, 243.731, "FDP", "oil_change"]);
    const lines = await admin("select line_no, total from public.petroapp_service_invoice_lines where invoice_id = $1 order by line_no", [r.id]);
    expect(lines.map(l => num(l.total))).toEqual([139.311, 22.77, 81.65]);
  });

  it("spent = fuel + services; recharges are untouched", async () => {
    await entry("recharge", 5000, "2026-11-10", "RQ-1");
    await fuel("2026-12-08", 100);
    await addService();
    const s = await summary();
    expect([num(s.recharged), num(s.spent_fuel), num(s.spent_services), num(s.spent), num(s.balance), s.service_count])
      .toEqual([5000, 100, 243.731, 343.731, 14656.269, 1]);
    const st = await statement();
    expect(st.at(-1)).toEqual(["2026-12-08", "services", 0, 243.731, 14656.269]);
  });

  it("rejects: duplicate receipt, lines that do not add up, unknown vehicle, no project, no odometer for an oil change", async () => {
    await addService();
    await rejects(addService({ ...RECEIPT, receipt_number: " 317652 " }), "PETRO_SERVICE_DUPLICATE_RECEIPT");
    await rejects(addService({ ...RECEIPT, receipt_number: "2" }, [{ ...LINES[0], total: 139.3 }]), "PETRO_SERVICE_LINE_TOTAL_MISMATCH");
    await rejects(addService({ ...RECEIPT, receipt_number: "3", vehicle_plate: "XXX" }), "PETRO_SERVICE_VEHICLE_NOT_FOUND");
    await rejects(addService({ ...RECEIPT, receipt_number: "4", vehicle_plate: "NOP-1" }), "PETRO_SERVICE_PROJECT_REQUIRED");
    await rejects(addService({ ...RECEIPT, receipt_number: "5", odometer: null }), "PETRO_SERVICE_ODOMETER_REQUIRED");
    await rejects(addService({ ...RECEIPT, receipt_number: "6", invoice_date: "2026-12-13" }), "PETRO_WALLET_FUTURE_DATE");
    await rejects(addService({ ...RECEIPT, receipt_number: "7", invoice_date: "2026-10-31" }), "PETRO_WALLET_BEFORE_OPENING");
    await rejects(addService({ ...RECEIPT, receipt_number: "8" }, []), "PETRO_SERVICE_NO_LINES");
    expect((await addService({ ...RECEIPT, receipt_number: "9", vehicle_plate: "NOP-1", project: "ADM" })).id).toBeTruthy();
  });

  it("is append-only; a wrong one is voided and stops counting; the PDF can be attached once", async () => {
    const { id } = await addService();
    await rejects(db.query("update public.petroapp_service_invoices set total = 1, subtotal = 1, vat = 0 where id = $1", [id]), "PETRO_WALLET_APPEND_ONLY");
    await rejects(db.query("delete from public.petroapp_service_invoices where id = $1", [id]), "PETRO_WALLET_APPEND_ONLY");
    await rejects(db.query("delete from public.petroapp_service_invoice_lines where invoice_id = $1", [id]), "PETRO_WALLET_APPEND_ONLY");
    await admin("select public.petroapp_service_invoice_attach_pdf($1, 'x/317652.pdf')", [id]);
    await rejects(admin("select public.petroapp_service_invoice_attach_pdf($1, 'y.pdf')", [id]), "PETRO_SERVICE_PDF_ALREADY_ATTACHED");
    await rejects(admin("select public.petroapp_service_invoice_void($1, '')", [id]), "PETRO_WALLET_REASON_REQUIRED");
    await admin("select public.petroapp_service_invoice_void($1, 'wrong vehicle')", [id]);
    await rejects(admin("select public.petroapp_service_invoice_void($1, 'again')", [id]), "PETRO_SERVICE_ALREADY_VOIDED");
    const s = await summary();
    expect([num(s.spent_services), num(s.balance)]).toEqual([0, 10000]);
  });
});

describe("the adjustment entered by mistake", () => {
  it("is reversed in the same call: the balance moves only by the 0.001 the adjustment could not hold", async () => {
    const [{ id: wrong }] = await entry("adjustment", -243.73, "2026-12-08", null, "PetroApp fee");
    const before = num((await summary()).balance);
    const r = await addService(RECEIPT, LINES, wrong, "entered as fee by mistake, recorded as service invoice 317652");
    const after = num((await summary()).balance);
    expect(Math.round((after - before) * 1000) / 1000).toBe(-0.001);
    const [rev] = await admin("select * from public.petroapp_wallet_entries where id = $1", [r.reversal_id]);
    expect([num(rev.amount), rev.entry_date.toISOString().slice(0, 10), rev.reverses_entry_id, rev.service_invoice_id, rev.note])
      .toEqual([243.73, "2026-12-08", wrong, r.id, "entered as fee by mistake, recorded as service invoice 317652"]);
    // the day in the statement: −243.73, +243.73, −243.731
    const day = (await statement()).filter(x => x[0] === "2026-12-08").map(x => [x[1], x[2], x[3]]);
    expect(day).toEqual([["adjustment", 0, 243.73], ["adjustment", 243.73, 0], ["services", 0, 243.731]]);
  });

  it("a default reason is written when none is given; an adjustment is reversed only once", async () => {
    const [{ id: wrong }] = await entry("adjustment", -243.73, "2026-12-08", null, "fee");
    const r = await addService(RECEIPT, LINES, wrong);
    const [rev] = await admin("select note from public.petroapp_wallet_entries where id = $1", [r.reversal_id]);
    expect(rev.note).toBe("Entered as fee by mistake, recorded as service invoice 317652");
    await rejects(addService({ ...RECEIPT, receipt_number: "2" }, LINES, wrong), "PETRO_SERVICE_REVERSE_ALREADY");
    await rejects(addService({ ...RECEIPT, receipt_number: "3" }, LINES, r.reversal_id), "PETRO_SERVICE_REVERSE_NOT_ADJUSTMENT");
  });

  it("nothing is saved when the reversal is wrong (amount, type): one transaction", async () => {
    const [{ id: other }] = await entry("adjustment", -34.5, "2026-11-01", null, "smart cards");
    const [{ id: rq }] = await entry("recharge", 500, "2026-11-02", "RQ-9");
    await rejects(addService(RECEIPT, LINES, other), "PETRO_SERVICE_REVERSE_AMOUNT_MISMATCH");
    await rejects(addService(RECEIPT, LINES, rq), "PETRO_SERVICE_REVERSE_NOT_ADJUSTMENT");
    expect((await db.query("select count(*)::int n from public.petroapp_service_invoices")).rows[0].n).toBe(0);
  });
});

describe("oil change", () => {
  it("creates the oil change with the invoice, linked to it", async () => {
    const r = await addService(RECEIPT, LINES, null, null, { action: "create", interval_km: 5000 });
    const [o] = await db.query("select * from public.oil_changes where id = $1", [r.oil_change_id]).then(x => x.rows);
    expect([o.vehicle_plate, o.change_date.toISOString().slice(0, 10), num(o.change_odo), num(o.next_odo), o.service_invoice_id, o.recorded_by_email])
      .toEqual(["DXA-3502", "2026-12-08", 355069, 360069, r.id, "admin@gbe.sa"]);
  });

  it("warns when the same change is already there; links to it instead, or creates anyway when forced", async () => {
    await db.query("insert into public.oil_changes (vehicle_plate, change_date, change_odo, change_interval_km) values ('DXA-3502', '2026-12-07', 355000, 5000)");
    const matches = await admin("select * from public.petroapp_service_oil_matches('DXA-3502', '2026-12-08', 355069)");
    expect(matches.length).toBe(1);
    await rejects(addService(RECEIPT, LINES, null, null, { action: "create", interval_km: 5000 }), "PETRO_SERVICE_OIL_NEAR_DUPLICATE");
    const r = await addService(RECEIPT, LINES, null, null, { action: "link", oil_change_id: matches[0].oil_change_id });
    expect(r.oil_change_id).toBe(matches[0].oil_change_id);
    await rejects(addService({ ...RECEIPT, receipt_number: "2" }, LINES, null, null, { action: "link", oil_change_id: matches[0].oil_change_id }), "PETRO_SERVICE_OIL_ALREADY_LINKED");
    const f = await addService({ ...RECEIPT, receipt_number: "3", odometer: 355100 }, LINES, null, null, { action: "create", interval_km: 5000, force: true });
    expect(f.oil_change_id).toBeTruthy();
  });

  it("only for an oil change", async () => {
    await rejects(addService({ ...RECEIPT, service_type: "other" }, LINES, null, null, { action: "create", interval_km: 5000 }), "PETRO_SERVICE_OIL_ONLY_FOR_OIL_CHANGE");
  });
});

describe("access", () => {
  it("admin writes; fleet manager reads only; viewer sees nothing", async () => {
    await rejects(addService(RECEIPT, LINES, null, null, null, "fleet"), "PETRO_WALLET_ADMIN_ONLY");
    await addService();
    expect((await as("fleet", "select count(*)::int n from public.petroapp_service_invoices"))[0].n).toBe(1);
    expect((await as("viewer", "select count(*)::int n from public.petroapp_service_invoices"))[0].n).toBe(0);
    await rejects(as("viewer", "select public.petroapp_wallet_summary()"), "PETRO_WALLET_NO_ACCESS");
    await rejects(as("admin", "insert into public.petroapp_service_invoices (receipt_number, invoice_date, vehicle_plate, service_type, project, subtotal, vat, total) values ('x', '2026-12-01', 'DXA-3502', 'other', 'FDP', 1, 0, 1)"), "permission denied");
  });
});

describe("rollback", () => {
  it("removes 068 and puts back the 066 summary; stops when service invoices exist", async () => {
    await addService();
    await rejects(db.exec(ROLLBACK), "STOP: service invoices were already saved");
    await db.exec("rollback");
    await db.exec(ROLLBACK.replace("-- select set_config('petroapp_wallet.drop_services'", "select set_config('petroapp_wallet.drop_services'"));
    expect((await db.query("select to_regclass('public.petroapp_service_invoices') r")).rows[0].r).toBeNull();
    const s = await summary();
    expect(s.spent_services).toBeUndefined();
    expect(num(s.balance)).toBe(10000);
  });
});
