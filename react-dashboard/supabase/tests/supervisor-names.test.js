// 078 on the real 077: a driver's name for the supervisor, and the invoices nobody has sent.
// Every person and NID is made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIVER, NAMELESS, supervisorDb } from "./supervisor-db.js";

const read = (f) => readFileSync(fileURLToPath(new URL(`../migrations/${f}.sql`, import.meta.url)), "utf8");
const [M077, MIGRATION, ROLLBACK] = ["077_supervisor_portal", "078_supervisor_names_and_list", "078_rollback"].map(read);
const VERIFY = read("078_verify").split(/^-- (?=\d\) )/m).slice(1).map(p => "-- " + p);
const person = (n) => ({ nid: `200000000${n}`, user: `00000000-0000-0000-0000-0000000000a${n}`, session: `00000000-0000-0000-0000-0000000000b${n}` });
const A = person(1), B = person(2), UNKNOWN = "1999999999", ADMIN_ID = "00000000-0000-0000-0000-0000000000ad";

let db, bare, ready, n;
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
async function as(role, claims, sql, p) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
  try { return await q(sql, p); } finally { await db.exec("reset role"); await db.query("select set_config('request.jwt.claims', '', false)"); }
}
const portal = (p) => ({ sub: p.user, session_id: p.session, app_metadata: { role: "portal_supervisor" } });
const dash = (role) => ({ sub: ADMIN_ID, email: `${role}@test`, app_metadata: { role } });
const admin = (sql, p) => as("authenticated", dash("admin"), sql, p);
const look = async (who, id, nid = null) => (await as("authenticated", who.user ? portal(who) : who, "select public.supervisor_portal_driver_name($1, $2) as r", [id, nid]))[0].r;
const refused = async (promise, text = "SUP_PORTAL_INVOICE_NOT_FOUND") => { let e; try { await promise; } catch (x) { e = x; } expect(`${e?.message} ${e?.code}`).toContain(text); };
const submit = (who, id, use = "DA Use", nid = DRIVER, version = null, accept = false) =>
  as("authenticated", portal(who), "select public.supervisor_portal_submit($1, $2, $3, null, $4, $5) as r", [id, use, nid, version, accept]).then(r => r[0].r);
const st = async (id) => (await q("select id, version from public.supervisor_settlements where invoice_id = $1", [id]))[0];
const decide = async (fn, id) => { const s = await st(id); await admin(`select public.supervisor_admin_${fn}($1, $2${fn === "approve" ? "" : ", 'why'"})`, [s.id, s.version]); };
const counted = async () => (await q("select count(*)::int as n from public.supervisor_name_lookups"))[0].n;
const unsent = async () => (await admin("select public.supervisor_admin_unsent() as r"))[0].r;
async function addInvoice(over = {}) {
  const r = { data_source: "PetroApp", invoice_number: `INV-${++n}`, internal_number: "GBE-CRD-9", branch: "FDP", fuel_type: "91", cost: 100, amount: 86.96, vat: 13.04,
    entry_date: "2026-12-27", card_type: "Supervisor", user_name: `SUP - Test A - ${A.nid}`, ...over }, k = Object.keys(r);
  return (await q(`insert into public.fuel_invoice_records (${k}) values (${k.map((_, i) => `$${i + 1}`)}) returning id`, Object.values(r)))[0].id;
}
const ofB = { internal_number: "GBE-CRD-22", user_name: `SUP - Test B - ${B.nid}` };
// one invoice for every answer of the ownership rule
const EVERY_CASE = [{}, ofB, { internal_number: null, branch: "gbe-crd -9" }, { branch: "GBE-CRD-22" }, { branch: "GBE-CRD-9" }, { internal_number: "GBE-CRD-77" }, { internal_number: null },
  { user_name: "SUP - X - 2999999999" }, { user_name: "SUP - no number" }, { user_name: "SUP - short - 123456" }, { entry_date: "2026-12-26" }, { data_source: "Other" },
  { internal_number: "GBE-CRD-30", entry_date: "2026-12-28" }, { internal_number: "GBE-CRD-30", entry_date: "2026-12-29", user_name: "x" }, { internal_number: "GBE-CRD-30", entry_date: "2026-12-29", ...{ user_name: ofB.user_name } }];

