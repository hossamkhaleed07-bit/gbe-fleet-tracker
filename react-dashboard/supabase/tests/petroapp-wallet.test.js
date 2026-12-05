// PetroApp Wallet (migration 066) against a real Postgres (PGlite): the balance formula,
// append-only entries, unique request numbers, the Excel import, every PetroApp invoice
// deducted (read live, no link to 060), the 14-day average and days left, and access
// (admin writes, fleet manager reads, viewer and project supervisors see nothing).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const STUB = readFileSync(here("./supabase-stub.sql"), "utf8");
const MIGRATION = readFileSync(here("../migrations/066_petroapp_wallet.sql"), "utf8");
const ROLLBACK = readFileSync(here("../migrations/066_rollback.sql"), "utf8");

const USERS = {
  admin: { sub: "00000000-0000-0000-0000-00000000000a", email: "admin@gbe.sa", app_metadata: { role: "admin" } },
  fleet: { sub: "00000000-0000-0000-0000-00000000000f", email: "fleet@gbe.sa", app_metadata: { role: "fleet_manager" } },
  viewer: { sub: "00000000-0000-0000-0000-0000000000ee", email: "viewer@gbe.sa", app_metadata: { role: "viewer" } },
  supervisor: { sub: "00000000-0000-0000-0000-0000000000b1", email: "sup@gbe.sa", app_metadata: { role: "project_supervisor", project: "FDP" } },
};

let db;

async function as(user, sql, params = []) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(USERS[user])]);
  await db.exec("set role authenticated");
  try {
    return (await db.query(sql, params)).rows;
  } finally {
    await db.exec("reset role");
  }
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
const add = (type, amount, date, req = null, note = null) =>
  admin("select public.petroapp_wallet_add_entry($1, $2, $3, $4, null, null, $5) as id", [type, amount, date, req, note]);
const summary = async (user = "admin") => (await as(user, "select public.petroapp_wallet_summary() as s"))[0].s;
const statement = async (user = "admin") => (await as(user, "select * from public.petroapp_wallet_statement()"))
  .map(r => [r.row_date.toISOString().slice(0, 10), r.row_kind, num(r.money_in), num(r.money_out), num(r.running_balance)]);

async function invoice(date, cost, source = "PetroApp") {
  const r = await db.query(
    "insert into public.fuel_invoice_records (data_source, entry_date, cost, invoice_number) values ($1, $2, $3, $4) returning id",
    [source, date, cost, `INV-${Math.random().toString(36).slice(2, 8)}`]);
  return r.rows[0].id;
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIGRATION);
  await db.exec("select set_config('petroapp_wallet.today', '2026-11-30', false)");
});

it("every UPDATE and DELETE in 066 has a WHERE (Supabase rejects them otherwise)", () => {
  const statements = [
    ...[...MIGRATION.matchAll(/\b(?:update|delete\s+from)\s+public\.[^;]*;/gi)].map(m => m[0]),
    ...[...MIGRATION.matchAll(/\bdo\s+update\s+set[^;]*;/gi)].map(m => m[0]),
  ];
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter(s => !/\bwhere\b/i.test(s))).toEqual([]);
});

