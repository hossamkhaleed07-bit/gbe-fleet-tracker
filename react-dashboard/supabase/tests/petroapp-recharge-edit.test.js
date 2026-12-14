// PetroApp Wallet: editing a recharge (migration 069) against a real Postgres (PGlite):
// only admins, only recharges, a reason every time, one history row per changed field, a
// history nobody can change, request numbers still unique, the balance follows the edit,
// the opening correction flag, the one-time fixes, and the rollback.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const STUB = readFileSync(here("./supabase-stub.sql"), "utf8");
const M066 = readFileSync(here("../migrations/066_petroapp_wallet.sql"), "utf8");
const M068 = readFileSync(here("../migrations/068_petroapp_service_invoices.sql"), "utf8");
const MIGRATION = readFileSync(here("../migrations/069_petroapp_wallet_recharge_edit.sql"), "utf8");
const ROLLBACK = readFileSync(here("../migrations/069_rollback.sql"), "utf8");

// What 068 needs from 058.
const OIL_058 = `
create table public.vehicles (vehicle_plate text primary key, model text, project text, oil_interval_km integer);
create table public.oil_changes (
  id uuid primary key default gen_random_uuid(),
  vehicle_plate text not null references public.vehicles (vehicle_plate),
  change_date date, change_odo numeric not null, change_interval_km integer not null,
  next_odo numeric generated always as (change_odo + change_interval_km) stored,
  notes text, invoice_photo_path text, recorded_by uuid, recorded_by_email text,
  created_at timestamptz not null default now());
`;
const HOSSAM = "6cbfd3a2-788d-45d4-a829-b8286e784586";
const AUTH_USERS = `create table auth.users (id uuid primary key, email text);
  insert into auth.users values ('${HOSSAM}', 'hossam@gbe.sa.com');`;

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
const admin = (sql, params) => as("admin", sql, params);
// the SQL editor: the database owner, no app user
const sqlEditor = async (sql, params = []) => (await db.query(sql, params)).rows;
// the SQL editor, after: select set_config('petroapp_wallet.edit_reason', 'x', ...)
async function withReason(sql) {
  await db.query("select set_config('petroapp_wallet.edit_reason', 'x', false)");
  try { return (await db.query(sql)).rows; } finally { await db.query("select set_config('petroapp_wallet.edit_reason', '', false)"); }
}
async function rejects(promise, code) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected ${code}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(code);
  return err;
}
const num = (v) => (v == null ? v : Number(v));
const entry = (type, amount, date, req = null, note = null) =>
  admin("select public.petroapp_wallet_add_entry($1, $2, $3, $4, null, null, $5) as id", [type, amount, date, req, note]).then(r => r[0].id);
const summary = async () => (await admin("select public.petroapp_wallet_summary() as s"))[0].s;
const edit = (id, changes, reason = "typo in the PetroApp request", user = "admin") =>
  as(user, "select public.petroapp_wallet_edit_recharge($1, $2, $3) as r", [id, JSON.stringify(changes), reason]).then(r => r[0].r);
const history = (id) => sqlEditor("select field, old_value, new_value, reason, changed_by, changed_by_email from public.petroapp_wallet_entry_history where entry_id = $1 order by id", [id]);
const row = async (id) => (await sqlEditor("select * from public.petroapp_wallet_entries where id = $1", [id]))[0];

let ids;
let balanceBefore;
// The live wallet as it was on 14 Dec: opening + correction + a fee on 1 Nov, 4 recharges added
// by SQL with "hossam@gbe.sa" and no user, one added in the app.
async function install({ withAccount = true } = {}) {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(OIL_058);
  await db.exec(M066);
  await db.exec(M068);
  await db.exec("select set_config('petroapp_wallet.today', '2026-12-14', false)");
  ids = {};
  ids.opening = await entry("opening_balance", 18245.95, "2026-11-01");
  for (const [req, amount, date] of [["1195493", 32318, "2026-11-08"], ["1239451", 8722.91, "2026-11-25"], ["1254304", 2500, "2026-12-01"], ["1257450", 3000, "2026-12-02"]]) {
    const [r] = await sqlEditor(`insert into public.petroapp_wallet_entries (entry_type, amount, entry_date, request_number, payment_reference, method, created_by_email)
      values ('recharge', $1, $2, $3, 'PI-' || $3, 'Al Rajhi bank', 'hossam@gbe.sa') returning id`, [amount, date, req]);
    ids[req] = r.id;
  }
  ids.correction = await entry("adjustment", 399.26, "2026-11-01", null, "تصحيح الرصيد الافتتاحي");
  ids.fee = await entry("adjustment", -34.5, "2026-11-01", null, "رسوم خدمات PetroApp");
  ids.app = await entry("recharge", 13537, "2026-12-14", "1299878");
  if (withAccount) await db.exec(AUTH_USERS);
  balanceBefore = num((await summary()).balance);
  await db.exec(MIGRATION);
}

