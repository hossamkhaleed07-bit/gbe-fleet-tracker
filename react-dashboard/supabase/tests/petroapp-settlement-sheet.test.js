// PetroApp Wallet: importing a filled settlement sheet (migration 071) against a real Postgres
// (PGlite): admins only, December onward, the right invoices for the settlement (SUP Use only
// at month end), code format, one code per person, codes never used before, invoices changed
// since the export, all-or-nothing, the exact settlement date (070) and the status history.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const STUB = readFileSync(here("./supabase-stub.sql"), "utf8");
const M066 = readFileSync(here("../migrations/066_petroapp_wallet.sql"), "utf8");
const M070 = readFileSync(here("../migrations/070_petroapp_settlement_dates.sql"), "utf8");
const MIGRATION = readFileSync(here("../migrations/071_petroapp_settlement_sheet.sql"), "utf8");
const ROLLBACK = readFileSync(here("../migrations/071_rollback.sql"), "utf8");

const USERS = {
  admin: { sub: "00000000-0000-0000-0000-00000000000a", email: "admin@gbe.sa", app_metadata: { role: "admin" } },
  fleet: { sub: "00000000-0000-0000-0000-00000000000f", email: "fleet@gbe.sa", app_metadata: { role: "fleet_manager" } },
  viewer: { sub: "00000000-0000-0000-0000-0000000000ee", email: "viewer@gbe.sa", app_metadata: { role: "viewer" } },
};

let db;
async function as(user, sql, params = []) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(USERS[user])]);
  await db.exec("set role authenticated");
  try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); await db.query("select set_config('request.jwt.claims', '', false)"); }
}
const sqlEditor = async (sql, params = []) => (await db.query(sql, params)).rows;
async function rejects(promise, code) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected ${code}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(code);
  return err;
}

const ids = {};
async function inv(key, { date, use = "DA Use", nid, cost = 10, status = "Being Processed", code = null, source = "PetroApp" }) {
  const r = await sqlEditor(
    `insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, amount, vat, status, use_type, branch, nid, deduction_code)
     values ($1, $2, $3, $4, round($4 / 1.15, 2), $4 - round($4 / 1.15, 2), $5, $6, 'GBE-CRD-1', $7, $8) returning id`,
    [source, key, date, cost, status, use, nid, code]);
  ids[key] = r[0].id;
}
const row = (key, code, nid, cost = 10, group = "DA") => ({ invoice_id: ids[key], code, nid, cost, group });
const first = (rows, extra = {}) => ({ kind: "first_half", period_from: "2026-12-01", period_to: "2026-12-15", settled_on: "2026-12-16",
  file_name: "settlement.xlsx", export_id: "exp-1", export_hash: "abc", rows, ...extra });
const doImport = (batch, user = "admin") =>
  as(user, "select public.petroapp_wallet_import_settlement($1::jsonb) as r", [JSON.stringify(batch)]).then(r => r[0].r);
const invoice = (key) => sqlEditor("select status, deduction_code from public.fuel_invoice_records where id = $1", [ids[key]]).then(r => r[0]);
const counts = () => sqlEditor(`select (select count(*)::int from public.petroapp_settlement_batches) as batches,
  (select count(*)::int from public.petroapp_settlement_batch_invoices) as rows,
  (select count(*)::int from public.petroapp_settlement_dates) as dates,
  (select count(*)::int from public.fuel_invoice_records where status = 'Added') as added`).then(r => r[0]);

// December drivers (A: two invoices, B: one), a supervisor (SUP Use), an invoice of 16 Dec,
// one of November, an invoice already settled with code 100, and another provider.
async function install() {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(M066);
  await db.exec(M070);
  await db.exec("select set_config('petroapp_wallet.today', '2026-12-16', false)");
  await inv("a1", { date: "2026-12-02", nid: "111", cost: 40 });
  await inv("a2", { date: "2026-12-15", nid: "111", cost: 25.5, use: "FDP use" });
  await inv("b1", { date: "2026-12-10", nid: "222", cost: 60 });
  await inv("sup", { date: "2026-12-05", nid: "333", cost: 70, use: "SUP Use" });
  await inv("late", { date: "2026-12-16", nid: "222", cost: 15 });
  await inv("nov", { date: "2026-11-14", nid: "111", cost: 30 });
  await inv("old", { date: "2026-11-03", nid: "444", cost: 20, status: "Added", code: "GBE-FD-LON-100" });
  await inv("lh", { date: "2026-12-03", nid: "555", cost: 90, use: "LH use" });
  await db.exec(MIGRATION);
}
beforeEach(() => install());