describe("balance", () => {
  it("opening + recharges + adjustments − PetroApp invoices from the opening date on", async () => {
    await add("opening_balance", 10000, "2026-11-01");
    await add("recharge", 5000, "2026-11-10", "RQ-1");
    await add("adjustment", -150.5, "2026-11-12", null, "PetroApp fee");
    await invoice("2026-10-31", 999);           // before the opening date: ignored
    await invoice("2026-11-02", 400);
    await invoice("2026-11-02", 100.25);
    await invoice("2026-11-05", 300, "Futurehub"); // other provider: ignored
    const s = await summary();
    expect(num(s.opening_balance)).toBe(10000);
    expect(num(s.recharged)).toBe(5000);
    expect(num(s.adjustments)).toBe(-150.5);
    expect(num(s.spent)).toBe(500.25);
    expect(num(s.balance)).toBe(14349.25);
    expect(s.invoice_count).toBe(2);
    expect(s.invoices_loaded_to).toBe("2026-11-02");
  });

  it("no opening balance yet: says so, no figures", async () => {
    const s = await summary();
    expect(s.has_opening).toBe(false);
    expect(s.low_days_threshold).toBe(5);
  });

  it("every PetroApp invoice is deducted, even one with a 060 reversal (060 plays no part)", async () => {
    await db.exec(`create table public.wallet_transactions (id serial primary key, tx_type text, invoice_id uuid)`);
    await add("opening_balance", 1000, "2026-11-01");
    const a = await invoice("2026-11-03", 200);
    const b = await invoice("2026-11-03", 50);
    await db.query("insert into public.wallet_transactions (tx_type, invoice_id) values ('expense', $1), ('expense', $2), ('reversal', $2)", [a, b]);
    const s = await summary();
    expect(num(s.spent)).toBe(250);
    expect(s).not.toHaveProperty("invoices_excluded");
    const day = await admin("select invoice_id from public.petroapp_wallet_day_invoices('2026-11-03')");
    expect(day.map(r => r.invoice_id).sort()).toEqual([a, b].sort());
    expect(await statement()).toEqual([
      ["2026-11-01", "opening_balance", 1000, 0, 1000],
      ["2026-11-03", "invoices", 0, 250, 750],
    ]);
  });

  it("an invoice corrected or deleted on the Invoices page changes the balance at once", async () => {
    await add("opening_balance", 1000, "2026-11-01");
    const a = await invoice("2026-11-03", 200);
    await invoice("2026-11-04", 100);
    expect(num((await summary()).balance)).toBe(700);
    await db.query("update public.fuel_invoice_records set cost = 120 where id = $1", [a]);
    expect(num((await summary()).balance)).toBe(780);
    await db.query("delete from public.fuel_invoice_records where id = $1", [a]);
    expect(num((await summary()).balance)).toBe(900);
  });

  it("066 does not reference 060 at all", () => {
    expect(MIGRATION).not.toMatch(/wallet_transactions|wallet_postings|wallet_periods/);
  });
});

describe("statement", () => {
  it("one row per entry and per invoice day, oldest first, with the running balance", async () => {
    await add("opening_balance", 1000, "2026-11-01");
    await invoice("2026-11-01", 100);
    await invoice("2026-11-01", 50);
    await add("recharge", 500, "2026-11-02", "RQ-1");
    await invoice("2026-11-02", 300);
    await add("adjustment", 20, "2026-11-02", null, "refund from PetroApp");
    const rows = await admin("select row_kind, invoice_count from public.petroapp_wallet_statement()");
    expect(rows.map(r => r.row_kind)).toEqual(["opening_balance", "invoices", "recharge", "adjustment", "invoices"]);
    expect(rows[1].invoice_count).toBe(2);
    expect(await statement()).toEqual([
      ["2026-11-01", "opening_balance", 1000, 0, 1000],
      ["2026-11-01", "invoices", 0, 150, 850],
      ["2026-11-02", "recharge", 500, 0, 1350],
      ["2026-11-02", "adjustment", 20, 0, 1370],
      ["2026-11-02", "invoices", 0, 300, 1070],
    ]);
    expect(num((await summary()).balance)).toBe(1070);
  });
});

