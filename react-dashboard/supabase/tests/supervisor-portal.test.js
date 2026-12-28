// Supervisor Settlements portal (migration 077) against a real Postgres (PGlite), set up like
// live: the Supabase default grants (authenticated gets everything on a new table), the real
// DA Name trigger (054), the real 066 / 070 / 071, stations and vehicles open to any
// signed-in account.  Every person and NID here is made up.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SUPERVISOR_CARDS, isSupervisorCard } from "../../src/lib/invoiceProject.js";

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const STUB = read("./supabase-stub.sql");
const M054 = read("../migrations/054_DOC_fuel_invoice_records_before_write.sql");
const DEPS = ["066_petroapp_wallet", "070_petroapp_settlement_dates", "071_petroapp_settlement_sheet"].map(f => read(`../migrations/${f}.sql`));
const MIGRATION = read("../migrations/077_supervisor_portal.sql");
const ROLLBACK = read("../migrations/077_rollback.sql");
const VERIFY = read("../migrations/077_verify.sql").split(/^-- (?=\d\) )/m).slice(1).map(p => "-- " + p);

const A = { nid: "2000000001", user: "00000000-0000-0000-0000-0000000000a1", session: "00000000-0000-0000-0000-0000000000a2" };
const B = { nid: "2000000002", user: "00000000-0000-0000-0000-0000000000b1", session: "00000000-0000-0000-0000-0000000000b2" };
const ADMIN_ID = "00000000-0000-0000-0000-0000000000ad";
const DRIVER = "1000000001";      // in the directory: KNOWN DRIVER
const NAMELESS = "1000000002";    // in the directory without a name
const UNKNOWN = "1999999999";
const USE_REFUSED = ["FDP use", "GBE Vehicle", "JDL Vehicle", "LH use", "Management Use", "", null, "da use", "DA Use; drop", "Being Processed"];

let db;
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const val = async (sql, params) => Object.values((await q(sql, params))[0])[0];
async function as(role, claims, fn) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
  try { return await fn(); } finally { await db.exec("reset role"); await db.query("select set_config('request.jwt.claims', '', false)"); }
}
const portal = (p) => ({ sub: p.user, session_id: p.session, email: "x@portal.invalid", app_metadata: { role: "portal_supervisor" } });
const dash = (role, extra = {}) => ({ sub: ADMIN_ID, email: `${role}@test`, app_metadata: { role, ...extra } });
const asA = (sql, params) => as("authenticated", portal(A), () => q(sql, params));
const asB = (sql, params) => as("authenticated", portal(B), () => q(sql, params));
const admin = (sql, params) => as("authenticated", dash("admin"), () => q(sql, params));
const service = (sql, params) => as("service_role", {}, () => q(sql, params));
async function rejects(promise, text) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err, `expected an error containing ${text}`).toBeDefined();
  expect(`${err.message} ${err.code}`).toContain(text);
  return err;
}

const SUBMIT = "select public.supervisor_portal_submit($1, $2, $3, $4, $5, $6) as r";
const submit = async (run, id, use = "DA Use", nid = DRIVER, { note = null, version = null, accept = false } = {}) =>
  (await run(SUBMIT, [id, use, nid, note, version, accept]))[0].r;
const approve = async (st, version = 1, run = admin) => (await run("select public.supervisor_admin_approve($1, $2) as r", [st, version]))[0].r;
const giveBack = async (st, version, comment = "check the NID") => (await admin("select public.supervisor_admin_return($1, $2, $3) as r", [st, version, comment]))[0].r;
const close = async (st, version, comment = "done by hand") => (await admin("select public.supervisor_admin_close($1, $2, $3) as r", [st, version, comment]))[0].r;
const settlement = async (id) => (await q("select * from public.supervisor_settlements where invoice_id = $1", [id]))[0];
const invoice = async (id) => (await q("select * from public.fuel_invoice_records where id = $1", [id]))[0];
const listA = async () => (await asA("select * from public.supervisor_portal_invoices()"));

let n = 0;
async function addInvoice(over = {}) {
  n += 1;
  const r = { data_source: "PetroApp", invoice_number: `INV-${n}`, internal_number: "GBE-CRD-9", branch: "FDP", fuel_type: "91", cost: 100,
    amount: 86.96, vat: 13.04, entry_date: "2026-12-29", card_type: "Supervisor", user_name: `SUP - Test A - ${A.nid}`, ...over };
  const k = Object.keys(r);
  return val(`insert into public.fuel_invoice_records (${k.join(",")}) values (${k.map((_, i) => `$${i + 1}`).join(",")}) returning id`, Object.values(r));
}