beforeAll(async () => {
  db = await supervisorDb();
  await db.exec(M077);
  await q("update public.supervisor_portal_settings set start_date = '2026-12-27'");      // as on live
  bare = db;
  db = await bare.clone();
  await db.exec(MIGRATION);
  const card = (id, c, from = "2026-12-27", to = null) => admin("select public.supervisor_admin_set_card(null, $1, $2, $3, $4)", [id, c, from, to]);
  for (const [p, name, cards] of [[A, "Test A", [9, 23]], [B, "Test B", [22]]]) {
    p.id = (await admin("select public.supervisor_admin_save(null, $1, $2) as id", [name, p.nid]))[0].id;
    for (const c of cards) await card(p.id, c);
    await q("insert into auth.sessions values ($1, $2)", [p.session, p.user]);
    await admin("select public.supervisor_admin_link_account($1, $2)", [p.id, p.user]);
    await q("select public.supervisor_password_changed($1)", [p.user]);
  }
  await card(A.id, 30, "2026-12-27", "2026-12-28");      // card 30 moves from A to B on 29 December
  await card(B.id, 30, "2026-12-29");
  ready = db;
}, 60000);
beforeEach(async () => { n = 0; db = await ready.clone(); });
afterEach(async () => { await db.close(); });
afterAll(async () => { await bare.close(); await ready.close(); });

