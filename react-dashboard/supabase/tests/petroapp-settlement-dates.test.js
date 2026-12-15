// PetroApp Wallet: the real settlement date per deduction code (migration 070) against a real
// Postgres (PGlite): admins only, one code or a range, never in the future or before the
// code's latest invoice, all-or-nothing, a reason to replace a date, a log nobody can change,
// read access, and the rollback.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const STUB = readFileSync(here("./supabase-stub.sql"), "utf8");
const M066 = readFileSync(here("../migrations/066_petroapp_wallet.sql"), "utf8");
const MIGRATION = readFileSync(here("../migrations/070_petroapp_settlement_dates.sql"), "utf8");
const ROLLBACK = readFileSync(here("../migrations/070_rollback.sql"), "utf8");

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
const setDate = (from, to, date, note = null, user = "admin") =>
  as(user, "select public.petroapp_wallet_set_settlement_date($1, $2, $3, $4) as r", [from, to, date, note]).then(r => r[0].r);
const log = () => sqlEditor("select id, deduction_code, code_key, settled_on::text as settled_on, note, replaces, set_by, set_by_email from public.petroapp_settlement_dates order by id");
const inv = (code, date, status = "Added", source = "PetroApp", cost = 10) => sqlEditor(
  "insert into public.fuel_invoice_records (data_source, entry_date, cost, status, use_type, deduction_code) values ($1, $2, $3, $4, 'DA Use', $5)",
  [source, date, cost, status, code]);

// Like live: round 1 (6783-6817, invoices 1-15 Nov) and round 2 (7359-7403, to 30 Nov), with
// 6790 missing; a code only on a "Being Processed" invoice; a code of another provider.
async function install() {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(M066);
  await db.exec("select set_config('petroapp_wallet.today', '2026-12-14', false)");
  for (let n = 6783; n <= 6817; n++) if (n !== 6790) await inv(`GBE-FD-LON-${n}`, n === 6800 ? "2026-11-15" : "2026-11-03");
  await inv("GBE-FD-LON-6783", "2026-11-10");
  for (let n = 7359; n <= 7363; n++) await inv(`GBE-FD-LON-${n}`, "2026-11-30");
  await inv("GBE-FD-LON-7364", "2026-11-20", "Being Processed");
  await inv("OTHER-1", "2026-11-01", "Added", "Aldrees");
  await inv(" gbe-fd-lon-9000 ", "2026-11-05");
  await db.exec(MIGRATION);
}
beforeEach(() => install());

describe("setting a date", () => {
  it("one code: saved with who set it, and the code as on the invoices", async () => {
    const r = await setDate("GBE-FD-LON-6783", null, "2026-11-20");
    expect(r).toMatchObject({ set: ["GBE-FD-LON-6783"], unchanged: [], missing: [] });
    expect(await log()).toMatchObject([{ deduction_code: "GBE-FD-LON-6783", settled_on: "2026-11-20", replaces: null,
      set_by: USERS.admin.sub, set_by_email: "admin@gbe.sa" }]);
  });

  it("matches codes whatever the case and spaces", async () => {
    const r = await setDate("GBE-FD-LON-9000", "", "2026-11-20");
    expect(r.set).toEqual(["gbe-fd-lon-9000"]);
    expect((await log())[0].code_key).toBe("GBE-FD-LON-9000");
  });

  it("a range: every existing code between the two, the missing numbers listed", async () => {
    const r = await setDate("GBE-FD-LON-6783", "GBE-FD-LON-6817", "2026-11-20");
    expect(r.set).toHaveLength(34);
    expect(r.set[0]).toBe("GBE-FD-LON-6783");
    expect(r.set.at(-1)).toBe("GBE-FD-LON-6817");
    expect(r.missing).toEqual(["GBE-FD-LON-6790"]);
    const rows = await log();
    expect(rows).toHaveLength(34);
    expect(new Set((await sqlEditor("select batch_id from public.petroapp_settlement_dates")).map(x => x.batch_id)).size).toBe(1);
  });

  it("a range written as \"to 6817\"", async () => {
    expect((await setDate("GBE-FD-LON-6783", "6817", "2026-11-20")).set).toHaveLength(34);
  });

  it("skips codes that are not settled yet and other providers", async () => {
    const r = await setDate("GBE-FD-LON-7359", "GBE-FD-LON-7364", "2026-12-05");
    expect(r.set).toEqual(["GBE-FD-LON-7359", "GBE-FD-LON-7360", "GBE-FD-LON-7361", "GBE-FD-LON-7362", "GBE-FD-LON-7363"]);
    expect(r.missing).toEqual(["GBE-FD-LON-7364"]);
    await rejects(setDate("GBE-FD-LON-7364", null, "2026-12-05"), "PETRO_WALLET_SETTLEMENT_NO_CODES");
    await rejects(setDate("OTHER-1", null, "2026-12-05"), "PETRO_WALLET_SETTLEMENT_NO_CODES");
  });

  it("never before the code's latest invoice, and then nothing of the range is saved", async () => {
    await rejects(setDate("GBE-FD-LON-6783", null, "2026-11-09"), "PETRO_WALLET_SETTLEMENT_BEFORE_INVOICE");
    const e = await rejects(setDate("GBE-FD-LON-6783", "GBE-FD-LON-6817", "2026-11-14"), "PETRO_WALLET_SETTLEMENT_BEFORE_INVOICE");
    expect(e.hint).toBe("GBE-FD-LON-6800 (2026-11-15)");
    expect(await log()).toEqual([]);
    expect((await setDate("GBE-FD-LON-6800", null, "2026-11-15")).set).toEqual(["GBE-FD-LON-6800"]);  // the same day is fine
  });

  it("refuses: no code, no date, a future date, a bad range", async () => {
    await rejects(setDate("  ", null, "2026-11-20"), "PETRO_WALLET_CODE_REQUIRED");
    await rejects(setDate("GBE-FD-LON-6783", null, null), "PETRO_WALLET_DATE_REQUIRED");
    await rejects(setDate("GBE-FD-LON-6783", null, "2026-12-15"), "PETRO_WALLET_FUTURE_DATE");
    await rejects(setDate("GBE-FD-LON-6783", "GBE-XX-6817", "2026-11-20"), "PETRO_WALLET_CODE_RANGE_PREFIX");
    await rejects(setDate("GBE-FD-LON-6783", "ABC", "2026-11-20"), "PETRO_WALLET_CODE_RANGE_PREFIX");
    await rejects(setDate("GBE-FD-LON-6817", "GBE-FD-LON-6783", "2026-11-20"), "PETRO_WALLET_CODE_RANGE_ORDER");
    await rejects(setDate("GBE-FD-LON-1", "GBE-FD-LON-5000", "2026-11-20"), "PETRO_WALLET_CODE_RANGE_TOO_BIG");
  });
});

