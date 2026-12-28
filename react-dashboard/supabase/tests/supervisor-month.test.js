// 079 on the real 077 and 078: each supervisor's total for a month, proved against a sum made
// here in JavaScript from the raw invoices.  Every person and NID is made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRIVER, supervisorDb } from "./supervisor-db.js";

const read = (f) => readFileSync(fileURLToPath(new URL(`../migrations/${f}.sql`, import.meta.url)), "utf8");
const [MIGRATION, ROLLBACK] = ["079_supervisor_month_total", "079_rollback"].map(read);
const VERIFY = read("079_verify").split(/^-- (?=\d\) )/m).slice(1).map(p => "-- " + p);
const person = (n) => ({ nid: `200000000${n}`, user: `00000000-0000-0000-0000-0000000000a${n}`, session: `00000000-0000-0000-0000-0000000000b${n}` });
const A = person(1), B = person(2), C = person(3);
// card, holder, from, to: card 30 moves from A to B in the middle of December
const CARDS = [[9, A, "2026-12-01", null], [23, A, "2026-12-01", null], [22, B, "2026-12-01", null], [30, A, "2026-12-01", "2026-12-15"], [30, B, "2026-12-16", null], [40, C, "2026-12-20", null]];
const DEC = "2026-12-01";
const EMPTY = { invoices: 0, total: 0, sup_use: 0, da_use: 0, not_completed_invoices: 0, not_completed: 0, other_invoices: 0, other: 0 };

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
const nums = (r) => Object.fromEntries(Object.keys(EMPTY).map(k => [k, Number(r[k])]));
const month = async (day = DEC) => new Map((await admin("select * from public.supervisor_admin_month($1)", [day])).map(r => [r.supervisor_id, nums(r)]));
const mine = async (who, previous = false) => (await as("authenticated", portal(who), "select public.supervisor_portal_month($1) as r", [previous]))[0].r;
const RIYADH = "(now() at time zone 'Asia/Riyadh')::date";

