// Migration 067 against a real Postgres (PGlite): status is required on every
// invoice (Added | Being Processed | Not Required), added NOT VALID, then
// validated once the old rows are fixed; verify queries and rollback.
// Synthetic data only.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const read = (p) => readFileSync(here(p), "utf8");
const STUB = read("./supabase-stub.sql");
const M067 = read("../migrations/067_invoice_status_required.sql");
const V067 = read("../migrations/067_validate.sql");
const R067 = read("../migrations/067_rollback.sql");
const VERIFY = read("../migrations/067_verify.sql");

let db;
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

async function rejects(promise, text) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected ${text}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(text);
}

const insert = (number, status) => db.query(
  `insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, status)
   values ('PetroApp', $1, '2026-12-01', 50, $2) returning id`, [number, status]);
const statusOf = async (number) => (await one("select status from public.fuel_invoice_records where invoice_number = $1", [number])).status;
const constraint = () => one(
  `select convalidated from pg_constraint
   where conrelid = 'public.fuel_invoice_records'::regclass and conname = 'fuel_invoice_records_status_required'`);

// Verify queries, split the way the runbook runs them (one at a time).
const verifyQueries = VERIFY.split(/^-- \d\)/m).slice(1).map(q => q.slice(q.indexOf("\n") + 1));

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  // Invoices from before 067: one with no status, one with a valid status.
  await db.exec(`
    alter table public.fuel_invoice_records alter column status set default 'Being Processed';
    insert into public.fuel_invoice_records (data_source, invoice_number, entry_date, cost, status) values
      ('PetroApp', 'OLD-1', '2026-10-15', 78.02, null),
      ('PetroApp', 'OLD-2', '2026-10-16', 40, 'Added');
  `);
});

describe("067 step 1: the rule, NOT VALID", () => {
  it("installs over old invoices without a status and changes no data", async () => {
    const before = (await db.query("select invoice_number, status, cost from public.fuel_invoice_records order by 1")).rows;
    await db.exec(M067);
    expect(await constraint()).toEqual({ convalidated: false });
    expect((await db.query("select invoice_number, status, cost from public.fuel_invoice_records order by 1")).rows).toEqual(before);
  });

  it("removes the column default", async () => {
    await db.exec(M067);
    const d = await one(`select column_default from information_schema.columns
      where table_schema = 'public' and table_name = 'fuel_invoice_records' and column_name = 'status'`);
    expect(d.column_default).toBeNull();
    await rejects(db.query(
      "insert into public.fuel_invoice_records (data_source, invoice_number, entry_date) values ('PetroApp', 'N-0', '2026-12-01')"),
    "23514");
  });

  it("a new invoice needs one of the three statuses, spelled exactly", async () => {
    await db.exec(M067);
    for (const s of ["Added", "Being Processed", "Not Required"]) await insert(`N-${s}`, s);
    await rejects(insert("N-null", null), "fuel_invoice_records_status_required");
    await rejects(insert("N-empty", ""), "23514");
    await rejects(insert("N-lower", "added"), "23514");
    await rejects(insert("N-space", "Added "), "23514");
    await rejects(insert("N-other", "Pending"), "23514");
  });

  it("an edit must keep a valid status", async () => {
    await db.exec(M067);
    await rejects(db.query("update public.fuel_invoice_records set status = null where invoice_number = 'OLD-2'"), "23514");
    expect(await statusOf("OLD-2")).toBe("Added");
  });

  it("an old invoice with no status can only be edited if its status is set in the same edit", async () => {
    await db.exec(M067);
    await rejects(db.query("update public.fuel_invoice_records set remarks = 'x' where invoice_number = 'OLD-1'"), "23514");
    await db.query("update public.fuel_invoice_records set status = 'Being Processed', remarks = 'x' where invoice_number = 'OLD-1'");
    expect(await statusOf("OLD-1")).toBe("Being Processed");
  });

  it("deleting an old invoice with no status still works", async () => {
    await db.exec(M067);
    await db.query("delete from public.fuel_invoice_records where invoice_number = 'OLD-1'");
    expect((await one("select count(*)::int as n from public.fuel_invoice_records")).n).toBe(1);
  });

  it("stops if it is run twice", async () => {
    await db.exec(M067);
    await rejects(db.exec(M067), "STOP: 067 is already installed");
  });
});

describe("067 step 2: validate", () => {
  it("stops and changes nothing while an invoice has no valid status", async () => {
    await db.exec(M067);
    await rejects(db.exec(V067), "STOP: 1 invoice(s) still have no valid status");
    await db.exec("rollback"); // the SQL Editor ends the failed transaction the same way
    expect(await constraint()).toEqual({ convalidated: false });
  });

  it("validates once the old invoices are fixed", async () => {
    await db.exec(M067);
    await db.query("update public.fuel_invoice_records set status = 'Not Required' where invoice_number = 'OLD-1'");
    await db.exec(V067);
    expect(await constraint()).toEqual({ convalidated: true });
  });

  it("stops if step 1 was not run", async () => {
    await rejects(db.exec(V067), "STOP: run 067_invoice_status_required.sql first");
  });
});

describe("067 verify queries", () => {
  it("run as read-only queries and report the state", async () => {
    expect(verifyQueries).toHaveLength(4);
    await db.exec(M067);
    expect((await db.query(verifyQueries[0])).rows[0]).toEqual({ installed: true, validated: false, no_default: true });
    expect((await db.query(verifyQueries[1])).rows[0].definition).toMatch(/NOT VALID$/);
    expect((await db.query(verifyQueries[2])).rows).toEqual([{ month: "2026-10", data_source: "PetroApp", invoices: 1, sar: "78.02" }]);
    await db.query("update public.fuel_invoice_records set status = 'Added' where invoice_number = 'OLD-1'");
    await db.exec(V067);
    expect((await db.query(verifyQueries[0])).rows[0]).toEqual({ installed: true, validated: true, no_default: true });
    expect((await db.query(verifyQueries[1])).rows[0].definition).not.toMatch(/NOT VALID/);
    expect((await db.query(verifyQueries[2])).rows).toEqual([]);
    expect((await db.query(verifyQueries[3])).rows).toEqual([{ status: "Added", invoices: 2, sar: "118.02" }]);
  });
});

describe("067 rollback", () => {
  it("removes the rule after step 1 or step 2, and keeps every status", async () => {
    await db.exec(M067);
    await db.exec(R067);
    expect(await constraint()).toBeUndefined();
    await insert("N-1", null);
    await db.exec(M067);
    await db.query("update public.fuel_invoice_records set status = 'Added' where status is null");
    await db.exec(V067);
    await db.exec(R067);
    expect(await constraint()).toBeUndefined();
    expect(await statusOf("N-1")).toBe("Added");
    await db.exec(R067); // running it again is harmless
  });
});