async function base() {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(`
    create role service_role nologin bypassrls;
    grant usage on schema public, private to service_role;
    grant usage on schema auth to service_role;
    grant execute on all functions in schema auth to service_role;
    alter default privileges in schema public grant all on tables to authenticated, service_role;
    alter default privileges in schema public grant all on sequences to authenticated, service_role;
    alter default privileges in schema public grant all on functions to authenticated, service_role;
    create table auth.sessions (id uuid primary key, user_id uuid not null);
    create table public.fuel_invoice_da_directory (national_id text primary key, english_name text);
    insert into public.fuel_invoice_da_directory values ('${DRIVER}', 'KNOWN DRIVER'), ('${NAMELESS}', null);
    alter table public.fuel_invoice_da_directory enable row level security;
    create policy "read" on public.fuel_invoice_da_directory for select to authenticated using (private.is_admin() or private.is_fleet_manager());
    create table public.stations (station_name text); insert into public.stations values ('S1');
    create table public.vehicles (vehicle_plate text, is_active boolean); insert into public.vehicles values ('V1', true);
    alter table public.stations enable row level security;
    alter table public.vehicles enable row level security;
    create policy "authenticated can view stations" on public.stations for select to authenticated using (true);
    create policy "authenticated can view vehicles" on public.vehicles for select to authenticated using (true);
    revoke all on public.stations, public.vehicles from anon;
    grant select (station_name) on public.stations to anon;
    grant select (vehicle_plate, is_active) on public.vehicles to anon;
    create policy "anon: form station names" on public.stations for select to anon using (true);
    create policy "anon: form active vehicles" on public.vehicles for select to anon using (is_active);
    drop trigger fuel_invoice_records_before_write on public.fuel_invoice_records;`);
  await db.exec(M054);
  await db.exec(`create trigger fuel_invoice_records_before_write before insert or update on public.fuel_invoice_records
    for each row execute function private.fuel_invoice_records_before_write();`);
  for (const m of DEPS) await db.exec(m);
}
async function addSupervisor(p, name, cards) {
  const id = (await admin("select public.supervisor_admin_save(null, $1, $2) as id", [name, p.nid]))[0].id;
  for (const c of cards) await admin("select public.supervisor_admin_set_card(null, $1, $2, '2026-12-29')", [id, c]);
  await q("insert into auth.sessions values ($1, $2)", [p.session, p.user]);
  await admin("select public.supervisor_admin_link_account($1, $2)", [id, p.user]);
  await service("select public.supervisor_password_changed($1)", [p.user]);
  p.id = id;
}

// The database is built once and copied for each test.
let bare, ready;
beforeAll(async () => {
  await base();
  bare = db;
  db = await bare.clone();
  await db.exec(MIGRATION);
  await addSupervisor(A, "Test A", [9, 23]);
  await addSupervisor(B, "Test B", [22]);
  ready = db;
}, 60000);
beforeEach(async () => { n = 0; db = await ready.clone(); });
afterEach(async () => { await db.close(); });
afterAll(async () => { await bare.close(); await ready.close(); });
const startBare = async () => { await db.close(); db = await bare.clone(); };

describe("two use types only", () => {
  it("every other value is refused by the function and nothing is saved", async () => {
    const id = await addInvoice();
    for (const use of USE_REFUSED) await rejects(submit(asA, id, use), "SUP_PORTAL_USE_TYPE_NOT_ALLOWED");
    expect(await settlement(id)).toBeUndefined();
  });

  it("the table refuses them too, even written directly", async () => {
    for (const use of ["FDP use", "GBE Vehicle", "JDL Vehicle", "LH use", "Management Use"]) {
      await rejects(q(`insert into public.supervisor_settlements (invoice_id, supervisor_id, card_no, status, proposed_use_type, proposed_nid, original)
        values (gen_random_uuid(), $1, 9, 'submitted', $2, $3, '{}')`, [A.id, use, DRIVER]), "23514");
    }
  });

  it("a returned invoice cannot be changed to a company type either", async () => {
    const id = await addInvoice();
    await submit(asA, id);
    await giveBack((await settlement(id)).id, 1);
    for (const use of ["FDP use", "GBE Vehicle"]) await rejects(submit(asA, id, use, DRIVER, { version: 2 }), "SUP_PORTAL_USE_TYPE_NOT_ALLOWED");
    expect((await settlement(id)).status).toBe("returned");
  });

  it("approval writes Being Processed for both, and the settlement table accepts nothing else", async () => {
    for (const use of ["DA Use", "SUP Use"]) {
      const id = await addInvoice();
      await submit(asA, id, use);
      const st = (await settlement(id)).id;
      await approve(st);
      expect(await invoice(id)).toMatchObject({ status: "Being Processed", use_type: use });
      await rejects(q("update public.supervisor_settlements set approved_status = 'Not Required' where id = $1", [st]), "23514");
    }
  });
});