describe("average daily spend and days left", () => {
  it("14 days ending on the last loaded invoice day, not today", async () => {
    await add("opening_balance", 10000, "2026-11-01");
    // 14 days, 2026-11-08 … 2026-11-21, 100 a day; today is 2026-11-30 (invoices late)
    for (let d = 8; d <= 21; d++) await invoice(`2026-11-${String(d).padStart(2, "0")}`, 100);
    await invoice("2026-11-03", 700); // outside the window
    const s = await summary();
    expect(s.invoices_loaded_to).toBe("2026-11-21");
    expect(s.avg_window_from).toBe("2026-11-08");
    expect(num(s.avg_daily_spend)).toBe(100);
    expect(num(s.balance)).toBe(10000 - 1400 - 700);
    expect(num(s.days_left)).toBe(79);
    expect(s.is_low).toBe(false);
  });

  it("a wallet younger than 14 days divides by the days since the opening date", async () => {
    await add("opening_balance", 1000, "2026-11-20");
    await invoice("2026-11-20", 100);
    await invoice("2026-11-23", 300);
    const s = await summary();
    expect(s.avg_window_days).toBe(4);
    expect(num(s.avg_daily_spend)).toBe(100);
    expect(num(s.days_left)).toBe(6);
  });

  it("is low when days left drops under the threshold, and the threshold can change", async () => {
    await add("opening_balance", 1000, "2026-11-20");
    await invoice("2026-11-20", 200); // avg 200/day, balance 800 -> 4 days
    let s = await summary();
    expect(num(s.days_left)).toBe(4);
    expect(s.is_low).toBe(true);
    await admin("select public.petroapp_wallet_set_threshold(3)");
    s = await summary("fleet");
    expect(s.low_days_threshold).toBe(3);
    expect(s.is_low).toBe(false);
    await rejects(admin("select public.petroapp_wallet_set_threshold(0)"), "PETRO_WALLET_THRESHOLD_INVALID");
    await rejects(as("fleet", "select public.petroapp_wallet_set_threshold(7)"), "PETRO_WALLET_ADMIN_ONLY");
  });

  it("nothing spent: no average, no days left, not low", async () => {
    await add("opening_balance", 1000, "2026-11-01");
    const s = await summary();
    expect(s.avg_daily_spend).toBeNull();
    expect(s.days_left).toBeNull();
    expect(s.is_low).toBe(false);
  });

  it("balance at or below zero is always low", async () => {
    await add("opening_balance", 100, "2026-11-01");
    await invoice("2026-11-01", 100);
    expect((await summary()).is_low).toBe(true);
  });
});

describe("rules on entries", () => {
  beforeEach(async () => { await add("opening_balance", 1000, "2026-11-01"); });

  it("entries cannot be changed or deleted, even by the admin or the owner", async () => {
    const [{ id }] = await add("recharge", 500, "2026-11-02", "RQ-1");
    await rejects(admin("update public.petroapp_wallet_entries set amount = 1 where id = $1", [id]), "permission denied");
    await rejects(db.query("update public.petroapp_wallet_entries set amount = 1 where id = $1", [id]), "PETRO_WALLET_APPEND_ONLY");
    await rejects(db.query("delete from public.petroapp_wallet_entries where id = $1", [id]), "PETRO_WALLET_APPEND_ONLY");
    await rejects(db.query("truncate public.petroapp_wallet_entries"), "PETRO_WALLET_APPEND_ONLY");
  });

  it("only one opening balance", async () => {
    await rejects(add("opening_balance", 5, "2026-11-02"), "PETRO_WALLET_OPENING_ALREADY_SET");
  });

  it("a request number is used once (any case or spaces)", async () => {
    await add("recharge", 500, "2026-11-02", "RQ-1");
    await rejects(add("recharge", 500, "2026-11-03", " rq-1 "), "PETRO_WALLET_DUPLICATE_REQUEST_NUMBER");
  });

  it("checks amount, date, reason and request number", async () => {
    await rejects(add("recharge", 0, "2026-11-02", "RQ-2"), "PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE");
    await rejects(add("recharge", -5, "2026-11-02", "RQ-2"), "PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE");
    await rejects(add("recharge", 10.123, "2026-11-02", "RQ-2"), "PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS");
    await rejects(add("recharge", 10, "2026-11-02"), "PETRO_WALLET_REQUEST_NUMBER_REQUIRED");
    await rejects(add("recharge", 10, "2026-12-01", "RQ-2"), "PETRO_WALLET_FUTURE_DATE");
    await rejects(add("recharge", 10, "2026-10-31", "RQ-2"), "PETRO_WALLET_BEFORE_OPENING");
    await rejects(add("adjustment", 10, "2026-11-02", null, "  "), "PETRO_WALLET_REASON_REQUIRED");
    await rejects(add("adjustment", 0, "2026-11-02", null, "zero"), "PETRO_WALLET_AMOUNT_MUST_NOT_BE_ZERO");
    await rejects(add("refund", 10, "2026-11-02"), "PETRO_WALLET_BAD_TYPE");
  });

  it("a recharge before any opening balance is refused", async () => {
    db = new PGlite();
    await db.exec(STUB);
    await db.exec(MIGRATION);
    await rejects(add("recharge", 10, "2026-11-02", "RQ-1"), "PETRO_WALLET_NO_OPENING_BALANCE");
  });

  it("records who added it", async () => {
    await add("recharge", 500, "2026-11-02", "RQ-1");
    const [r] = await admin("select created_by_email, source from public.petroapp_wallet_entries where request_number = 'RQ-1'");
    expect(r).toEqual({ created_by_email: "admin@gbe.sa", source: "manual" });
  });
});