describe("a driver's name", () => {
  it("found, without a name, missing; Arabic digits; and nothing else in the answer", async () => {
    const id = await addInvoice();
    expect(await look(A, id, DRIVER)).toEqual({ state: "found", name: "KNOWN DRIVER" });
    expect(await look(A, id, " ١٠٠٠٠٠٠٠٠١ ")).toEqual({ state: "found", name: "KNOWN DRIVER" });
    expect(await look(A, id, NAMELESS)).toEqual({ state: "no_name" });
    expect(await look(A, id, UNKNOWN)).toEqual({ state: "missing" });
  });
  it("an exact 10-digit NID only", async () => {
    const id = await addInvoice();
    for (const bad of ["", "100000000", "10000000011", "1%", "KNOWN"]) await refused(look(A, id, bad), "SUP_PORTAL_NID_INVALID");
    expect(await counted()).toBe(0);
  });
  it("typed: only on his own invoice that he can still send; refusals look alike and are not counted", async () => {
    const no = [await addInvoice(ofB), await addInvoice({ entry_date: "2026-12-26" }), await addInvoice({ branch: "GBE-CRD-22" }), await addInvoice({ user_name: "SUP - X - 2999999999" }),
      await addInvoice({ use_type: "GBE Vehicle", status: "Being Processed" }), await addInvoice({ status: "Added" }), await addInvoice({ data_source: "Other" }), "00000000-0000-0000-0000-00000000dead", null];
    for (const id of no) await refused(look(A, id, DRIVER));
    expect(await counted()).toBe(0);
  });
  it("by state: typed while it is open, his own sent NID ever after", async () => {
    const id = await addInvoice(), typed = () => look(A, id, NAMELESS), sent = () => look(A, id);
    await refused(sent());                                       // nothing sent yet
    await submit(A, id);
    await refused(typed());
    expect(await sent()).toEqual({ state: "found", name: "KNOWN DRIVER" });
    await refused(look(B, id));
    await decide("return", id);
    expect(await typed()).toEqual({ state: "no_name" });
    await submit(A, id, "DA Use", UNKNOWN, 2, true);
    await refused(typed());
    expect(await sent()).toEqual({ state: "missing" });
    await decide("approve", id);
    await refused(typed());
    expect(await sent()).toEqual({ state: "missing" });
    const [own, closed] = [await addInvoice(), await addInvoice()];
    await submit(A, own, "SUP Use", null);
    await refused(look(A, own));                                 // his own NID: nothing to look up
    await submit(A, closed);
    await decide("close", closed);
    await refused(look(A, closed, DRIVER));
    expect(await look(A, closed)).toMatchObject({ state: "found" });
    expect(await counted()).toBe(1);                             // only the one he typed
  });
  it("returned, then completed by the office: closed to typing", async () => {
    const id = await addInvoice();
    await submit(A, id);
    await decide("return", id);
    await q("update public.fuel_invoice_records set status = 'Added' where id = $1", [id]);
    await refused(look(A, id, NAMELESS));
  });
  it("only a signed-in, active supervisor who chose his own password", async () => {
    const id = await addInvoice();
    for (const role of ["admin", "fleet_manager", "viewer"]) await refused(look(dash(role), id, DRIVER), "SUP_PORTAL_NO_ACCESS");
    await refused(as("anon", {}, "select public.supervisor_portal_driver_name($1, $2)", [id, DRIVER]), "permission denied");
    await refused(look({ ...A, session: B.session }, id, DRIVER), "SUP_PORTAL_NO_ACCESS");
    await admin("select public.supervisor_admin_mark_reset($1)", [A.id]);
    await refused(look(A, id, DRIVER), "SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
    await q("select public.supervisor_password_changed($1)", [A.user]);
    expect(await look(A, id, DRIVER)).toMatchObject({ state: "found" });
    await admin("select public.supervisor_admin_set_active($1, false)", [A.id]);
    await refused(look(A, id, DRIVER), "SUP_PORTAL_NO_ACCESS");
  });
  it("40 different NIDs in 24 hours: a repeat is free, each supervisor has his own, sending still works", async () => {
    const id = await addInvoice(), theirs = await addInvoice(ofB);
    for (let i = 0; i < 39; i++) expect(await look(A, id, String(1100000000 + i))).toEqual({ state: "missing" });
    expect(await look(A, id, DRIVER)).toMatchObject({ state: "found" });       // the 40th
    expect(await look(A, id, NAMELESS)).toEqual({ state: "limited" });
    expect(await look(A, id, DRIVER)).toMatchObject({ state: "found" });
    expect(await look(B, theirs, NAMELESS)).toEqual({ state: "no_name" });
    await q("update public.supervisor_name_lookups set at = now() - interval '25 hours' where nid like '11%'");
    expect(await look(A, id, NAMELESS)).toEqual({ state: "no_name" });
    expect(await counted()).toBe(3);                                             // the old ones are gone
    await q("update public.supervisor_portal_settings set name_lookups_per_day = 0");
    expect(await look(A, id, UNKNOWN)).toEqual({ state: "limited" });
    expect(await submit(A, id)).toMatchObject({ saved: true });
    expect(await look(A, id)).toMatchObject({ state: "found" });                 // what he sent is not a lookup
  });
  it("077's own functions still return no name, and the warning before sending stays", async () => {
    const id = await addInvoice();
    expect(await submit(A, id, "DA Use", UNKNOWN)).toEqual({ saved: false, warning: "NID_NOT_IN_DIRECTORY" });
    const out = [await submit(A, id)];
    for (const f of ["me()", "invoices()", `history('${id}')`]) out.push(await as("authenticated", portal(A), `select * from public.supervisor_portal_${f}`));
    expect(JSON.stringify(out)).not.toContain("KNOWN");
  });
  it("the one-invoice ownership rule is 077's rule, in every case", async () => {
    for (const c of EVERY_CASE) await addInvoice(c);
    const rows = await q(`select i.invoice_number, private.portal_invoice_holder(i.id) as one, case when o.problem is null then o.holder_id end as rule
      from public.fuel_invoice_records i left join private.portal_invoice_owners() o on o.invoice_id = i.id order by i.id`);
    expect(rows).toHaveLength(EVERY_CASE.length);
    expect(rows.filter(r => r.one !== r.rule)).toEqual([]);
    expect(new Set(rows.map(r => r.one))).toEqual(new Set([A.id, B.id, null]));
  });
});

describe("the invoices nobody has sent", () => {
  it("state, reason, supervisor and driver's name", async () => {
    await addInvoice();
    await addInvoice({ user_name: "SUP - X - 2999999999" });
    await addInvoice({ branch: "GBE-CRD-22" });
    await addInvoice({ internal_number: "GBE-CRD-77" });
    await addInvoice({ use_type: "DA Use", nid: DRIVER, status: "Being Processed" });
    await addInvoice({ internal_number: "GBE-CRD-77", status: "Added" });
    await addInvoice({ entry_date: "2026-12-26" });
    await addInvoice({ internal_number: "GBE-CRD-77", card_type: "Van", user_name: "VAN 5" });      // not a supervisor's
    const rows = (await unsent()).map(r => [r.invoice.invoice_number, r.state, r.problem, r.supervisor_name, r.card, r.driver_name]).sort();
    expect(rows).toEqual([
      ["INV-1", "not_sent", null, "Test A", "GBE-CRD-9", null],
      ["INV-2", "hidden", "other_nid", "Test A", "GBE-CRD-9", null],
      ["INV-3", "hidden", "two_cards", null, "GBE-CRD-9", null],
      ["INV-4", "hidden", "no_holder", null, "GBE-CRD-77", null],
      ["INV-5", "office", null, "Test A", "GBE-CRD-9", "KNOWN DRIVER"],
      ["INV-6", "office", null, null, "GBE-CRD-77", null]]);
  });
  it("not sent = what the supervisors see to complete; hidden = 077's exceptions; sent ones are not here", async () => {
    for (const c of EVERY_CASE) await addInvoice(c);
    const sent = await addInvoice();
    await submit(A, sent);
    const rows = await unsent(), ids = (s) => rows.filter(r => r.state === s).map(r => r.invoice_id).sort();
    const seen = [];
    for (const p of [A, B]) seen.push(...await as("authenticated", portal(p), "select invoice_id from public.supervisor_portal_invoices(null, null, 'to_complete')"));
    expect(seen.length).toBeGreaterThan(4);
    expect(ids("not_sent")).toEqual(seen.map(r => r.invoice_id).sort());
    expect(ids("hidden")).toEqual((await admin("select invoice_id from public.supervisor_admin_exceptions()")).map(r => r.invoice_id).sort());
    expect(rows.map(r => r.invoice_id)).not.toContain(sent);
  });
  it("says when the supervisor's account is stopped; an empty list is a list", async () => {
    expect(await unsent()).toEqual([]);
    await addInvoice();
    expect((await unsent())[0].supervisor_active).toBe(true);
    await admin("select public.supervisor_admin_set_active($1, false)", [A.id]);
    expect((await unsent())[0].supervisor_active).toBe(false);
  });
  it("admins only", async () => {
    for (const c of [dash("fleet_manager"), dash("viewer"), portal(A)]) await refused(as("authenticated", c, "select public.supervisor_admin_unsent()"), "SUP_PORTAL_ADMIN_ONLY");
    await refused(as("anon", {}, "select public.supervisor_admin_unsent()"), "permission denied");
  });
});

describe("the migration", () => {
  const snapshot = async () => JSON.stringify([
    await q("select p.oid::regprocedure::text as f, p.proacl::text as acl, md5(p.prosrc) as body from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) order by 1"),
    await q("select tablename, policyname, cmd, qual, roles::text from pg_policies order by 1, 2"),
    await q("select c.relname, c.relacl::text as acl from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'S') order by 1"),
    await q("select * from public.supervisor_portal_settings")]);
  const startBare = async () => { await db.close(); db = await bare.clone(); };

  it("the new table and the helper are closed to every account", async () => {
    for (const c of [dash("admin"), portal(A)]) {
      await refused(as("authenticated", c, "select * from public.supervisor_name_lookups"), "permission denied");
      await refused(as("authenticated", c, "select private.portal_invoice_holder(null)"), "permission denied");
    }
  });
  it("078_verify.sql gives what it says", async () => {
    const last = async (i) => (await db.exec(VERIFY[i])).filter(r => r.fields.length).at(-1).rows;
    const id = await addInvoice();
    await addInvoice({ internal_number: "GBE-CRD-77" });
    await look(A, id, DRIVER);
    const row = (await last(1))[0];
    expect(Object.entries(row).filter(([, v]) => v !== true)).toEqual([]);
    expect(Object.keys(row)).toHaveLength(7);
    expect((await last(2)).map(r => [r.state, Number(r.invoices)])).toEqual([["no supervisor: no_holder", 1], ["not_sent", 1]]);
    expect(await last(3)).toMatchObject([{ full_name: "Test A", daily_limit: 40 }]);
    await startBare();
    expect(await last(0)).toEqual([{ has_077: true, not_installed_yet: true }]);
  });
  it("rollback puts back exactly what was there; 078 runs again, not twice, and not without 077", async () => {
    await startBare();
    const before = await snapshot();
    await refused(db.exec(ROLLBACK), "STOP: 078 is not installed");
    await db.exec("rollback");
    await db.exec(MIGRATION);
    await db.exec(ROLLBACK);
    expect(await snapshot()).toBe(before);
    await db.exec(MIGRATION);
    await refused(db.exec(MIGRATION), "already installed");
    await db.exec("rollback");
    await db.exec(ROLLBACK);
    await db.exec(read("077_rollback"));
    await refused(db.exec(MIGRATION), "STOP: 077 is not installed");
    await db.exec("rollback");
  });
});