describe("changing a date", () => {
  it("the same date again changes nothing", async () => {
    await setDate("GBE-FD-LON-6783", "6785", "2026-11-20");
    const r = await setDate("GBE-FD-LON-6783", "6785", "2026-11-20");
    expect(r).toMatchObject({ set: [], unchanged: ["GBE-FD-LON-6783", "GBE-FD-LON-6784", "GBE-FD-LON-6785"] });
    expect(await log()).toHaveLength(3);
  });

  it("a different date needs a reason, and adds a row that points to the one it replaces", async () => {
    await setDate("GBE-FD-LON-6783", null, "2026-11-20");
    const e = await rejects(setDate("GBE-FD-LON-6783", "6784", "2026-11-25"), "PETRO_WALLET_REASON_REQUIRED");
    expect(e.hint).toBe("GBE-FD-LON-6783");
    const r = await setDate("GBE-FD-LON-6783", "6784", "2026-11-25", "the bank transfer was on the 25th");
    expect(r.set).toEqual(["GBE-FD-LON-6783", "GBE-FD-LON-6784"]);
    const rows = await log();
    expect(rows.map(x => [x.deduction_code, x.settled_on, x.replaces])).toEqual([
      ["GBE-FD-LON-6783", "2026-11-20", null], ["GBE-FD-LON-6783", "2026-11-25", rows[0].id], ["GBE-FD-LON-6784", "2026-11-25", null]]);
    expect(rows[1].note).toBe("the bank transfer was on the 25th");
  });
});

describe("who can do what", () => {
  it("only admins set dates; anon cannot call", async () => {
    await rejects(setDate("GBE-FD-LON-6783", null, "2026-11-20", null, "fleet"), "PETRO_WALLET_ADMIN_ONLY");
    await rejects(setDate("GBE-FD-LON-6783", null, "2026-11-20", null, "viewer"), "PETRO_WALLET_ADMIN_ONLY");
    const [p] = await sqlEditor("select has_function_privilege('anon', 'public.petroapp_wallet_set_settlement_date(text,text,date,text,text)', 'execute') as anon");
    expect(p.anon).toBe(false);
    expect(await log()).toEqual([]);
  });

  it("fleet manager reads the log; viewer sees nothing; nobody inserts directly", async () => {
    await setDate("GBE-FD-LON-6783", null, "2026-11-20");
    expect(await as("fleet", "select deduction_code from public.petroapp_settlement_dates")).toHaveLength(1);
    expect(await as("viewer", "select deduction_code from public.petroapp_settlement_dates")).toEqual([]);
    await rejects(as("admin", "insert into public.petroapp_settlement_dates (deduction_code, settled_on, batch_id) values ('X', '2026-11-20', gen_random_uuid())"), "permission denied");
  });

  it("the log cannot be changed or deleted, not even in the SQL editor", async () => {
    await setDate("GBE-FD-LON-6783", null, "2026-11-20");
    await rejects(sqlEditor("update public.petroapp_settlement_dates set settled_on = '2026-11-21' where id > 0"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(sqlEditor("delete from public.petroapp_settlement_dates where id > 0"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(sqlEditor("truncate public.petroapp_settlement_dates"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(as("admin", "update public.petroapp_settlement_dates set note = 'x' where id > 0"), "permission denied");
    expect(await log()).toHaveLength(1);
  });
});

describe("install and rollback", () => {
  it("refuses to install twice", async () => {
    await rejects(db.exec(MIGRATION), "070 is already installed");
  });

  it("rollback: removes everything when no date was set", async () => {
    await db.exec(ROLLBACK);
    const [r] = await sqlEditor("select to_regclass('public.petroapp_settlement_dates') is null as gone, to_regprocedure('public.petroapp_wallet_set_settlement_date(text,text,date,text,text)') is null as fn_gone");
    expect(r).toEqual({ gone: true, fn_gone: true });
  });

  it("rollback stops once dates were set, unless told to drop them", async () => {
    await setDate("GBE-FD-LON-6783", null, "2026-11-20");
    await rejects(db.exec(ROLLBACK), "settlement dates were already set");
    await db.exec("rollback");   // the failed script left its transaction open
    expect(await log()).toHaveLength(1);
    await db.exec(ROLLBACK.replace("-- select set_config('petroapp_wallet.drop_settlement_dates'", "select set_config('petroapp_wallet.drop_settlement_dates'"));
    expect((await sqlEditor("select to_regclass('public.petroapp_settlement_dates') as t"))[0].t).toBeNull();
  });
});