describe("the NID", () => {
  it("SUP Use: always the supervisor's own, whatever is sent", async () => {
    for (const sent of [DRIVER, B.nid, "", null, "abc"]) {
      const id = await addInvoice();
      expect(await submit(asA, id, "SUP Use", sent)).toMatchObject({ saved: true });
      expect((await settlement(id)).proposed_nid).toBe(A.nid);
    }
  });

  it("DA Use: required, 10 digits; Arabic digits and spaces are read", async () => {
    const id = await addInvoice();
    for (const bad of [null, "", "123", "10000000012", "abcdefghij"]) await rejects(submit(asA, id, "DA Use", bad), "SUP_PORTAL_NID_INVALID");
    await submit(asA, id, "DA Use", " ١٠٠٠٠٠٠٠٠١ ");
    expect((await settlement(id)).proposed_nid).toBe(DRIVER);
  });

  it("not in the directory: a warning and nothing saved, then saved when accepted", async () => {
    const id = await addInvoice();
    expect(await submit(asA, id, "DA Use", UNKNOWN)).toEqual({ saved: false, warning: "NID_NOT_IN_DIRECTORY" });
    expect(await settlement(id)).toBeUndefined();
    expect(await val("select count(*)::int from public.supervisor_settlement_history")).toBe(0);
    expect(await submit(asA, id, "DA Use", UNKNOWN, { accept: true })).toMatchObject({ saved: true });
    expect((await settlement(id)).nid_warning_accepted).toBe(true);
    // the resubmission warns again
    await giveBack((await settlement(id)).id, 1);
    expect(await submit(asA, id, "DA Use", UNKNOWN, { version: 2 })).toMatchObject({ saved: false });
    expect(await submit(asA, id, "DA Use", DRIVER, { version: 2, accept: true })).toMatchObject({ saved: true });
    expect((await settlement(id)).nid_warning_accepted).toBe(false);
  });

  it("no warning for a known NID or for SUP Use", async () => {
    expect(await submit(asA, await addInvoice(), "DA Use", DRIVER)).toMatchObject({ saved: true });
    expect(await submit(asA, await addInvoice(), "SUP Use", null)).toMatchObject({ saved: true });
  });

  it("a supervisor never gets a driver's name, and cannot test an NID on somebody else's invoice", async () => {
    const id = await addInvoice();
    const out = [await submit(asA, id, "DA Use", DRIVER)];
    await approve((await settlement(id)).id);
    expect((await invoice(id)).da_name).toBe("KNOWN DRIVER");
    out.push(await listA(), await asA("select * from public.supervisor_portal_history($1)", [id]), await asA("select public.supervisor_portal_me()"));
    expect(JSON.stringify(out)).not.toContain("KNOWN");
    const theirs = await addInvoice({ internal_number: "GBE-CRD-22", user_name: `SUP - Test B - ${B.nid}` });
    await rejects(submit(asA, theirs, "DA Use", UNKNOWN), "SUP_PORTAL_INVOICE_NOT_FOUND");
  });
});

describe("the approval screen", () => {
  const review = async (id) => (await admin("select * from public.supervisor_admin_review() where invoice_id = $1", [id]))[0];

  it("directory name, not in directory, no name; a name added later appears; equals the DA Name written", async () => {
    const [known, nameless, unknown] = [await addInvoice(), await addInvoice(), await addInvoice()];
    await submit(asA, known, "DA Use", DRIVER);
    await submit(asA, nameless, "DA Use", NAMELESS);
    await submit(asA, unknown, "DA Use", UNKNOWN, { accept: true });
    expect(await review(known)).toMatchObject({ directory_state: "found", directory_name: "KNOWN DRIVER", flags: [] });
    expect(await review(nameless)).toMatchObject({ directory_state: "no_name", directory_name: null });
    expect(await review(unknown)).toMatchObject({ directory_state: "missing", directory_name: null, flags: ["warning_accepted"] });
    await approve((await settlement(nameless)).id);
    expect((await invoice(nameless)).da_name).toBe("N/A");
    await q("insert into public.fuel_invoice_da_directory values ($1, 'NEW NAME')", [UNKNOWN]);
    expect(await review(unknown)).toMatchObject({ directory_state: "found", directory_name: "NEW NAME" });
    await approve((await settlement(unknown)).id);          // a flag does not block
    expect((await invoice(unknown)).da_name).toBe("NEW NAME");
  });

  it("own NID is flagged on DA Use, not on SUP Use", async () => {
    const [da, sup] = [await addInvoice(), await addInvoice()];
    await submit(asA, da, "DA Use", A.nid, { accept: true });
    await submit(asA, sup, "SUP Use");
    expect((await review(da)).flags).toContain("own_nid");
    expect((await review(sup)).flags).not.toContain("own_nid");
  });

  it("flags: no NID in User Name, invoice changed, invoice deleted", async () => {
    const [noNid, changed, deleted] = [await addInvoice({ user_name: "SUP - Test A" }), await addInvoice(), await addInvoice()];
    for (const id of [noNid, changed, deleted]) await submit(asA, id);
    await q("update public.fuel_invoice_records set cost = 101 where id = $1", [changed]);
    await q("delete from public.fuel_invoice_records where id = $1", [deleted]);
    expect((await review(noNid)).flags).toEqual(["user_name_no_nid"]);
    expect(await review(changed)).toMatchObject({ flags: ["invoice_changed"], changed_fields: ["cost"] });
    expect(await review(deleted)).toMatchObject({ flags: ["invoice_deleted"], invoice: null });
  });
});

describe("company-vehicle fuel stays with the admin", () => {
  it("completed on the Invoices page: office's work, not submittable, not an exception", async () => {
    for (const use of ["GBE Vehicle", "JDL Vehicle", "LH use", "Management Use", "FDP use"]) {
      const id = await addInvoice({ use_type: use });          // use type typed, status still empty
      await rejects(submit(asA, id), "SUP_PORTAL_DONE_BY_OFFICE");
      expect((await listA()).find(r => r.invoice_id === id).state).toBe("office");
    }
    expect(await admin("select * from public.supervisor_admin_exceptions()")).toEqual([]);
  });

  it("a waiting submission: cannot be approved once the admin completed the invoice; closing leaves the invoice alone", async () => {
    const id = await addInvoice();
    await submit(asA, id);
    const st = (await settlement(id)).id;
    await admin("update public.fuel_invoice_records set use_type = 'GBE Vehicle', status = 'Not Required' where id = $1", [id]);
    const e = await rejects(approve(st), "SUP_PORTAL_INVOICE_CHANGED");
    expect(e.hint).toBe("status, use_type");
    await rejects(close(st, 1, "  "), "SUP_PORTAL_COMMENT_REQUIRED");
    const before = await invoice(id);
    await close(st, 1);
    expect(await invoice(id)).toEqual(before);
    expect(await settlement(id)).toMatchObject({ status: "closed", version: 2, admin_note: "done by hand", approved_status: null });
    await rejects(submit(asA, id, "DA Use", DRIVER, { version: 2 }), "SUP_PORTAL_FINISHED");
    await rejects(approve(st, 2), "SUP_PORTAL_CHANGED_RELOAD");
  });
});