beforeEach(() => install());

it("every UPDATE and DELETE in 069 has a WHERE (Supabase rejects them otherwise)", () => {
  const statements = [...MIGRATION.matchAll(/\b(?:update|delete\s+from)\s+public\.[^;]*;/gi)].map(m => m[0]);
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter(s => !/\bwhere\b/i.test(s))).toEqual([]);
});

describe("069 installs", () => {
  it("changes no amount: the balance is the same", async () => {
    expect(num((await summary()).balance)).toBe(balanceBefore);
  });

  it("marks only the +399.26 adjustment as the opening correction, and logs it", async () => {
    expect((await row(ids.correction)).opening_correction).toBe(true);
    expect((await row(ids.fee)).opening_correction).toBe(false);
    const [h] = await history(ids.correction);
    expect(h).toMatchObject({ field: "opening_correction", old_value: "false", new_value: "true", changed_by: null, changed_by_email: "SQL: postgres" });
    expect(h.reason).toMatch(/^069: marked as the opening balance correction/);
  });

  it("fixes \"Added by\" on the 4 SQL recharges (email and user id), logged per field", async () => {
    for (const req of ["1195493", "1239451", "1254304", "1257450"]) {
      const r = await row(ids[req]);
      expect([r.created_by, r.created_by_email]).toEqual([HOSSAM, "hossam@gbe.sa.com"]);
      expect((await history(ids[req])).map(h => [h.field, h.old_value, h.new_value]))
        .toEqual([["created_by", null, HOSSAM], ["created_by_email", "hossam@gbe.sa", "hossam@gbe.sa.com"]]);
    }
    expect(await history(ids.app)).toEqual([]);   // added in the app: untouched
  });

  it("without the account it fixes nothing; with two 399.26 adjustments it marks none", async () => {
    await install({ withAccount: false });
    expect((await row(ids["1195493"])).created_by_email).toBe("hossam@gbe.sa");
    db = new PGlite();
    await db.exec(STUB); await db.exec(OIL_058); await db.exec(M066); await db.exec(M068);
    await db.exec("select set_config('petroapp_wallet.today', '2026-12-14', false)");
    await entry("opening_balance", 100, "2026-11-01");
    const a = await entry("adjustment", 399.26, "2026-11-01", null, "x");
    await entry("adjustment", 399.26, "2026-11-01", null, "y");
    await db.exec(MIGRATION);
    expect((await row(a)).opening_correction).toBe(false);
  }, 60000);   // builds two databases

  it("access: anon cannot call; fleet manager reads the history; viewer sees nothing", async () => {
    const [p] = await sqlEditor(`select has_function_privilege('anon', 'public.petroapp_wallet_edit_recharge(uuid,jsonb,text)', 'execute') as anon_edit,
      has_function_privilege('authenticated', 'public.petroapp_wallet_edit_recharge(uuid,jsonb,text)', 'execute') as auth_edit`);
    expect(p).toEqual({ anon_edit: false, auth_edit: true });
    expect((await as("fleet", "select count(*)::int as n from public.petroapp_wallet_entry_history"))[0].n).toBe(9);
    expect((await as("viewer", "select count(*)::int as n from public.petroapp_wallet_entry_history"))[0].n).toBe(0);
  });
});