async function addInvoices(list) {
  const rows = list.map(over => ({ data_source: "PetroApp", invoice_number: `INV-${++n}`, internal_number: "GBE-CRD-9", branch: "FDP", cost: 100, entry_date: "2026-12-10", card_type: "Supervisor",
    user_name: null, use_type: null, nid: null, status: null, ...over }));
  await q(`insert into public.fuel_invoice_records (data_source, invoice_number, internal_number, branch, cost, entry_date, card_type, user_name, use_type, nid, status)
    select data_source, invoice_number, internal_number, branch, cost, entry_date, card_type, user_name, use_type, nid, status from jsonb_populate_recordset(null::public.fuel_invoice_records, $1::jsonb)`, [JSON.stringify(rows)]);
  return rows;
}
// The same totals without the database: plain loops over what was put in.
const cardOf = (v) => { const m = /^GBECRD(\d+)$/.exec(String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")); return m ? Number(m[1]) : null; };
function direct(rows, ym) {
  const out = new Map();
  for (const r of rows) {
    if (r.data_source !== "PetroApp" || !r.entry_date.startsWith(ym)) continue;
    const a = cardOf(r.internal_number), b = cardOf(r.branch), card = a ?? b;
    if (a && b && a !== b) continue;
    const held = CARDS.find(([c, , from, to]) => c === card && r.entry_date >= from && (!to || r.entry_date <= to));
    const nid = /(\d{6,})\D*$/.exec(r.user_name ?? "")?.[1];
    if (!held || (nid && nid !== held[1].nid)) continue;
    const t = out.get(held[1].id) || { ...EMPTY }, halalas = Math.round((r.cost ?? 0) * 100), use = (r.use_type ?? "").trim();
    const add = (k) => { t[k] = Math.round(t[k] * 100 + halalas) / 100; };
    t.invoices += 1; add("total");
    if (use === "SUP Use") add("sup_use"); else if (use === "DA Use") add("da_use");
    else if (!use) { t.not_completed_invoices += 1; add("not_completed"); } else { t.other_invoices += 1; add("other"); }
    out.set(held[1].id, t);
  }
  return out;
}

beforeAll(async () => {
  db = await supervisorDb();
  for (const f of ["077_supervisor_portal", "078_supervisor_names_and_list"]) await db.exec(read(f));
  await q("update public.supervisor_portal_settings set start_date = '2026-12-27'");      // as on live
  bare = db;
  db = await bare.clone();
  await db.exec(MIGRATION);
  for (const [i, p] of [A, B, C].entries()) {
    p.id = (await admin("select public.supervisor_admin_save(null, $1, $2) as id", [`Test ${"ABC"[i]}`, p.nid]))[0].id;
    await q("insert into auth.sessions values ($1, $2)", [p.session, p.user]);
    await admin("select public.supervisor_admin_link_account($1, $2)", [p.id, p.user]);
    await q("select public.supervisor_password_changed($1)", [p.user]);
  }
  for (const [c, p, from, to] of CARDS) await admin("select public.supervisor_admin_set_card(null, $1, $2, $3, $4)", [p.id, c, from, to]);
  ready = db;
}, 60000);
beforeEach(async () => { n = 0; db = await ready.clone(); });
afterEach(async () => { await db.close(); });
afterAll(async () => { await bare.close(); await ready.close(); });

// 1,500 invoices mixing every case; the same ones on every run
function mixed() {
  let s = 7;
  const pick = (l) => { s = (s * 48271) % 2147483647; return l[s % l.length]; };
  return Array.from({ length: 1500 }, () => ({
    data_source: pick(["PetroApp", "PetroApp", "PetroApp", "PetroApp", "Other"]),
    internal_number: pick(["GBE-CRD-9", "gbe-crd -9", "GBE-CRD-23", "GBE-CRD-22", "GBE-CRD-30", "GBE-CRD-40", "GBE-CRD-77", "LMS", null]),
    branch: pick(["FDP", "FDP", null, "GBE-CRD-9", "GBE-CRD-22", "GBE-CRD-30"]),
    cost: pick([0.1, 0.2, 57.35, 99.99, 100, 61.7, 1234.56, 0, null]),
    entry_date: pick(["2026-11-30", "2026-12-01", "2026-12-15", "2026-12-16", "2026-12-19", "2026-12-26", "2026-12-27", "2026-12-31", "2027-01-01", "2027-01-31", "2027-02-01"]),
    user_name: pick([null, "SUP - no number", `SUP - A - ${A.nid}`, `SUP - B - ${B.nid}`, `SUP - C - ${C.nid}`, "SUP - X - 2999999999"]),
    use_type: pick([null, "", " ", "SUP Use", "DA Use", " DA Use ", "GBE Vehicle", "LH use", "Management Use"]),
  }));
}

describe("the proof: totals equal a direct sum of the invoices", () => {
  it("per supervisor and month, every amount and count, over 1,500 mixed invoices", async () => {
    const rows = await addInvoices(mixed());
    for (const ym of ["2026-11", "2026-12", "2027-01", "2027-02"]) {
      const want = direct(rows, ym), got = await month(`${ym}-17`);      // any day of the month
      expect([...got].sort()).toEqual([...want].sort());
      expect(want.size).toBe(ym === "2026-11" ? 0 : 3);
      for (const t of got.values()) expect(t.total).toBeCloseTo(t.sup_use + t.da_use + t.not_completed + t.other, 6);
    }
    const dec = await month();
    for (const t of dec.values()) for (const k of Object.keys(EMPTY)) expect(t[k], k).toBeGreaterThan(0);      // nothing was compared as 0 = 0
  });
  it("079_verify.sql makes the same proof on the database, and sees a wrong total", async () => {
    const last = async (i) => (await db.exec(VERIFY[i])).filter(r => r.fields.length).at(-1).rows;
    await addInvoices(mixed());
    expect(Object.values((await last(1))[0])).toEqual([true, true, true]);
    const proof = await last(2);
    expect(proof.length).toBe(9);                                       // 3 supervisors, 3 months
    expect(proof.filter(r => r.same !== true)).toEqual([]);
    expect(await last(3)).toEqual([{ differences: 0 }]);
    // broken on purpose: forgets the NID in User Name
    await db.exec(MIGRATION.match(/create function private\.portal_month_totals[\s\S]*?\$\$;/)[0].replace("create function", "create or replace function").replace("and (u.nid <> s.nid) is not true", ""));
    expect((await last(2)).filter(r => !r.same).length).toBeGreaterThan(0);
    expect((await last(3))[0].differences).toBeGreaterThan(0);
  }, 20000);
});

describe("what counts", () => {
  it("the whole month, before start_date too; the list still starts at start_date", async () => {
    await addInvoices([{ entry_date: "2026-12-01", cost: 10 }, { entry_date: "2026-12-26", cost: 20 }, { entry_date: "2026-12-31", cost: 30 }, { entry_date: "2026-11-30", cost: 5 }, { entry_date: "2027-01-01", cost: 7 }]);
    expect((await month()).get(A.id)).toMatchObject({ invoices: 3, total: 60 });
    const seen = await as("authenticated", portal(A), "select entry_date::text as d from public.supervisor_portal_invoices()");
    expect(seen.map(r => r.d).sort()).toEqual(["2026-12-31", "2027-01-01"]);
  });
  it("a card that moves: each day to its holder; another NID or two cards: nobody's", async () => {
    await addInvoices([{ internal_number: "GBE-CRD-30", entry_date: "2026-12-15", cost: 1 }, { internal_number: "GBE-CRD-30", entry_date: "2026-12-16", cost: 2 },
      { user_name: "SUP - X - 2999999999" }, { branch: "GBE-CRD-22" }, { internal_number: "GBE-CRD-40", entry_date: "2026-12-19" }]);
    expect(await month()).toEqual(new Map([[A.id, { ...EMPTY, invoices: 1, total: 1, not_completed_invoices: 1, not_completed: 1 }], [B.id, { ...EMPTY, invoices: 1, total: 2, not_completed_invoices: 1, not_completed: 2 }]]));
  });
  it("the use type on the invoice: sent is still not completed, approved moves to its use", async () => {
    await addInvoices([{ entry_date: "2026-12-28", cost: 40 }, { entry_date: "2026-12-28", cost: 60, use_type: "GBE Vehicle" }]);
    const id = (await q("select id from public.fuel_invoice_records where cost = 40"))[0].id;
    await as("authenticated", portal(A), "select public.supervisor_portal_submit($1, 'DA Use', $2)", [id, DRIVER]);
    expect((await month()).get(A.id)).toEqual({ ...EMPTY, invoices: 2, total: 100, not_completed_invoices: 1, not_completed: 40, other_invoices: 1, other: 60 });
    const st = (await q("select id, version from public.supervisor_settlements"))[0];
    await admin("select public.supervisor_admin_approve($1, $2)", [st.id, st.version]);
    expect((await month()).get(A.id)).toEqual({ ...EMPTY, invoices: 2, total: 100, da_use: 40, other_invoices: 1, other: 60 });
  });
});

describe("the supervisor's own", () => {
  beforeEach(async () => {
    // cards held long enough for "now", whenever the test runs
    await q("update public.supervisor_cards set valid_from = '2020-01-01' where card_no in (9, 22)");
    const d = (await q(`select ${RIYADH}::text as today, date_trunc('month', ${RIYADH})::date::text as first, (date_trunc('month', ${RIYADH}) - interval '1 day')::date::text as before,
      (date_trunc('month', ${RIYADH}) - interval '1 month')::date::text as previous, (date_trunc('month', ${RIYADH}) - interval '1 month 1 day')::date::text as older`))[0];
    await addInvoices([{ entry_date: d.first, cost: 11, use_type: "SUP Use" }, { entry_date: d.before, cost: 22, use_type: "DA Use" }, { entry_date: d.previous, cost: 33 }, { entry_date: d.older, cost: 44 },
      { entry_date: d.first, cost: 500, internal_number: "GBE-CRD-22" }]);
    db.days = d;
  });
  it("this month, the previous one, his only; equal to what the admin sees", async () => {
    expect(await mine(A)).toEqual({ ...EMPTY, month: db.days.first, invoices: 1, total: 11, sup_use: 11 });
    expect(await mine(A, true)).toEqual({ ...EMPTY, month: db.days.previous, invoices: 2, total: 55, da_use: 22, not_completed_invoices: 1, not_completed: 33 });
    expect(await mine(B)).toMatchObject({ total: 500 });
    expect(await mine(C)).toEqual({ ...EMPTY, month: db.days.first });                 // no invoice: zeros, not nothing
    const all = await month(null);
    for (const p of [A, B]) expect(all.get(p.id)).toEqual(nums(await mine(p)));
  });
  it("only a signed-in, active supervisor; the admin's function only for admins", async () => {
    for (const role of ["admin", "fleet_manager", "viewer"]) await refused(as("authenticated", dash(role), "select public.supervisor_portal_month()"), "SUP_PORTAL_NO_ACCESS");
    for (const c of [dash("fleet_manager"), dash("viewer"), portal(A)]) await refused(as("authenticated", c, "select * from public.supervisor_admin_month()"), "SUP_PORTAL_ADMIN_ONLY");
    for (const f of ["supervisor_portal_month()", "supervisor_admin_month()"]) await refused(as("anon", {}, `select public.${f}`), "permission denied");
    await refused(as("authenticated", portal(A), "select * from private.portal_month_totals('2026-12-01')"), "permission denied");
    await admin("select public.supervisor_admin_mark_reset($1)", [A.id]);
    await refused(mine(A), "SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
    await admin("select public.supervisor_admin_set_active($1, false)", [B.id]);
    await refused(mine(B), "SUP_PORTAL_NO_ACCESS");
  });
});

describe("the migration", () => {
  it("rollback puts back exactly what was there; runs again, not twice, not without 077", async () => {
    await db.close(); db = await bare.clone();
    const snapshot = async () => JSON.stringify([
      await q("select p.oid::regprocedure::text as f, p.proacl::text as acl, md5(p.prosrc) as body from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) order by 1"),
      await q("select c.relname, c.relacl::text as acl from pg_class c where c.relnamespace = 'public'::regnamespace order by 1")]);
    const before = await snapshot();
    expect((await db.exec(VERIFY[0])).filter(r => r.fields.length).at(-1).rows).toEqual([{ has_077: true, not_installed_yet: true }]);
    await refused(db.exec(ROLLBACK), "STOP: 079 is not installed");
    await db.exec("rollback");
    await db.exec(MIGRATION);
    await db.exec(ROLLBACK);
    expect(await snapshot()).toBe(before);
    await db.exec(MIGRATION);
    await refused(db.exec(MIGRATION), "already installed");
    await db.exec("rollback");
    for (const f of [ROLLBACK, read("078_rollback"), read("077_rollback")]) await db.exec(f);
    await refused(db.exec(MIGRATION), "STOP: 077 is not installed");
    await db.exec("rollback");
  });
});