describe("whose invoice", () => {
  it("each supervisor sees and touches only his own; another's answers like one that does not exist", async () => {
    const a = await addInvoice(); const b = await addInvoice({ internal_number: "GBE-CRD-22", user_name: `SUP - Test B - ${B.nid}` });
    expect((await listA()).map(r => r.invoice_id)).toEqual([a]);
    const e1 = await rejects(submit(asA, b), "SUP_PORTAL_INVOICE_NOT_FOUND");
    const e2 = await rejects(submit(asA, "00000000-0000-0000-0000-00000000dead"), "SUP_PORTAL_INVOICE_NOT_FOUND");
    expect(e1.message).toBe(e2.message);
    await submit(asB, b);
    await rejects(submit(asA, b), "SUP_PORTAL_INVOICE_NOT_FOUND");
    await rejects(asA("select * from public.supervisor_portal_history($1)", [b]), "SUP_PORTAL_INVOICE_NOT_FOUND");
  });

  it("28 Dec hidden, 29 Dec shown; other sources hidden", async () => {
    await q("update public.supervisor_cards set valid_from = '2026-01-01'");
    const old = await addInvoice({ entry_date: "2026-12-28" }); const first = await addInvoice();
    await addInvoice({ data_source: "Futurehub" });
    expect((await listA()).map(r => r.invoice_id)).toEqual([first]);
    await rejects(submit(asA, old), "SUP_PORTAL_INVOICE_NOT_FOUND");
  });

  it("another NID in User Name: hidden and listed for the admin; no NID: shown; the nid column changes nothing", async () => {
    const wrong = await addInvoice({ user_name: "SUP - Test A - 2000000009" });
    const long = await addInvoice({ user_name: "SUP - Test A - 20000000011" });
    const none = await addInvoice({ user_name: "SUP - Test A" });
    const typed = await addInvoice({ nid: B.nid });
    expect((await listA()).map(r => r.invoice_id).sort()).toEqual([none, typed].sort());
    const ex = await admin("select invoice_id, problem, holder_name from public.supervisor_admin_exceptions()");
    expect(ex.map(r => r.invoice_id).sort()).toEqual([wrong, long].sort());
    expect(ex[0]).toMatchObject({ problem: "other_nid", holder_name: "Test A" });
  });

  it("the card in branch when internal_number has none; two different cards are hidden and listed; no holder and no card listed", async () => {
    const branch = await addInvoice({ internal_number: "12345", branch: "gbe-crd -9" });
    const two = await addInvoice({ branch: "GBE-CRD-22" });
    const nobody = await addInvoice({ internal_number: "GBE-CRD-77" });
    const noCard = await addInvoice({ internal_number: null });
    await addInvoice({ internal_number: null, card_type: "FDP", user_name: "DRIVER" });                   // a project invoice
    await addInvoice({ internal_number: "GBE-CRD-1", card_type: "Management", user_name: "MGM - X - 2000000008" });   // a manager's card
    expect((await listA()).map(r => r.invoice_id)).toEqual([branch]);
    const ex = await admin("select invoice_id, problem from public.supervisor_admin_exceptions()");
    expect(Object.fromEntries(ex.map(r => [r.invoice_id, r.problem]))).toEqual({ [two]: "two_cards", [nobody]: "no_holder", [noCard]: "no_card" });
  });

  it("card codes: the database and invoiceProject.js read the same spellings the same way", async () => {
    const spellings = [...SUPERVISOR_CARDS, "gbe-crd-9", " GBE-CRD -9", "GBE - CRD - 22", "GBE-CRD-\u200f22", "GBE\u00a0CRD\u00a023", "GBECRD9", "GBE–CRD–9", "GBE_CRD_9",
      "GBE-CRD-09", "GBE-CRD-1", "G B E-2", "GBE-CRD-99", "GBE-CRD-9x", "كارت GBE-CRD-9", "GBE", "FDP", "", null];
    const known = new Set(SUPERVISOR_CARDS.map(c => Number(c.split("-")[2])));
    for (const s of spellings) expect([s, known.has(await val("select private.fuel_card_no($1)", [s]))]).toEqual([s, isSupervisorCard(s)]);
    expect(await val("select private.fuel_card_no('G B E-2')")).toBe(2);
  });

  it("a card moves: each date to its holder; a settlement stays with who sent it", async () => {
    const early = await addInvoice({ entry_date: "2027-01-09" });
    await submit(asA, early);
    await giveBack((await settlement(early)).id, 1);
    await admin("select public.supervisor_admin_move_card(9, $1, '2027-01-05')", [B.id]);
    const last = await addInvoice({ entry_date: "2027-01-04" });
    const late = await addInvoice({ entry_date: "2027-01-05", user_name: `SUP - Test B - ${B.nid}` });
    expect((await listA()).map(r => r.invoice_id).sort()).toEqual([early, last].sort());
    expect((await asB("select invoice_id from public.supervisor_portal_invoices()")).map(r => r.invoice_id)).toEqual([late]);
    expect(await submit(asA, early, "DA Use", DRIVER, { version: 2 })).toMatchObject({ saved: true });
  });

  it("two holders of one card on one day are refused", async () => {
    await rejects(admin("select public.supervisor_admin_set_card(null, $1, 9, '2027-01-01')", [B.id]), "SUP_PORTAL_CARD_TAKEN");
    await rejects(q("insert into public.supervisor_cards (supervisor_id, card_no, valid_from) values ($1, 9, '2027-01-01')", [B.id]), "23P01");
    const row = await val("select id from public.supervisor_cards where card_no = 9");
    await admin("select public.supervisor_admin_set_card($1, $2, 9, '2026-12-29', '2026-12-31')", [row, A.id]);
    await admin("select public.supervisor_admin_set_card(null, $1, 9, '2027-01-01')", [B.id]);
    await rejects(admin("select public.supervisor_admin_move_card(9, $1, '2027-01-01')", [A.id]), "SUP_PORTAL_CARD_DATES_INVALID");
  });
});