describe("editing a recharge", () => {
  it("only admins", async () => {
    await rejects(edit(ids["1254304"], { amount: 2600 }, "x", "fleet"), "PETRO_WALLET_ADMIN_ONLY");
    await rejects(edit(ids["1254304"], { amount: 2600 }, "x", "viewer"), "PETRO_WALLET_ADMIN_ONLY");
    // no direct UPDATE for anyone in the app, admins included
    await rejects(admin("update public.petroapp_wallet_entries set amount = 2600 where id = $1", [ids["1254304"]]), "permission denied");
    expect(num((await row(ids["1254304"])).amount)).toBe(2500);
  });

  it("only recharge rows: never the opening balance or an adjustment", async () => {
    await rejects(edit(ids.opening, { amount: 1 }), "PETRO_WALLET_ONLY_RECHARGE_EDITABLE");
    await rejects(edit(ids.fee, { amount: -30 }), "PETRO_WALLET_ONLY_RECHARGE_EDITABLE");
    // not from the SQL editor either, even with a reason
    await rejects(withReason(`update public.petroapp_wallet_entries set amount = 1 where id = '${ids.opening}'`), "PETRO_WALLET_ONLY_RECHARGE_EDITABLE");
    // the note, the type and the source are never editable
    await rejects(withReason(`update public.petroapp_wallet_entries set note = 'changed' where id = '${ids["1254304"]}'`), "PETRO_WALLET_APPEND_ONLY");
    await rejects(edit(ids["1254304"], { note: "x" }), "PETRO_WALLET_EDIT_BAD_FIELD");
  });

  it("delete stays blocked", async () => {
    await rejects(sqlEditor(`delete from public.petroapp_wallet_entries where id = '${ids["1254304"]}'`), "PETRO_WALLET_APPEND_ONLY");
    await rejects(sqlEditor("truncate public.petroapp_wallet_entries cascade"), "PETRO_WALLET_APPEND_ONLY");
  });

  it("a reason is required (the function and the SQL editor)", async () => {
    await rejects(edit(ids["1254304"], { amount: 2600 }, "  "), "PETRO_WALLET_REASON_REQUIRED");
    await rejects(edit(ids["1254304"], { amount: 2600 }, null), "PETRO_WALLET_REASON_REQUIRED");
    await rejects(sqlEditor(`update public.petroapp_wallet_entries set amount = 2600 where id = '${ids["1254304"]}'`), "PETRO_WALLET_REASON_REQUIRED");
  });

  it("writes one history row per changed field, with who and why", async () => {
    const r = await edit(ids["1254304"], { amount: "2600.50", method: "Al Rajhi bank", payment_reference: " PI-NEW ", entry_date: "2026-11-30" }, "PetroApp shows 2,600.50 on 30 Nov");
    expect(r).toEqual({ changed: 3, checks_after: 0, recheck_from: null });
    const h = (await history(ids["1254304"])).slice(2);   // after the two "Added by" fix rows
    expect(h.map(x => [x.field, x.old_value, x.new_value])).toEqual([
      ["amount", "2500.00", "2600.50"], ["entry_date", "2026-12-01", "2026-11-30"], ["payment_reference", "PI-1254304", "PI-NEW"],
    ]);
    expect(h.every(x => x.reason === "PetroApp shows 2,600.50 on 30 Nov" && x.changed_by === USERS.admin.sub && x.changed_by_email === "admin@gbe.sa")).toBe(true);
    // the same values again: nothing to change
    await rejects(edit(ids["1254304"], { amount: 2600.5, method: "Al Rajhi bank" }), "PETRO_WALLET_EDIT_NOTHING_CHANGED");
    await rejects(edit(ids["1254304"], {}), "PETRO_WALLET_EDIT_NOTHING_CHANGED");
    await rejects(edit("00000000-0000-0000-0000-000000000000", { amount: 1 }), "PETRO_WALLET_ENTRY_NOT_FOUND");
  });

  it("checks the values like a new recharge", async () => {
    const id = ids["1254304"];
    await rejects(edit(id, { amount: 0 }), "PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE");
    await rejects(edit(id, { amount: -5 }), "PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE");
    await rejects(edit(id, { amount: "abc" }), "PETRO_WALLET_AMOUNT_REQUIRED");
    await rejects(edit(id, { amount: 1.005 }), "PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS");
    await rejects(edit(id, { entry_date: "2026-10-31" }), "PETRO_WALLET_BEFORE_OPENING");
    await rejects(edit(id, { entry_date: "2026-12-15" }), "PETRO_WALLET_FUTURE_DATE");
    await rejects(edit(id, { entry_date: "soon" }), "PETRO_WALLET_DATE_REQUIRED");
    await rejects(edit(id, { request_number: "  " }), "PETRO_WALLET_REQUEST_NUMBER_REQUIRED");
    expect(num((await row(id)).amount)).toBe(2500);
  });

  it("the request number stays unique (spaces and case ignored)", async () => {
    await rejects(edit(ids["1254304"], { request_number: " 1257450 " }), "PETRO_WALLET_DUPLICATE_REQUEST_NUMBER");
    await edit(ids["1254304"], { request_number: "1254305" });
    expect((await row(ids["1254304"])).request_number).toBe("1254305");
    // the old number is free again
    await entry("recharge", 10, "2026-12-03", "1254304");
  });

  it("the balance and the statement follow the new values", async () => {
    await edit(ids["1254304"], { amount: 2600, entry_date: "2026-12-03" });
    const s = await summary();
    expect(num(s.balance)).toBeCloseTo(balanceBefore + 100, 6);
    expect(num(s.recharged)).toBeCloseTo(32318 + 8722.91 + 2600 + 3000 + 13537, 6);
    const st = await admin("select row_date::text as d, row_kind, money_in from public.petroapp_wallet_statement() where entry_id = $1", [ids["1254304"]]);
    expect(st.map(r => [r.d, r.row_kind, num(r.money_in)])).toEqual([["2026-12-03", "recharge", 2600]]);
  });

  it("says when a reconciliation check needs to be redone", async () => {
    await admin("select public.petroapp_wallet_save_check(1000, 'test')");   // checked on 14 Dec
    expect(await edit(ids["1254304"], { amount: 2400 })).toEqual({ changed: 1, checks_after: 1, recheck_from: "2026-12-14" });
  });
});