describe("a good import", () => {
  it("sets code and Added on every invoice, saves the batch and its invoices", async () => {
    const r = await doImport(first([row("a1", "GBE-FD-LON-200", "111", 40), row("a2", "gbe-fd-lon-200 ", "111", 25.5, "FDP"), row("b1", "GBE-FD-LON-201", "222", 60)]));
    expect(r).toMatchObject({ codes: 2, invoices: 3 });
    expect(Number(r.total)).toBe(125.5);
    expect(await invoice("a1")).toEqual({ status: "Added", deduction_code: "GBE-FD-LON-200" });
    expect(await invoice("a2")).toEqual({ status: "Added", deduction_code: "GBE-FD-LON-200" });
    expect(await invoice("b1")).toEqual({ status: "Added", deduction_code: "GBE-FD-LON-201" });
    expect(await invoice("sup")).toEqual({ status: "Being Processed", deduction_code: null });
    const [b] = await sqlEditor("select kind, period_from::text as f, period_to::text as t, settled_on::text as s, file_name, export_id, export_hash, codes, invoices, total::text as total, created_by, created_by_email from public.petroapp_settlement_batches");
    expect(b).toEqual({ kind: "first_half", f: "2026-12-01", t: "2026-12-15", s: "2026-12-16", file_name: "settlement.xlsx", export_id: "exp-1",
      export_hash: "abc", codes: 2, invoices: 3, total: "125.5", created_by: USERS.admin.sub, created_by_email: "admin@gbe.sa" });
    const rows = await sqlEditor("select invoice_number, group_name, nid, deduction_code, cost::text as cost from public.petroapp_settlement_batch_invoices order by invoice_number");
    expect(rows).toEqual([
      { invoice_number: "a1", group_name: "DA", nid: "111", deduction_code: "GBE-FD-LON-200", cost: "40" },
      { invoice_number: "a2", group_name: "FDP", nid: "111", deduction_code: "GBE-FD-LON-200", cost: "25.5" },
      { invoice_number: "b1", group_name: "DA", nid: "222", deduction_code: "GBE-FD-LON-201", cost: "60" }]);
  });

  it("the exact settlement date: one 070 date per code, with the batch", async () => {
    const r = await doImport(first([row("a1", "GBE-FD-LON-200", "111", 40), row("b1", "GBE-FD-LON-201", "222", 60)]));
    const dates = await sqlEditor("select code_key, settled_on::text as d, batch_id, note, set_by_email from public.petroapp_settlement_dates order by code_key");
    expect(dates.map(d => [d.code_key, d.d, d.batch_id])).toEqual([["GBE-FD-LON-200", "2026-12-16", r.batch], ["GBE-FD-LON-201", "2026-12-16", r.batch]]);
    expect(dates[0].note).toBe("Settlement import 2026-12-01 to 2026-12-15 (settlement.xlsx)");
    expect(dates[0].set_by_email).toBe("admin@gbe.sa");
  });

  it("the status history logs Being Processed -> Added with the code", async () => {
    await doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)]));
    const h = await sqlEditor("select old_status, new_status, old_deduction_code, new_deduction_code, changed_by_email from public.fuel_invoice_status_history where invoice_id = $1 and change = 'update'", [ids.a1]);
    expect(h).toEqual([{ old_status: "Being Processed", new_status: "Added", old_deduction_code: null, new_deduction_code: "GBE-FD-LON-200", changed_by_email: "admin@gbe.sa" }]);
  });

  it("month end: drivers 16-31 and supervisors for the whole month", async () => {
    await db.exec("select set_config('petroapp_wallet.today', '2027-01-03', false)");
    const r = await doImport({ ...first([row("late", "GBE-FD-LON-300", "222", 15), row("sup", "GBE-FD-LON-301", "333", 70, "SUP")]),
      kind: "month_end", period_from: "2026-12-16", period_to: "2026-12-31", settled_on: "2027-01-02" });
    expect(r.invoices).toBe(2);
    expect(await invoice("sup")).toEqual({ status: "Added", deduction_code: "GBE-FD-LON-301" });
  });
});

