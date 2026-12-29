// 080 on the real 077-079: approved invoices whose use type, NID or cost was changed afterwards.
// Every person and NID is made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIVER, NAMELESS, supervisorDb } from "./supervisor-db.js";

const read = (f) => readFileSync(fileURLToPath(new URL(`../migrations/${f}.sql`, import.meta.url)), "utf8");
const [MIGRATION, ROLLBACK] = ["080_supervisor_changed_after_approval", "080_rollback"].map(read);
const VERIFY = read("080_verify").split(/^-- (?=\d\) )/m).slice(1).map(p => "-- " + p);
const person = (n) => ({ nid: `200000000${n}`, user: `00000000-0000-0000-0000-0000000000a${n}`, session: `00000000-0000-0000-0000-0000000000b${n}` });
const A = person(1), B = person(2);

let db, bare, ready, n;
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
async function as(role, claims, sql, p) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
  try { return await q(sql, p); } finally { await db.exec("reset role"); await db.query("select set_config('request.jwt.claims', '', false)"); }
}
const portal = (p) => ({ sub: p.user, session_id: p.session, app_metadata: { role: "portal_supervisor" } });
const dash = (role) => ({ sub: "00000000-0000-0000-0000-0000000000ad", email: `${role}@test`, app_metadata: { role } });
const admin = (sql, p) => as("authenticated", dash("admin"), sql, p);
const refused = async (promise, text) => { let e; try { await promise; } catch (x) { e = x; } expect(`${e?.message} ${e?.code}`).toContain(text); };
const all = async () => (await admin("select public.supervisor_admin_changed() as r"))[0].r;
const mine = async (who) => (await as("authenticated", portal(who), "select public.supervisor_portal_changed() as r"))[0].r;
const last = async (i) => (await db.exec(VERIFY[i])).filter(r => r.fields.length).at(-1).rows;
// as the Invoices page does it: an admin's own update of the row
const change = (id, set) => admin(`update public.fuel_invoice_records set ${set} where id = $1`, [id]);

async function sent(who = A, use = "DA Use", nid = DRIVER, cost = 100) {
  const id = (await q(`insert into public.fuel_invoice_records (data_source, invoice_number, internal_number, branch, cost, entry_date, card_type)
    values ('PetroApp', $1, $2, 'FDP', $3, '2026-12-28', 'Supervisor') returning id`, [`INV-${++n}`, who === A ? "GBE-CRD-9" : "GBE-CRD-22", cost]))[0].id;
  await as("authenticated", portal(who), "select public.supervisor_portal_submit($1, $2, $3)", [id, use, nid]);
  return id;
}
const decide = async (id, fn = "approve") => {
  const s = (await q("select id, version from public.supervisor_settlements where invoice_id = $1", [id]))[0];
  await admin(`select public.supervisor_admin_${fn}($1, $2${fn === "approve" ? "" : ", 'why'"})`, [s.id, s.version]);
};
const approved = async (...a) => { const id = await sent(...a); await decide(id); return id; };

beforeAll(async () => {
  db = await supervisorDb();
  for (const f of ["077_supervisor_portal", "078_supervisor_names_and_list", "079_supervisor_month_total"]) await db.exec(read(f));
  await q("update public.supervisor_portal_settings set start_date = '2026-12-27'");      // as on live
  bare = db;
  db = await bare.clone();
  await db.exec(MIGRATION);
  for (const [p, name, card] of [[A, "Test A", 9], [B, "Test B", 22]]) {
    p.id = (await admin("select public.supervisor_admin_save(null, $1, $2) as id", [name, p.nid]))[0].id;
    await admin("select public.supervisor_admin_set_card(null, $1, $2, '2026-12-01')", [p.id, card]);
    await q("insert into auth.sessions values ($1, $2)", [p.session, p.user]);
    await admin("select public.supervisor_admin_link_account($1, $2)", [p.id, p.user]);
    await q("select public.supervisor_password_changed($1)", [p.user]);
  }
  ready = db;
}, 60000);
beforeEach(async () => { n = 0; db = await ready.clone(); });
afterEach(async () => { await db.close(); });
afterAll(async () => { await bare.close(); await ready.close(); });