describe("the history cannot be changed", () => {
  it("not by the app, not from the SQL editor", async () => {
    await edit(ids["1254304"], { amount: 2600 });
    await rejects(admin("update public.petroapp_wallet_entry_history set reason = 'x'"), "permission denied");
    await rejects(admin("delete from public.petroapp_wallet_entry_history"), "permission denied");
    await rejects(admin("insert into public.petroapp_wallet_entry_history (entry_id, provider, field, reason) values ($1, 'PetroApp', 'amount', 'x')", [ids["1254304"]]), "permission denied");
    await rejects(sqlEditor("update public.petroapp_wallet_entry_history set reason = 'x' where id > 0"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(sqlEditor("delete from public.petroapp_wallet_entry_history where id > 0"), "PETRO_WALLET_APPEND_ONLY");
    await rejects(sqlEditor("truncate public.petroapp_wallet_entry_history"), "PETRO_WALLET_APPEND_ONLY");
  });
});

describe("opening correction and author", () => {
  it("an opening correction is an adjustment on the opening date, marked", async () => {
    const [{ id }] = await admin("select public.petroapp_wallet_add_opening_correction(-12.34, 'PetroApp official opening') as id");
    const r = await row(id);
    expect([r.entry_type, num(r.amount), r.entry_date.toISOString().slice(0, 10), r.opening_correction]).toEqual(["adjustment", -12.34, "2026-11-01", true]);
    await rejects(as("fleet", "select public.petroapp_wallet_add_opening_correction(1, 'x')"), "PETRO_WALLET_ADMIN_ONLY");
    await rejects(admin("select public.petroapp_wallet_add_opening_correction(1, ' ')"), "PETRO_WALLET_REASON_REQUIRED");
    await rejects(admin("select public.petroapp_wallet_add_opening_correction(0, 'x')"), "PETRO_WALLET_AMOUNT_MUST_NOT_BE_ZERO");
  });

  it("marking: only an adjustment on the opening date, only once; never a recharge", async () => {
    const later = await entry("adjustment", -5, "2026-11-08", null, "fee");
    const mark = (id, v = true) => withReason(`update public.petroapp_wallet_entries set opening_correction = ${v} where id = '${id}'`);
    await rejects(mark(later), "PETRO_WALLET_NOT_OPENING_CORRECTION");
    await rejects(mark(ids.correction, false), "PETRO_WALLET_NOT_OPENING_CORRECTION");
    await rejects(mark(ids["1254304"]), "PETRO_WALLET_NOT_OPENING_CORRECTION");
  });

  it("the author is filled in once, only when missing", async () => {
    await rejects(withReason(`update public.petroapp_wallet_entries set created_by_email = 'someone@gbe.sa' where id = '${ids["1254304"]}'`), "PETRO_WALLET_APPEND_ONLY");
  });
});

describe("rollback", () => {
  it("with no edits: back to 066 (nothing can change), the column and history are gone", async () => {
    await db.exec(ROLLBACK);
    const [t] = await sqlEditor("select to_regclass('public.petroapp_wallet_entry_history') as h");
    expect(t.h).toBeNull();
    await rejects(sqlEditor(`update public.petroapp_wallet_entries set amount = 1 where id = '${ids["1254304"]}'`), "PETRO_WALLET_APPEND_ONLY");
    expect(num((await summary()).balance)).toBe(balanceBefore);
    await db.exec(MIGRATION);   // and it installs again
  });

  it("after an edit it stops, unless told to drop the history", async () => {
    await edit(ids["1254304"], { amount: 2600 });
    await rejects(db.exec(ROLLBACK), "STOP: recharges were already edited");
    await db.exec("rollback");
    await db.exec(ROLLBACK.replace("-- select set_config('petroapp_wallet.drop_edit_history'", "select set_config('petroapp_wallet.drop_edit_history'"));
    expect(num((await row(ids["1254304"])).amount)).toBe(2600);
  });
});