describe("submit, return, approve", () => {
  it("sent twice, old version, after approval", async () => {
    const id = await addInvoice();
    await rejects(submit(asA, id, "DA Use", DRIVER, { version: 3 }), "SUP_PORTAL_CHANGED_RELOAD");
    await submit(asA, id);
    await rejects(submit(asA, id), "SUP_PORTAL_ALREADY_SUBMITTED");
    const st = (await settlement(id)).id;
    await rejects(giveBack(st, 1, ""), "SUP_PORTAL_COMMENT_REQUIRED");
    const before = await invoice(id);
    await giveBack(st, 1);
    expect(await invoice(id)).toEqual(before);
    await rejects(submit(asA, id, "DA Use", DRIVER, { version: 1 }), "SUP_PORTAL_CHANGED_RELOAD");
    await submit(asA, id, "SUP Use", null, { version: 2, note: "fixed" });
    await rejects(approve(st, 2), "SUP_PORTAL_CHANGED_RELOAD");
    await approve(st, 3);
    await rejects(approve(st, 3), "SUP_PORTAL_CHANGED_RELOAD");
    await rejects(approve(st, 4), "SUP_PORTAL_CHANGED_RELOAD");
    await rejects(submit(asA, id, "DA Use", DRIVER, { version: 4 }), "SUP_PORTAL_FINISHED");
    expect((await q("select action, version, by_supervisor from public.supervisor_settlement_history order by id")).map(h => `${h.action} ${h.version} ${h.by_supervisor}`))
      .toEqual(["submitted 1 true", "returned 2 false", "resubmitted 3 true", "approved 4 false"]);
  });

  it("approval changes only status, use type, NID, DA name and who/when; the status history has the admin", async () => {
    const id = await addInvoice({ remarks: "r", row_color: "red" });
    await submit(asA, id);
    const before = await invoice(id);
    await approve((await settlement(id)).id);
    const after = await invoice(id);
    const changed = Object.keys(after).filter(k => String(after[k]) !== String(before[k])).sort();
    expect(changed.filter(k => k !== "updated_at")).toEqual(["da_name", "nid", "status", "updated_by", "use_type"]);
    expect(after.updated_by).toBe("admin@test");
    expect(await q("select new_status, new_nid, changed_by_email from public.fuel_invoice_status_history where invoice_id = $1 and change = 'update'", [id]))
      .toEqual([{ new_status: "Being Processed", new_nid: DRIVER, changed_by_email: "admin@test" }]);
  });

  it("any compared field changed after submission stops the approval; DA name, colour and remarks do not", async () => {
    const changes = { invoice_number: "'Z'", internal_number: "'GBE-CRD-23'", branch: "'ADM'", entry_date: "'2026-12-30'", cost: "1", amount: "1", vat: "1", fuel_type: "'95'",
      card_type: "'x'", user_name: "'x'", status: "'Being Processed'", use_type: "'DA Use'", nid: "'1'", data_source: "'Futurehub'" };
    for (const [col, v] of Object.entries(changes)) {
      const id = await addInvoice();
      await submit(asA, id);
      await q(`update public.fuel_invoice_records set ${col} = ${v} where id = $1`, [id]);
      const e = await rejects(approve((await settlement(id)).id), "SUP_PORTAL_INVOICE_CHANGED");
      expect(e.hint).toBe(col);
    }
    const id = await addInvoice();
    await submit(asA, id);
    await q("update public.fuel_invoice_records set row_color = 'red', remarks = 'x', updated_at = now() + interval '1 hour' where id = $1", [id]);
    await approve((await settlement(id)).id);
  });

  it("settled, coded or deleted meanwhile: refused, and nothing is left behind", async () => {
    const ids = [await addInvoice(), await addInvoice(), await addInvoice()];
    for (const id of ids) await submit(asA, id);
    await q("update public.fuel_invoice_records set status = 'Added' where id = $1", [ids[0]]);
    await q("update public.fuel_invoice_records set deduction_code = 'GBE-FD-LON-1' where id = $1", [ids[1]]);
    await q("delete from public.fuel_invoice_records where id = $1", [ids[2]]);
    await rejects(approve((await settlement(ids[0])).id), "SUP_PORTAL_INVOICE_SETTLED");
    await rejects(approve((await settlement(ids[1])).id), "SUP_PORTAL_INVOICE_SETTLED");
    await rejects(approve((await settlement(ids[2])).id), "SUP_PORTAL_INVOICE_DELETED");
    expect(await val("select count(*)::int from public.supervisor_settlements where status = 'submitted'")).toBe(3);
    await close((await settlement(ids[2])).id, 1, "deleted");
  });

  it("a failure at the last step undoes the invoice too", async () => {
    const id = await addInvoice();
    await submit(asA, id);
    await db.exec("alter table public.supervisor_settlement_history add constraint boom check (action <> 'approved')");
    await rejects(approve((await settlement(id)).id), "23514");
    expect(await invoice(id)).toMatchObject({ status: null, use_type: null, nid: null });
    expect((await settlement(id)).status).toBe("submitted");
  });

  it("office's invoices are not submittable", async () => {
    for (const over of [{ status: "Added" }, { status: "Not Required" }, { deduction_code: "GBE-FD-LON-5" }, { status: "Being Processed", use_type: "DA Use", nid: DRIVER }]) {
      await rejects(submit(asA, await addInvoice(over)), "SUP_PORTAL_DONE_BY_OFFICE");
    }
    await submit(asA, await addInvoice({ status: "Being Processed" }));       // status alone does not finish it (067)
  });

  it("071 settles what the portal approved", async () => {
    await q("select set_config('petroapp_wallet.today', '2027-01-05', false)");
    const [sup, da] = [await addInvoice(), await addInvoice()];
    await submit(asA, sup, "SUP Use");
    await submit(asA, da);
    const rows = [{ invoice_id: sup, code: "GBE-FD-LON-1", nid: A.nid, cost: 100, group: "SUP" }, { invoice_id: da, code: "GBE-FD-LON-2", nid: DRIVER, cost: 100, group: "DA" }];
    const imp = () => admin("select public.petroapp_wallet_import_settlement($1::jsonb) as r",
      [JSON.stringify({ kind: "month_end", period_from: "2026-12-16", period_to: "2026-12-31", settled_on: "2027-01-05", rows })]);
    await rejects(imp(), "PETRO_WALLET_SETTLE_INVOICE_CHANGED");              // not approved yet
    for (const id of [sup, da]) await approve((await settlement(id)).id);
    expect((await imp())[0].r).toMatchObject({ codes: 2, invoices: 2 });
    expect((await invoice(da)).status).toBe("Added");
  });
});

