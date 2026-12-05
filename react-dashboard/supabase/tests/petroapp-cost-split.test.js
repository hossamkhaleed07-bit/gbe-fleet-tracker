// Migration 066, cost split part, against a real Postgres (PGlite): who pays (Status),
// who owes an advance (NID, else the card), Branch -> project mapping, the invoice
// status history (database time) and settlement dates, the outstanding advances by
// month and use type, the warnings, and access.  Synthetic data only: made-up names
// and made-up 10-digit numbers.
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
};
const TODAY = "2026-12-05"; // current half-month starts 2026-12-01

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
}

let seq = 0;
async function inv(o) {
  const r = await db.query(
    `insert into public.fuel_invoice_records
       (data_source, invoice_number, entry_date, cost, status, use_type, branch, card_type, nid, da_name, deduction_code)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
    [o.source ?? "PetroApp", o.number ?? `PA-${++seq}`, o.date, o.cost ?? 100, o.status ?? null, o.use ?? null, o.branch ?? null,
      o.card ?? null, o.nid ?? null, o.name ?? null, o.code ?? null]);
  return r.rows[0].id;
}
const split = async (from = "2026-11-01", to = "2026-12-31", user = "admin") =>
  (await as(user, "select public.petroapp_cost_split($1, $2) as s", [from, to]))[0].s;
// numeric values come back as strings; nid_last4 is text on purpose (leading zeros)
const num = (o) => JSON.parse(JSON.stringify(o), (k, v) => (k !== "nid_last4" && typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v));

beforeEach(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIGRATION);
  await db.exec(`select set_config('petroapp_wallet.today', '${TODAY}', false)`);
  seq = 0;
});

describe("who pays: the status decides", () => {
  it("splits company cost, settled, outstanding, waiting and unclassified", async () => {
    await inv({ date: "2026-12-02", cost: 100, status: "Not Required", use: "FDP use", branch: "FDP" });
    await inv({ date: "2026-12-02", cost: 30, status: "Not Required", use: "DA Use", branch: "FDP" }); // DA Use but Not Required: company
    await inv({ date: "2026-12-02", cost: 50, status: "Added", use: "DA Use", branch: "FDP", nid: "1000000001", name: "Driver A", code: "GBE-FD-LON-0001" });
    await inv({ date: "2026-12-02", cost: 40, status: "Being Processed", use: "DA Use", branch: "FDP", nid: "1000000002", name: "Driver B" });
    await inv({ date: "2026-12-02", cost: 20, status: null, use: "DA Use", branch: "FDP", card: "GBE-CRD-9" });         // waiting
    await inv({ date: "2026-12-02", cost: 15, status: null, use: "SUP Use", branch: "FDP", card: "GBE-CRD-9" });        // outstanding on the card
    await inv({ date: "2026-12-02", cost: 7, status: null, use: "DA Use", branch: "FDP", nid: "1000000003" });          // unclassified
    await inv({ date: "2026-12-02", cost: 3, status: null, use: "GBE Vehicle", branch: "FDP" });                         // unclassified
    await inv({ date: "2026-12-02", cost: 999, status: "Not Required", source: "Futurehub" });                           // another provider
    const s = num(await split());
    expect(s.totals).toEqual({
      count: 8, spent: 265, company: 130, advances: 125, settled: 50, outstanding: 75, waiting: 20, unclassified: 10, no_cost: 0,
    });
    expect(s.projects).toEqual([{ project: "FDP", unmapped: false, count: 8, total: 265, company: 130, advances: 125, settled: 50, outstanding: 75, unclassified: 10 }]);
  });

  it("only invoices dated in the range count for totals, projects and people", async () => {
    await inv({ date: "2026-11-30", cost: 10, status: "Not Required", branch: "FDP" });
    await inv({ date: "2026-12-01", cost: 20, status: "Not Required", branch: "FDP" });
    const s = num(await split("2026-12-01", "2026-12-15"));
    expect(s.totals.spent).toBe(20);
    expect(s.from).toBe("2026-12-01");
    expect(s.period_start).toBe("2026-12-01");
  });

  it("refuses a range that ends before it starts", async () => {
    await rejects(split("2026-12-10", "2026-12-01"), "PETRO_WALLET_BAD_RANGE");
  });
});

describe("branch -> project", () => {
  it("maps the four seeded values, ignoring case and extra spaces; the rest is unmapped", async () => {
    await inv({ date: "2026-12-02", cost: 10, status: "Not Required", branch: "  jdl   VAN " });
    await inv({ date: "2026-12-02", cost: 20, status: "Not Required", branch: "LMS" });
    await inv({ date: "2026-12-02", cost: 30, status: "Being Processed", use: "SUP Use", branch: "GBE-CRD-23", card: "GBE-CRD-23" });
    await inv({ date: "2026-12-02", cost: 5, status: "Not Required", branch: null });
    const s = num(await split());
    expect(s.projects.map(p => [p.project, p.unmapped, p.total])).toEqual([["LMS", false, 20], ["JDL", false, 10], [null, true, 35]]); // by total, unmapped last
    expect(s.attention.unmapped).toEqual([{ branch: "", count: 1, sar: 5 }, { branch: "GBE-CRD-23", count: 1, sar: 30 }]);
  });

  it("the admin maps and unmaps a value (logged); the split follows at once", async () => {
    await inv({ date: "2026-12-02", cost: 30, status: "Not Required", branch: "GBE-CRD-23" });
    await admin("select public.petroapp_set_branch_project(' gbe-crd-23 ', ' FDP ')");
    expect(num(await split()).projects).toMatchObject([{ project: "FDP", total: 30 }]);
    await admin("select public.petroapp_set_branch_project('GBE-CRD-23', 'LMS')");
    await admin("select public.petroapp_set_branch_project('GBE-CRD-23', '')");
    expect(num(await split()).projects).toMatchObject([{ project: null, unmapped: true }]);
    const log = await admin("select branch_key, old_project, new_project, changed_by_email from public.petroapp_branch_project_log order by id");
    expect(log).toEqual([
      { branch_key: "gbe-crd-23", old_project: null, new_project: "FDP", changed_by_email: "admin@gbe.sa" },
      { branch_key: "gbe-crd-23", old_project: "FDP", new_project: "LMS", changed_by_email: "admin@gbe.sa" },
      { branch_key: "gbe-crd-23", old_project: "LMS", new_project: null, changed_by_email: "admin@gbe.sa" },
    ]);
    await rejects(admin("delete from public.petroapp_branch_project_log"), "permission denied");
  });

  it("invoices with no Branch can be mapped too", async () => {
    await inv({ date: "2026-12-02", cost: 5, status: "Not Required", branch: "  " });
    await admin("select public.petroapp_set_branch_project('', 'ADM')");
    expect(num(await split()).projects).toMatchObject([{ project: "ADM", total: 5 }]);
  });

  it("lists every Branch value seen and every mapped one for the dialog", async () => {
    await inv({ date: "2026-12-02", cost: 30, status: "Not Required", branch: "GBE-CRD-23" });
    await inv({ date: "2026-12-03", cost: 12, status: "Not Required", branch: "fdp" });
    const rows = num(await as("fleet", "select branch_key, branch, project, invoices, sar from public.petroapp_branch_mapping()"));
    expect(rows).toEqual([
      { branch_key: "gbe-crd-23", branch: "GBE-CRD-23", project: null, invoices: 1, sar: 30 },
      { branch_key: "fdp", branch: "FDP", project: "FDP", invoices: 1, sar: 12 },
      { branch_key: "adm", branch: "ADM", project: "ADM", invoices: 0, sar: 0 },
      { branch_key: "jdl van", branch: "JDL Van", project: "JDL", invoices: 0, sar: 0 },
      { branch_key: "lms", branch: "LMS", project: "LMS", invoices: 0, sar: 0 },
    ]);
  });

  it("only the admin maps; a project name has at most 40 characters", async () => {
    await rejects(as("fleet", "select public.petroapp_set_branch_project('X', 'FDP')"), "PETRO_WALLET_ADMIN_ONLY");
    await rejects(admin("select public.petroapp_set_branch_project('X', $1)", ["P".repeat(41)]), "PETRO_WALLET_PROJECT_TOO_LONG");
    await rejects(as("admin", "insert into public.petroapp_branch_projects (branch_key, branch, project) values ('x', 'X', 'FDP')"), "permission denied");
  });
});

describe("who owes an advance: the NID, else the card", () => {
  it("groups people by NID (name and last 4 digits only), cards without an NID by card", async () => {
    await inv({ date: "2026-12-02", cost: 50, status: "Added", use: "DA Use", branch: "FDP", card: "GBE-CRD-9", nid: "1000000001", name: "Driver A", code: "C-1" });
    await inv({ date: "2026-12-03", cost: 40, status: "Being Processed", use: "DA Use", branch: "FDP", card: "GBE-CRD-9", nid: "1000000001", name: "Driver A" });
    await inv({ date: "2026-12-03", cost: 25, status: "Being Processed", use: "SUP Use", branch: "LMS", card: "GBE-CRD-4", nid: "1000000777", name: "Supervisor S" });
    await inv({ date: "2026-12-03", cost: 15, status: "Being Processed", use: "SUP Use", branch: "LMS", card: "GBE-CRD-4" });
    await inv({ date: "2026-12-04", cost: 20, status: null, use: "DA Use", branch: "FDP", card: "GBE-CRD-9" });
    const s = num(await split());
    const people = s.people.map(({ key, ...p }) => p);
    expect(people).toEqual([
      { name: "Driver A", nid_last4: "0001", card: "GBE-CRD-9", project: "FDP", invoices: 2, fuel: 90, settled: 50, remaining: 40, status: "waiting", oldest_days: 2 },
      { name: "Supervisor S", nid_last4: "0777", card: "GBE-CRD-4", project: "LMS", invoices: 1, fuel: 25, settled: 0, remaining: 25, status: "waiting", oldest_days: 2 },
      { name: null, nid_last4: null, card: "GBE-CRD-9", project: "FDP", invoices: 1, fuel: 20, settled: 0, remaining: 20, status: "waiting", oldest_days: 1 },
      { name: null, nid_last4: null, card: "GBE-CRD-4", project: "LMS", invoices: 1, fuel: 15, settled: 0, remaining: 15, status: "waiting", oldest_days: 2 },
    ]);
    // the full NID never leaves the database
    expect(JSON.stringify(s)).not.toContain("1000000001");
    expect(JSON.stringify(s)).not.toContain("1000000777");
  });

  it("settled when nothing is left; overdue when something from before this half-month is still open", async () => {
    await inv({ date: "2026-11-20", cost: 30, status: "Added", use: "DA Use", nid: "1000000001", name: "Driver A", code: "C-1" });
    await inv({ date: "2026-11-20", cost: 30, status: "Being Processed", use: "DA Use", nid: "1000000002", name: "Driver B" });
    const s = num(await split());
    expect(Object.fromEntries(s.people.map(p => [p.name, [p.status, p.oldest_days]]))).toEqual({ "Driver A": ["settled", null], "Driver B": ["overdue", 15] });
    expect(s.attention.overdue).toEqual({ count: 1, sar: 30, people: 1, oldest_days: 15 });
  });

  it("a name the DA directory did not find ('N/A') is shown as no name", async () => {
    await inv({ date: "2026-12-02", cost: 10, status: "Being Processed", use: "DA Use", nid: "1000000009", name: "N/A" });
    expect(num(await split()).people[0]).toMatchObject({ name: null, nid_last4: "0009" });
  });
});

describe("status history and settlement dates", () => {
  it("logs every new invoice and every change of status, NID or deduction code, with the database time", async () => {
    const id = await inv({ date: "2026-12-02", status: "Being Processed", use: "DA Use", nid: "1000000001" });
    const before = (await db.query("select now() as t")).rows[0].t;
    await admin("update public.fuel_invoice_records set status = 'Added', deduction_code = 'C-1' where id = $1", [id]);
    await admin("update public.fuel_invoice_records set remarks = 'note only' where id = $1", [id]); // not logged
    await admin("update public.fuel_invoice_records set status = 'Added' where id = $1", [id]);       // no change: not logged
    const h = (await db.query("select change, old_status, new_status, new_deduction_code, changed_at, changed_by_email from public.fuel_invoice_status_history where invoice_id = $1 order by id", [id])).rows;
    expect(h.map(r => [r.change, r.old_status, r.new_status, r.new_deduction_code, r.changed_by_email]))
      .toEqual([["insert", null, "Being Processed", null, null], ["update", "Being Processed", "Added", "C-1", "admin@gbe.sa"]]);
    expect(h[1].changed_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it("the history cannot be changed, deleted or written directly; fleet manager reads, viewer does not", async () => {
    await inv({ date: "2026-12-02", status: "Not Required" });
    await rejects(db.query("update public.fuel_invoice_status_history set new_status = 'x'"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(db.query("delete from public.fuel_invoice_status_history"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(as("admin", "insert into public.fuel_invoice_status_history (invoice_id, change) values (gen_random_uuid(), 'insert')"), "permission denied");
    expect((await as("fleet", "select count(*)::int as n from public.fuel_invoice_status_history"))[0].n).toBe(1);
    expect((await as("viewer", "select count(*)::int as n from public.fuel_invoice_status_history"))[0].n).toBe(0);
  });

  it("settlements per deduction code: exact date from the history, else the last edit marked estimated", async () => {
    const exact = await inv({ date: "2026-11-20", cost: 40, status: "Being Processed", use: "DA Use", nid: "1000000001", name: "Driver A" });
    await admin("update public.fuel_invoice_records set status = 'Added', deduction_code = 'GBE-FD-LON-0001' where id = $1", [exact]);
    await inv({ date: "2026-11-21", cost: 60, status: "Added", use: "DA Use", nid: "1000000002", name: "Driver B", code: "GBE-FD-LON-0002" });
    await inv({ date: "2026-11-22", cost: 5, status: "Added", use: "DA Use", nid: "1000000002", name: "Driver B", code: "GBE-FD-LON-0002" });
    const { d } = (await db.query("select ((now() at time zone 'Asia/Riyadh')::date)::text as d")).rows[0];
    const s = num(await split("2026-11-01", "2099-12-31"));
    expect(s.settlements).toEqual([
      { deduction_code: "GBE-FD-LON-0001", name: "Driver A", nid_last4: "0001", card: null, people: 1, invoices: 1, sar: 40, settled_on: d, estimated: false, first_invoice: "2026-11-20", last_invoice: "2026-11-20" },
      { deduction_code: "GBE-FD-LON-0002", name: "Driver B", nid_last4: "0002", card: null, people: 1, invoices: 2, sar: 65, settled_on: d, estimated: true, first_invoice: "2026-11-21", last_invoice: "2026-11-22" },
    ]);
    // a range that ends before the settlement day shows none
    expect(num(await split("2026-11-01", "2026-11-30")).settlements).toEqual([]);
  });
});

describe("outstanding advances, any date", () => {
  it("by month and use type, old months from before any opening balance included", async () => {
    await inv({ date: "2026-09-10", cost: 100, status: "Being Processed", use: "FDP use", branch: "FDP", nid: "1000000001" });
    await inv({ date: "2026-09-25", cost: 50, status: "Being Processed", use: "FDP use", branch: "FDP", nid: "1000000002" });
    await inv({ date: "2026-10-05", cost: 70, status: "Being Processed", use: "GBE Vehicle", branch: "ADM", nid: "1000000003" });
    await inv({ date: "2026-12-03", cost: 20, status: null, use: "DA Use", card: "GBE-CRD-9" });
    await inv({ date: "2026-10-05", cost: 999, status: "Added", use: "DA Use", nid: "1000000004", code: "C" });
    // a second FDP invoice of the same person in September: counted once
    await inv({ date: "2026-09-26", cost: 10, status: "Being Processed", use: "GBE Vehicle", branch: "FDP", nid: "1000000002" });
    const s = num(await split("2026-12-01", "2026-12-15"));
    expect(s.outstanding).toEqual([
      { month: "2026-09", use_type: null, count: 3, sar: 160, waiting: 0, people: 2, oldest_days: 86 },
      { month: "2026-09", use_type: "FDP use", count: 2, sar: 150, waiting: 0, people: 2, oldest_days: 86 },
      { month: "2026-09", use_type: "GBE Vehicle", count: 1, sar: 10, waiting: 0, people: 1, oldest_days: 70 },
      { month: "2026-10", use_type: null, count: 1, sar: 70, waiting: 0, people: 1, oldest_days: 61 },
      { month: "2026-10", use_type: "GBE Vehicle", count: 1, sar: 70, waiting: 0, people: 1, oldest_days: 61 },
      { month: "2026-12", use_type: null, count: 1, sar: 20, waiting: 1, people: 1, oldest_days: 2 },
      { month: "2026-12", use_type: "DA Use", count: 1, sar: 20, waiting: 1, people: 1, oldest_days: 2 },
      { month: null, use_type: null, count: 5, sar: 250, waiting: 1, people: 4, oldest_days: 86 },
      { month: null, use_type: "DA Use", count: 1, sar: 20, waiting: 1, people: 1, oldest_days: 2 },
      { month: null, use_type: "FDP use", count: 2, sar: 150, waiting: 0, people: 2, oldest_days: 86 },
      { month: null, use_type: "GBE Vehicle", count: 2, sar: 80, waiting: 0, people: 2, oldest_days: 70 },
    ]);
    expect(s.attention.overdue).toEqual({ count: 4, sar: 230, people: 3, oldest_days: 86 });
    expect(s.attention.waiting_by_card).toEqual([{ card: "GBE-CRD-9", count: 1, sar: 20, oldest_days: 2 }]);
  });

  it("one row per invoice for the export, filtered by use type, NID as last 4 digits only", async () => {
    await inv({ date: "2026-09-10", number: "PA-1", cost: 100, status: "Being Processed", use: "FDP use", branch: "FDP", card: "GBE-CRD-1", nid: "1000000001", name: "Driver A" });
    await inv({ date: "2026-10-05", number: "PA-2", cost: 70, status: "Being Processed", use: "GBE Vehicle", branch: "ADM" });
    const all = num(await as("fleet", "select * from public.petroapp_outstanding_invoices()"));
    expect(all.map(r => r.invoice_number)).toEqual(["PA-1", "PA-2"]);
    const fdp = num(await as("fleet", "select * from public.petroapp_outstanding_invoices('FDP use')"));
    expect(fdp).toEqual([{ entry_date: "2026-09-10T00:00:00.000Z", invoice_number: "PA-1", card_type: "GBE-CRD-1", branch: "FDP", project: "FDP",
      use_type: "FDP use", status: "Being Processed", person_name: "Driver A", nid_last4: "0001", cost: 100, age_days: 86 }]);
  });
});

describe("warnings", () => {
  it("added with no code, code but not added, being processed with no NID, unclassified", async () => {
    await inv({ date: "2026-12-02", cost: 11, status: "Added", use: "DA Use", nid: "1000000001" });
    await inv({ date: "2026-12-02", cost: 12, status: "Being Processed", use: "DA Use", nid: "1000000002", code: "C-9" });
    await inv({ date: "2026-12-02", cost: 13, status: "Being Processed", use: "DA Use" });
    await inv({ date: "2026-12-02", cost: 14, status: null, use: "GBE Vehicle" });
    const a = num(await split()).attention;
    expect(a.added_no_code).toEqual({ count: 1, sar: 11 });
    expect(a.code_not_added).toEqual({ count: 1, sar: 12 });
    expect(a.processing_no_nid).toEqual({ count: 1, sar: 13 });
    expect(a.unclassified).toEqual({ count: 1, sar: 14 });
    expect(a.period_start).toBe("2026-12-01");
  });
});

describe("access and rollback", () => {
  it("fleet manager reads the split; viewer and anyone else cannot", async () => {
    await inv({ date: "2026-12-02", status: "Not Required" });
    expect(num(await split(undefined, undefined, "fleet")).totals.count).toBe(1);
    await rejects(split(undefined, undefined, "viewer"), "PETRO_WALLET_NO_ACCESS");
    await rejects(as("viewer", "select * from public.petroapp_branch_mapping()"), "PETRO_WALLET_NO_ACCESS");
    await rejects(as("fleet", "select * from private.petroapp_invoices('PetroApp')"), "permission denied");
  });

  it("rollback stops while the history holds a status change, and keeps every invoice", async () => {
    const id = await inv({ date: "2026-12-02", status: "Being Processed" });
    await admin("update public.fuel_invoice_records set status = 'Added' where id = $1", [id]);
    await rejects(db.exec(ROLLBACK), "STOP: the PetroApp wallet or the invoice status history has data");
    await db.exec("rollback");
    await db.exec(`begin; select set_config('petroapp_wallet.drop_data', 'yes', true); ${ROLLBACK.replace(/^begin;/m, "")}`);
    expect((await db.query("select status from public.fuel_invoice_records")).rows).toEqual([{ status: "Added" }]);
    // the invoice table works without the trigger
    await db.query("update public.fuel_invoice_records set status = 'Not Required'");
  });
});

describe("066_verify.sql (cost split part)", () => {
  const VERIFY = readFileSync(here("../migrations/066_verify.sql"), "utf8");
  // the queries under "-- N)" up to the next "-- M)"
  const section = (n) => {
    const body = VERIFY.split(/^(?=-- \d+\) )/m).find((p) => p.startsWith(`-- ${n}) `));
    return body.split(";").map((q) => q.replace(/^--.*$/gm, "").trim()).filter(Boolean);
  };
  const run = async (q) => (await db.query(q)).rows;

  it("installed, right after the migration, and access give the values the runbook says", async () => {
    const [installed] = section(7);
    expect(Object.values((await run(installed))[0])).toEqual(Array(9).fill(true));

    const [mapping, history] = section(8);
    expect(await run(mapping)).toEqual([
      { branch: "ADM", project: "ADM" }, { branch: "FDP", project: "FDP" },
      { branch: "JDL Van", project: "JDL" }, { branch: "LMS", project: "LMS" }]);
    expect(Number((await run(history))[0].history_rows)).toBe(0);

    const [access] = section(10);
    expect(Object.values((await run(access))[0])).toEqual([false, false, false, false, false, true, true, true]);
  });
});