describe("what counts as changed", () => {
  it("nothing right after approval, for both uses", async () => {
    await approved(); await approved(A, "SUP Use", null, 61.7); await approved(B, "DA Use", DRIVER, null);
    expect(await all()).toEqual([]);
  });
  it("use type, NID or cost, alone and together: sent next to now", async () => {
    const id = await approved();
    const is = async (set, fields, now) => {
      await change(id, set);
      expect(await all()).toEqual(fields.length ? [{ invoice_id: id, fields, sent: { use_type: "DA Use", nid: DRIVER, cost: 100 }, now: { use_type: "DA Use", nid: DRIVER, cost: 100, ...now } }] : []);
    };
    await is("cost = 100.01", ["cost"], { cost: 100.01 });
    await is("cost = 100", [], {});                                               // put back: no flag
    await is(`nid = '${NAMELESS}'`, ["nid"], { nid: NAMELESS });
    await is(`nid = '${DRIVER}', use_type = 'GBE Vehicle'`, ["use_type"], { use_type: "GBE Vehicle" });
    await is("use_type = '', nid = null, cost = null", ["use_type", "nid", "cost"], { use_type: null, nid: null, cost: null });
  });
  it("not for spaces or Arabic digits, nor for any other field, the settlement's included", async () => {
    const id = await approved();
    await change(id, "nid = ' ١٠٠٠٠٠٠٠٠١ ', use_type = ' DA Use '");
    await change(id, "status = 'Added', deduction_code = 'X-1', remarks = 'r', card_type = 'Other', user_name = 'z', amount = 1, vat = 2");
    expect(await all()).toEqual([]);
  });
  it("only approved ones: not waiting, returned or closed; not a deleted invoice", async () => {
    const waiting = await sent(), back = await sent(), closed = await sent(), gone = await approved(), kept = await approved();
    await decide(back, "return"); await decide(closed, "close");
    for (const id of [waiting, back, closed, gone, kept]) await change(id, "cost = 5");
    await q("delete from public.fuel_invoice_records where id = $1", [gone]);
    expect((await all()).map(r => r.invoice_id)).toEqual([kept]);
  });
  it("compares with the last version he sent", async () => {
    const id = await sent();
    await decide(id, "return");
    await change(id, "cost = 90");
    await as("authenticated", portal(A), "select public.supervisor_portal_submit($1, 'SUP Use', null, null, 2)", [id]);
    await decide(id);
    expect(await all()).toEqual([]);
    await change(id, "cost = 100");
    expect((await all())[0]).toMatchObject({ fields: ["cost"], sent: { use_type: "SUP Use", nid: A.nid, cost: 90 }, now: { cost: 100 } });
  });
  it("the status stays approved, nothing is written", async () => {
    const id = await approved();
    const state = async () => JSON.stringify([await q("select * from public.supervisor_settlements"), await q("select * from public.supervisor_settlement_history order by id")]);
    const before = await state();
    await change(id, "cost = 5");
    await all(); await mine(A);
    expect(await state()).toBe(before);
    expect((await as("authenticated", portal(A), "select state, cost::float8 as cost from public.supervisor_portal_invoices()"))[0]).toEqual({ state: "approved", cost: 5 });
  });
});

describe("who sees it", () => {
  it("each supervisor his own, the admin all", async () => {
    const a = await approved(), b = await approved(B);
    await change(a, "cost = 1"); await change(b, "cost = 2");
    expect([await mine(A), await mine(B)].map(l => l.map(r => r.invoice_id))).toEqual([[a], [b]]);
    expect((await all()).map(r => r.invoice_id).sort()).toEqual([a, b].sort());
  });
  it("nobody else", async () => {
    for (const role of ["admin", "fleet_manager", "viewer"]) await refused(as("authenticated", dash(role), "select public.supervisor_portal_changed()"), "SUP_PORTAL_NO_ACCESS");
    for (const c of [dash("fleet_manager"), dash("viewer"), portal(A)]) await refused(as("authenticated", c, "select public.supervisor_admin_changed()"), "SUP_PORTAL_ADMIN_ONLY");
    for (const f of ["supervisor_portal_changed()", "supervisor_admin_changed()"]) await refused(as("anon", {}, `select public.${f}`), "permission denied");
    await refused(as("authenticated", portal(A), "select private.portal_changed_after_approval()"), "permission denied");
    await admin("select public.supervisor_admin_mark_reset($1)", [A.id]);
    await refused(mine(A), "SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
    await admin("select public.supervisor_admin_set_active($1, false)", [B.id]);
    await refused(mine(B), "SUP_PORTAL_NO_ACCESS");
  });
});

describe("the migration", () => {
  it("080_verify.sql: installed, proved by the history, and it sees a wrong rule", async () => {
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await approved(i % 2 ? A : B, "DA Use", DRIVER, 10 + i));
    await change(ids[0], "cost = 99"); await change(ids[1], "use_type = 'LH use'"); await change(ids[2], `nid = '${NAMELESS}'`); await change(ids[3], "nid = null"); await change(ids[4], "remarks = 'x'");
    expect(Object.values((await last(1))[0])).toEqual([true, true, true]);
    expect(await last(2)).toEqual([{ changed: 4, differences: 0 }]);
    expect((await last(3)).length).toBe(4);
    // broken on purpose: forgets the cost
    await db.exec(MIGRATION.match(/create function private\.portal_changed_after_approval[\s\S]*?\$\$;/)[0].replace("create function", "create or replace function").replace("i.cost is distinct from (st.original ->> 'cost')::numeric", "false"));
    expect(await last(2)).toEqual([{ changed: 3, differences: 1 }]);
  });
  it("rollback puts back exactly what was there; runs again, not twice, not without 077", async () => {
    await db.close(); db = await bare.clone();
    const snapshot = async () => JSON.stringify([
      await q("select p.oid::regprocedure::text as f, p.proacl::text as acl, md5(p.prosrc) as body from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) order by 1"),
      await q("select c.relname, c.relacl::text as acl from pg_class c where c.relnamespace = 'public'::regnamespace order by 1")]);
    const before = await snapshot();
    expect(await last(0)).toEqual([{ has_077: true, not_installed_yet: true }]);
    await refused(db.exec(ROLLBACK), "STOP: 080 is not installed");
    await db.exec("rollback");
    await db.exec(MIGRATION);
    await db.exec(ROLLBACK);
    expect(await snapshot()).toBe(before);
    await db.exec(MIGRATION);
    await refused(db.exec(MIGRATION), "already installed");
    await db.exec("rollback");
    for (const f of ["080_rollback", "079_rollback", "078_rollback", "077_rollback"]) await db.exec(read(f));
    await refused(db.exec(MIGRATION), "STOP: 077 is not installed");
    await db.exec("rollback");
  });
});