describe("access", () => {
  const NEW = ["supervisors", "supervisor_cards", "supervisor_settlements", "supervisor_settlement_history", "supervisor_account_log", "supervisor_portal_settings", "supervisor_login_attempts"];

  it("a portal account reads no table at all, old or new, and writes none", async () => {
    await submit(asA, await addInvoice());
    const tables = (await q("select tablename from pg_tables where schemaname = 'public'")).map(t => t.tablename);
    for (const t of tables) {
      let count = 0;
      try { count = (await asA(`select count(*)::int as n from public.${t}`))[0].n; } catch (e) { expect(e.code).toBe("42501"); }
      expect([t, count]).toEqual([t, 0]);
    }
    for (const t of NEW) await rejects(asA(`delete from public.${t}`), "42501");
    expect((await asA("update public.fuel_invoice_records set cost = 0 returning id"))).toEqual([]);
  });

  it("admins read the new tables but write only through functions; nobody reads the login attempts", async () => {
    for (const t of NEW.filter(x => x !== "supervisor_login_attempts")) {
      await admin(`select * from public.${t}`);
      await rejects(admin(`delete from public.${t}`), "42501");
    }
    await rejects(admin("select * from public.supervisor_login_attempts"), "42501");
    for (const role of ["fleet_manager", "viewer", "project_supervisor", "", "portal_supervisor"]) {
      for (const t of NEW.slice(0, 6)) expect(await as("authenticated", dash(role), () => q(`select * from public.${t}`))).toEqual([]);
    }
    for (const role of ["anon", "service_role"]) for (const t of NEW) await rejects(as(role, {}, () => q(`select * from public.${t}`)), "42501");
  });

  it("stations and vehicles stay as they were for everybody else, the signed-out form included", async () => {
    for (const role of ["admin", "fleet_manager", "viewer", "project_supervisor", ""]) {
      expect(await as("authenticated", dash(role), () => q("select * from public.stations"))).toHaveLength(1);
      expect(await as("authenticated", dash(role), () => q("select * from public.vehicles"))).toHaveLength(1);
    }
    expect(await as("anon", {}, () => q("select station_name from public.stations"))).toHaveLength(1);
    expect(await as("anon", {}, () => q("select vehicle_plate from public.vehicles where is_active"))).toHaveLength(1);
  });

  it("functions: who may call what", async () => {
    const fns = await q(`select p.proname as f, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
      has_function_privilege('service_role', p.oid, 'execute') as service, p.prosecdef as definer, coalesce(array_to_string(p.proconfig, ','), '') as cfg
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'supervisor\\_%'`);
    expect(fns).toHaveLength(18);
    for (const f of fns) {
      const forEdge = /^supervisor_(login|password)_/.test(f.f);
      expect(f).toMatchObject({ anon: false, auth: !forEdge, service: forEdge, definer: true });
      expect(f.cfg).toContain("search_path=");
    }
    expect(await q(`select p.proname from pg_proc p where p.pronamespace = 'private'::regnamespace and (p.proname like 'portal\\_%' or p.proname = 'fuel_card_no')
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`)).toEqual([]);
  });

  it("admin functions refuse everyone else; supervisor functions refuse the dashboard's roles", async () => {
    const id = await addInvoice();
    await submit(asA, id);
    const st = (await settlement(id)).id;
    const z = "00000000-0000-0000-0000-000000000000";
    const adminCalls = [`supervisor_admin_approve('${st}', 1)`, `supervisor_admin_return('${st}', 1, 'x')`, `supervisor_admin_close('${st}', 1, 'x')`, "supervisor_admin_review()",
      "supervisor_admin_exceptions()", "supervisor_admin_save(null, 'X', '2000000005')", `supervisor_admin_set_card(null, '${A.id}', 50, '2027-01-01')`,
      `supervisor_admin_move_card(9, '${B.id}', '2027-01-01')`, `supervisor_admin_link_account('${A.id}', '${z}')`, `supervisor_admin_mark_reset('${A.id}')`, `supervisor_admin_set_active('${A.id}', false)`];
    for (const c of adminCalls) {
      for (const claims of [portal(A), dash("fleet_manager"), dash("viewer"), dash("project_supervisor", { project: "FDP" }), dash("")]) {
        await rejects(as("authenticated", claims, () => q(`select * from public.${c}`)), "SUP_PORTAL_ADMIN_ONLY");
      }
    }
    for (const c of ["supervisor_portal_me()", "supervisor_portal_invoices()", `supervisor_portal_history('${id}')`, `supervisor_portal_submit('${id}', 'DA Use', '${DRIVER}')`]) {
      for (const role of ["admin", "fleet_manager", "viewer", ""]) await rejects(as("authenticated", dash(role), () => q(`select * from public.${c}`)), "SUP_PORTAL_NO_ACCESS");
    }
  });

  it("the logs cannot be changed", async () => {
    await submit(asA, await addInvoice());
    for (const t of ["supervisor_settlement_history", "supervisor_account_log"]) {
      await rejects(q(`update public.${t} set at = now()`), "SUP_PORTAL_APPEND_ONLY");
      await rejects(q(`delete from public.${t}`), "SUP_PORTAL_APPEND_ONLY");
      await rejects(q(`truncate public.${t}`), "SUP_PORTAL_APPEND_ONLY");
    }
  });
});