describe("Excel import", () => {
  const imp = (rows) => admin("select public.petroapp_wallet_import_recharges($1::jsonb) as r", [JSON.stringify(rows)]).then(r => r[0].r);
  beforeEach(async () => { await add("opening_balance", 1000, "2026-11-01"); });

  it("adds new requests, skips ones already in and repeats in the file", async () => {
    await add("recharge", 500, "2026-11-02", "RQ-1");
    const r = await imp([
      { request_number: "RQ-1", amount: 500, entry_date: "2026-11-02" },
      { request_number: "RQ-2", amount: 750.5, entry_date: "2026-11-05", payment_reference: "TRX-9", method: "Bank transfer" },
      { request_number: "rq-2", amount: 750.5, entry_date: "2026-11-05" },
    ]);
    expect(r).toEqual({ inserted: 1, skipped_duplicates: 2 });
    const rows = await admin("select request_number, amount, source, payment_reference, method from public.petroapp_wallet_entries where entry_type = 'recharge' order by request_number");
    expect(rows.map(x => [x.request_number, num(x.amount), x.source, x.payment_reference, x.method]))
      .toEqual([["RQ-1", 500, "manual", null, null], ["RQ-2", 750.5, "excel", "TRX-9", "Bank transfer"]]);
    expect(await imp([{ request_number: "RQ-2", amount: 750.5, entry_date: "2026-11-05" }])).toEqual({ inserted: 0, skipped_duplicates: 1 });
  });

  it("one bad row refuses the whole file and says which row", async () => {
    const err = await rejects(imp([
      { request_number: "RQ-3", amount: 100, entry_date: "2026-11-05" },
      { request_number: "RQ-4", amount: 100, entry_date: "2026-10-01" },
    ]), "PETRO_WALLET_BEFORE_OPENING");
    expect(err.message).toContain("(PETRO_WALLET_IMPORT_ROW_INVALID row 2)");
    expect(err.hint).toBe("2026-11-01");
    expect((await admin("select count(*)::int as n from public.petroapp_wallet_entries where entry_type = 'recharge'"))[0].n).toBe(0);
    await rejects(imp([{ request_number: "RQ-5", amount: "abc", entry_date: "2026-11-05" }]), "PETRO_WALLET_IMPORT_ROW_INVALID");
    await rejects(imp([]), "PETRO_WALLET_IMPORT_EMPTY");
  });

  it("fleet manager cannot import", async () => {
    await rejects(as("fleet", "select public.petroapp_wallet_import_recharges('[{\"request_number\":\"X\",\"amount\":1,\"entry_date\":\"2026-11-05\"}]'::jsonb)"), "PETRO_WALLET_ADMIN_ONLY");
  });
});