describe("what is refused (and then nothing is saved)", () => {
  const nothingSaved = async () => {
    expect(await counts()).toEqual({ batches: 0, rows: 0, dates: 0, added: 1 });
    expect(await invoice("a1")).toEqual({ status: "Being Processed", deduction_code: null });
  };

  it("not an admin", async () => {
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)]), "fleet"), "PETRO_WALLET");
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)]), "viewer"), "PETRO_WALLET");
    await nothingSaved();
  });

  it("November or earlier", async () => {
    await rejects(doImport(first([row("nov", "GBE-FD-LON-200", "111", 30)], { period_from: "2026-11-01", period_to: "2026-11-15" })), "PETRO_WALLET_SETTLE_BEFORE_DECEMBER");
    await nothingSaved();
  });

  it("a period that is not 1-15 or 16-end", async () => {
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)], { period_to: "2026-12-14" })), "PETRO_WALLET_SETTLE_PERIOD_INVALID");
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)], { kind: "month_end" })), "PETRO_WALLET_SETTLE_PERIOD_INVALID");
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)], { kind: "weekly" })), "PETRO_WALLET_SETTLE_PERIOD_INVALID");
  });

  it("settlement date: required, not in the future, not before the period end", async () => {
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)], { settled_on: "" })), "PETRO_WALLET_DATE_REQUIRED");
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)], { settled_on: "2026-12-17" })), "PETRO_WALLET_FUTURE_DATE");
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)], { settled_on: "2026-12-13" })), "PETRO_WALLET_SETTLE_DATE_BEFORE_PERIOD_END");
    await nothingSaved();
  });

  it("no rows", async () => {
    await rejects(doImport(first([])), "PETRO_WALLET_SETTLE_NO_ROWS");
  });

  it("code format", async () => {
    const e = await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40), row("b1", "GBE-LON-201", "222", 60)])), "PETRO_WALLET_SETTLE_CODE_FORMAT");
    expect(e.hint).toBe("GBE-LON-201");
    await rejects(doImport(first([row("a1", "", "111", 40)])), "PETRO_WALLET_SETTLE_CODE_FORMAT");
    await nothingSaved();
  });

  it("one code for two people, or two codes for one person", async () => {
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40), row("b1", "GBE-FD-LON-200", "222", 60)])), "PETRO_WALLET_SETTLE_CODE_DUPLICATE");
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40), row("a2", "GBE-FD-LON-201", "111", 25.5)])), "PETRO_WALLET_SETTLE_NID_TWO_CODES");
    await nothingSaved();
  });

  it("the same invoice twice", async () => {
    await rejects(doImport(first([row("a1", "GBE-FD-LON-200", "111", 40), row("a1", "GBE-FD-LON-200", "111", 40)])), "PETRO_WALLET_SETTLE_DUPLICATE_INVOICE");
  });

  it("a code used before: on an invoice or in the settlement dates", async () => {
    const e = await rejects(doImport(first([row("a1", "gbe-fd-lon-100", "111", 40)])), "PETRO_WALLET_SETTLE_CODE_USED");
    expect(e.hint).toBe("GBE-FD-LON-100");
    await doImport(first([row("b1", "GBE-FD-LON-201", "222", 60)]));
    await rejects(doImport(first([row("a1", "GBE-FD-LON-201", "111", 40)])), "PETRO_WALLET_SETTLE_CODE_USED");
  });

  it("an invoice changed since the export: cost, NID, status, or coded meanwhile", async () => {
    const changed = (r) => rejects(doImport(first([row("b1", "GBE-FD-LON-201", "222", 60), r])), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");
    let e = await changed(row("a1", "GBE-FD-LON-200", "111", 35));
    expect(e.hint).toBe("a1");
    await changed(row("a1", "GBE-FD-LON-200", "999", 40));
    await sqlEditor("update public.fuel_invoice_records set status = 'Not Required' where id = $1", [ids.a1]);
    await changed(row("a1", "GBE-FD-LON-200", "111", 40));
    await sqlEditor("update public.fuel_invoice_records set status = 'Being Processed', deduction_code = 'GBE-FD-LON-150' where id = $1", [ids.a1]);
    e = await changed(row("a1", "GBE-FD-LON-200", "111", 40));
    expect(await invoice("b1")).toEqual({ status: "Being Processed", deduction_code: null });
    expect((await counts()).batches).toBe(0);
  });

  it("an invoice outside the settlement: SUP Use in a half-month, 16 Dec in 1-15, not an advance, another provider, unknown", async () => {
    await rejects(doImport(first([row("sup", "GBE-FD-LON-200", "333", 70)])), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");
    await rejects(doImport(first([row("late", "GBE-FD-LON-200", "222", 15)])), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");
    await rejects(doImport(first([row("lh", "GBE-FD-LON-200", "555", 90)])), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");
    await inv("ald", { date: "2026-12-04", nid: "666", source: "Aldrees" });
    await rejects(doImport(first([row("ald", "GBE-FD-LON-200", "666", 10)])), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");
    await rejects(doImport(first([{ invoice_id: "00000000-0000-0000-0000-000000000001", code: "GBE-FD-LON-200", nid: "1", cost: 1 }])), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");
    await nothingSaved();
  });

  it("the same file twice: the second import is refused", async () => {
    const batch = first([row("a1", "GBE-FD-LON-200", "111", 40)]);
    await doImport(batch);
    await rejects(doImport(batch), "PETRO_WALLET_SETTLE_CODE_USED");
    expect((await counts()).batches).toBe(1);
  });
});

describe("the log and access", () => {
  it("nobody can change or delete a batch, the app cannot write the tables", async () => {
    await doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)]));
    await rejects(sqlEditor("update public.petroapp_settlement_batches set total = 0"), "PETRO_WALLET");
    await rejects(sqlEditor("delete from public.petroapp_settlement_batch_invoices"), "PETRO_WALLET");
    await rejects(as("admin", "insert into public.petroapp_settlement_batches (kind, period_from, period_to, settled_on, codes, invoices, total) values ('first_half', '2026-12-01', '2026-12-15', '2026-12-15', 0, 0, 0)"), "permission denied");
  });

  it("admin and fleet manager read the batches; the viewer sees none", async () => {
    await doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)]));
    expect(await as("admin", "select count(*)::int as n from public.petroapp_settlement_batch_invoices")).toEqual([{ n: 1 }]);
    expect(await as("fleet", "select count(*)::int as n from public.petroapp_settlement_batches")).toEqual([{ n: 1 }]);
    expect(await as("viewer", "select count(*)::int as n from public.petroapp_settlement_batches")).toEqual([{ n: 0 }]);
  });
});

describe("install and rollback", () => {
  it("installing twice stops", async () => {
    await rejects(db.exec(MIGRATION), "already installed");
    await db.exec("rollback");
  });

  it("rollback: removes everything when nothing was imported", async () => {
    await db.exec(ROLLBACK);
    expect((await sqlEditor("select to_regclass('public.petroapp_settlement_batches') as t"))[0].t).toBeNull();
  });

  it("rollback stops once a settlement was imported, unless told to drop the batches", async () => {
    await doImport(first([row("a1", "GBE-FD-LON-200", "111", 40)]));
    await rejects(db.exec(ROLLBACK), "already imported");
    await db.exec("rollback");
    await db.exec(ROLLBACK.replace("-- select set_config('petroapp_wallet.drop_settlement_batches'", "select set_config('petroapp_wallet.drop_settlement_batches'"));
    expect((await sqlEditor("select to_regclass('public.petroapp_settlement_batch_invoices') as t"))[0].t).toBeNull();
    expect(await invoice("a1")).toEqual({ status: "Added", deduction_code: "GBE-FD-LON-200" });
  });
});