describe("accounts and sign-in", () => {
  const begin = async (nid) => (await service("select public.supervisor_login_begin($1) as r", [nid]))[0].r;

  it("reset, ended session, deactivation: refused on the next request", async () => {
    expect((await asA("select public.supervisor_portal_me() as r"))[0].r).toMatchObject({ must_change_password: false, use_types: ["DA Use", "SUP Use"] });
    await admin("select public.supervisor_admin_mark_reset($1)", [A.id]);
    await rejects(listA(), "SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
    expect((await asA("select public.supervisor_portal_me() as r"))[0].r.must_change_password).toBe(true);
    await service("select public.supervisor_password_changed($1)", [A.user]);
    await listA();
    await q("delete from auth.sessions where id = $1", [A.session]);           // the old token, after Supabase ended its session
    await rejects(listA(), "SUP_PORTAL_NO_ACCESS");
    await rejects(asA("select public.supervisor_portal_me()"), "SUP_PORTAL_NO_ACCESS");
    await admin("select public.supervisor_admin_set_active($1, false)", [B.id]);
    await rejects(asB("select * from public.supervisor_portal_invoices()"), "SUP_PORTAL_NO_ACCESS");
  });

  it("5 tries lock, known and unknown NIDs alike; success, a reset and time clear it", async () => {
    for (const nid of [A.nid, "2777777777"]) {
      for (let i = 0; i < 5; i++) expect((await begin(nid)).allowed).toBe(true);
      expect((await begin(nid)).allowed).toBe(false);
    }
    await q("update public.supervisor_login_attempts set locked_until = now() - interval '1 second' where nid = '2777777777'");
    expect(await begin("2777777777")).toMatchObject({ allowed: true, user_id: null });
    expect(await val("select failed from public.supervisor_login_attempts where nid = '2777777777'")).toBe(1);
    await admin("select public.supervisor_admin_mark_reset($1)", [A.id]);
    expect(await begin(A.nid)).toMatchObject({ allowed: true, user_id: A.user });
    for (let i = 0; i < 3; i++) await begin(A.nid);
    await service("select public.supervisor_login_done($1)", [A.nid]);
    for (let i = 0; i < 5; i++) expect((await begin(A.nid)).allowed).toBe(true);
  });

  it("an inactive supervisor looks like an unknown one; tries outside 15 minutes do not add up", async () => {
    await admin("select public.supervisor_admin_set_active($1, false)", [A.id]);
    expect(await begin(A.nid)).toEqual(await begin("2888888888"));
    for (let i = 0; i < 3; i++) await begin(B.nid);
    await q("update public.supervisor_login_attempts set window_start = now() - interval '16 minutes' where nid = $1", [B.nid]);
    await begin(B.nid);
    expect(await val("select failed from public.supervisor_login_attempts where nid = $1", [B.nid])).toBe(1);
  });

  it("supervisors: NID once, 10 digits; no account, no activation; one account each; no password anywhere", async () => {
    await rejects(admin("select public.supervisor_admin_save(null, 'X', $1)", [A.nid]), "SUP_PORTAL_NID_USED");
    await rejects(admin("select public.supervisor_admin_save(null, 'X', '123')"), "SUP_PORTAL_NID_INVALID");
    const c = (await admin("select public.supervisor_admin_save(null, 'Test C', '2000000003') as id"))[0].id;
    await rejects(admin("select public.supervisor_admin_set_active($1, true)", [c]), "SUP_PORTAL_ACCOUNT_REQUIRED");
    await rejects(admin("select public.supervisor_admin_link_account($1, $2)", [c, A.user]), "SUP_PORTAL_ALREADY_LINKED");
    expect(await q(`select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name like 'supervisor%'
      and column_name ~ 'password' and column_name not in ('must_change_password', 'password_set_at')`)).toEqual([]);
  });
});

describe("install and rollback", () => {
  it("077_verify.sql: every query runs and gives what it says", async () => {
    const last = async (i) => (await db.exec(VERIFY[i])).filter(r => r.fields.length).at(-1).rows;
    await startBare();
    expect(await last(0)).toEqual([{ not_installed_yet: true, has_071: true, no_074: true, can_read_sessions: true, open_tables: null, also_closed: null }]);
    await db.exec(MIGRATION);
    const row = (await last(1))[0];
    expect(Object.entries(row).filter(([, v]) => v !== true)).toEqual([]);
    expect(Object.keys(row)).toHaveLength(10);
    await addInvoice();
    expect(await last(2)).toEqual([{ tables_with_rows: null, portal_refused: true }]);
    // the check can fail: a table left open shows up
    await db.exec("create table public.leak (a int); insert into public.leak values (1)");
    expect(await last(2)).toEqual([{ tables_with_rows: "leak ", portal_refused: true }]);
    expect((await last(3)).filter(r => /supervisor_/.test(r.name))).toEqual([]);
    await last(4);
  });

  const snapshot = async () => JSON.stringify([
    await q("select p.oid::regprocedure::text as f, p.proacl::text as acl from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) order by 1"),
    await q("select tablename, policyname, cmd, qual, roles::text from pg_policies order by 1, 2"),
    await q("select c.relname, c.relacl::text as acl from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'S') order by 1")]);
  const stops = async (setup, text) => {
    await startBare();
    await db.exec(setup);
    await rejects(db.exec(MIGRATION), text);
    await db.exec("rollback");
    expect(await val("select to_regclass('public.supervisor_settlements')")).toBeNull();
  };

  it("rollback puts back exactly what was there, and 077 runs again; it stops when there are settlements", async () => {
    await startBare();
    const before = await snapshot();
    await db.exec(MIGRATION);
    await db.exec(ROLLBACK);
    expect(await snapshot()).toBe(before);
    await db.exec(MIGRATION);
    await addSupervisor(A, "Test A", [9]);
    const id = await addInvoice();
    await submit(asA, id);
    await approve((await settlement(id)).id);
    await rejects(db.exec(ROLLBACK), "STOP: there are settlements");
    await db.exec("rollback");
    await db.exec(ROLLBACK.replace("-- select set_config", "select set_config"));
    expect(await snapshot()).toBe(before);
    expect((await invoice(id)).status).toBe("Being Processed");
  });

  it("stops: installed twice, 071 missing, 074 there, sessions missing", async () => {
    await rejects(db.exec(MIGRATION), "already installed");
    await db.exec("rollback");
    await stops("drop table public.petroapp_settlement_batch_invoices", "071");
    await stops("create table public.profiles (id uuid)", "074 is installed");
    await stops("drop table auth.sessions", "auth.sessions");
  });

  it("stops when a table or a view would stay open to portal accounts", async () => {
    await stops("create table public.loose (a int)", "can read loose");
    await stops("create view public.peek as select nid from public.fuel_invoice_records", "can read peek");
    await startBare();
    await db.exec("create view public.fine with (security_invoker = true) as select nid from public.fuel_invoice_records");
    await db.exec(MIGRATION);
  });

  it("closes any other table whose policy is open to every signed-in account", async () => {
    await startBare();
    await db.exec(`create table public.notes (a int); insert into public.notes values (1); alter table public.notes enable row level security;
      create policy "open" on public.notes for all to authenticated using (true) with check (true)`);
    await db.exec(MIGRATION);
    await addSupervisor(A, "Test A", [9]);
    expect(await asA("select * from public.notes")).toEqual([]);
    await rejects(asA("insert into public.notes values (2)"), "42501");
    expect(await as("authenticated", dash("viewer"), () => q("select * from public.notes"))).toHaveLength(1);
  });
});