describe("reconciliation", () => {
  it("saves the app balance against ours, with the difference; admin only", async () => {
    await add("opening_balance", 1000, "2026-11-01");
    await invoice("2026-11-10", 200);
    const [{ r }] = await admin("select public.petroapp_wallet_save_check(750, 'Nov 20-29 not loaded yet') as r");
    expect([num(r.app_balance), num(r.system_balance), num(r.difference), r.invoices_loaded_to, r.checked_on])
      .toEqual([750, 800, -50, "2026-11-10", "2026-11-30"]);
    expect(num((await summary("fleet")).last_check.difference)).toBe(-50);
    await rejects(as("fleet", "select public.petroapp_wallet_save_check(1)"), "PETRO_WALLET_ADMIN_ONLY");
    await rejects(db.query("delete from public.petroapp_wallet_checks where true"), "PETRO_WALLET_APPEND_ONLY");
  });
});

describe("access", () => {
  beforeEach(async () => { await add("opening_balance", 1000, "2026-11-01"); });

  it("fleet manager reads everything but writes nothing", async () => {
    expect(num((await summary("fleet")).balance)).toBe(1000);
    expect(await statement("fleet")).toHaveLength(1);
    expect(await as("fleet", "select id from public.petroapp_wallet_entries")).toHaveLength(1);
    await rejects(as("fleet", "select public.petroapp_wallet_add_entry('recharge', 1, '2026-11-02', 'RQ-9')"), "PETRO_WALLET_ADMIN_ONLY");
    await rejects(as("fleet", "insert into public.petroapp_wallet_entries (entry_type, amount, entry_date, request_number) values ('recharge', 1, '2026-11-02', 'X')"), "permission denied");
  });

  for (const who of ["viewer", "supervisor"]) {
    it(`${who}: no access at all`, async () => {
      await rejects(summary(who), "PETRO_WALLET_NO_ACCESS");
      await rejects(as(who, "select * from public.petroapp_wallet_statement()"), "PETRO_WALLET_NO_ACCESS");
      await rejects(as(who, "select * from public.petroapp_wallet_day_invoices('2026-11-01')"), "PETRO_WALLET_NO_ACCESS");
      expect(await as(who, "select id from public.petroapp_wallet_entries")).toEqual([]);
      expect(await as(who, "select provider from public.petroapp_wallet_settings")).toEqual([]);
    });
  }

  it("signed-out users cannot call anything", async () => {
    await db.exec("set role anon");
    try {
      await rejects(db.query("select public.petroapp_wallet_summary()"), "permission denied");
    } finally {
      await db.exec("reset role");
    }
  });

  it("private helpers cannot be called directly", async () => {
    await rejects(admin("select private.petroapp_wallet_insert('PetroApp', 'recharge', 1, '2026-11-02', 'X', null, null, null, 'manual')"), "permission denied");
  });
});

describe("install and rollback", () => {
  it("refuses to run twice", async () => {
    await rejects(db.exec(MIGRATION), "STOP: 066 is already installed");
  });

  it("rollback removes everything 066 added, and 066 can run again", async () => {
    await db.exec(ROLLBACK);
    const left = (await db.query(`select count(*)::int as n from pg_class
      where relname like 'petroapp%' or relname like 'fuel_invoice_status_history%'`)).rows[0].n;
    expect(left).toBe(0);
    const fns = (await db.query(`select count(*)::int as n from pg_proc
      where proname like 'petroapp%' or proname = 'fuel_invoice_status_log'`)).rows[0].n;
    expect(fns).toBe(0);
    const triggers = (await db.query(`select count(*)::int as n from pg_trigger where tgname = 'fuel_invoice_status_history_log'`)).rows[0].n;
    expect(triggers).toBe(0);
    await db.exec(MIGRATION);
    expect((await summary()).has_opening).toBe(false);
  });
});
