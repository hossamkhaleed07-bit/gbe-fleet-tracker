// 082: installing, undoing, and what a checklist means in real situations.
import { beforeAll, beforeEach, afterEach, describe, expect, it } from "vitest";
import { MODULES } from "./access-map.js";
import { ACCOUNTS, as, claims, liveDb, read, refused, shape, sql, uid } from "./live-db.js";

const M = read("../migrations/082_user_access.sql"), VERIFY = read("../migrations/082_verify.sql"), ROLLBACK = read("../migrations/082_rollback.sql"), EMERGENCY = read("../migrations/082_emergency.sql");
const E081 = read("../migrations/081_emergency.sql"), RUNBOOK = read("../migrations/082_RUNBOOK.md");
let before, live, db;
beforeAll(async () => { before = await liveDb({ users: true }); live = await before.clone(); await live.exec(M); }, 60000);
afterEach(async () => { await db?.close(); db = null; });

const A = claims("admin1"), U = uid(ACCOUNTS.fleet[0]), C = claims("fleet", { app_metadata: { role: "custom" } }), F = claims("fleet");
const save = (scope, project, pages, seen, over = {}) => as(db, over.by || A, "select public.user_access_save($1, $2, $3, $4, $5, $6, $7) as r", [over.user || U, over.name ?? "Test Fleet", over.department ?? null, scope, project, pages, seen]).then(r => r[0].r);
const now = async (id = U) => (await as(db, A, "select public.user_access_list() as r"))[0].r[id];
// what the page does: look, then save
const give = async (scope, project, pages) => { const a = await now(); return save(scope, project, pages, a ? { scope: a.scope, project: a.project, pages: a.pages } : null); };
const log = () => sql(db, "select action, old, new from public.access_audit_log where action <> 'seeded' order by id");

describe("installing", () => {
  it("ends with the 10 rows of the verify, all ok; the same query is 082_verify.sql; no begin or commit", async () => {
    db = await before.clone();
    const out = await db.exec(M);
    expect(out.at(-1).rows).toHaveLength(10); expect(out.at(-1).rows.filter(r => r.ok !== true)).toEqual([]);
    expect((await db.exec(VERIFY)).at(-1).rows).toEqual(out.at(-1).rows);
    for (const f of [M, ROLLBACK, EMERGENCY]) expect(f).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
  });
  it("a failure after any statement leaves nothing behind", async () => {
    db = await before.clone();
    const was = await shape(db), parts = M.split(/(?<=;)\n(?=(?:select|do|create|insert|alter|update|revoke|notify|with|--)\b|--|\n)/);
    // cut only where the file is at the top level: an even number of $$
    const cuts = []; let text = "";
    for (const p of parts) { text += p + "\n"; if ((text.match(/\$\$/g) || []).length % 2 === 0) cuts.push(text); }
    expect(cuts.length).toBeGreaterThan(80);
    for (const c of cuts) { expect(await refused(db.exec(`${c}\nselect 1/0;`))).toMatch(/division by zero/); }
    expect(await shape(db)).toBe(was);
    await db.exec(M);      // and it still installs
  }, 120000);
  it("STOPs before any change when live is not as expected", async () => {
    const cases = [
      ["insert into public.vendors values (default, 'x'); create table public.surprise (id int)", /not in the map: surprise/],
      ["alter table public.vendors disable row level security", /without row level security: vendors/],
      ["create policy open on public.drivers for select to authenticated using (true)", /open to every account: drivers\/open/],
      ["create function public.surprise() returns int language sql as 'select 1'; grant execute on function public.surprise() to authenticated", /not in the map: surprise/],
      [E081, /not the version of 081: private.app_role\(\), public.my_account\(\)/],
      ["insert into public.profiles (id, role) values (gen_random_uuid(), 'custom')", /already has custom access/],
      ["do $x$ begin execute replace(pg_get_functiondef('public.reserve_invoice_sort_orders(integer)'::regprocedure), 'if not private.is_admin() then', 'if  not private.is_admin() then'); end $x$", /not the expected text in: public.reserve_invoice_sort_orders/],
      ["drop function public.da_directory_rules()", /not the expected text in: public.da_directory_rules/],
      [M, /082 is already installed/],
    ];
    for (const [change, message] of cases) {
      db = await before.clone(); await db.exec(change); const was = await shape(db);
      expect(await refused(db.exec(M)), String(message)).toMatch(message); expect(await shape(db)).toBe(was); await db.close();
    }
    db = await liveDb(); expect(await refused(db.exec(M))).toMatch(/081 is not installed/); await db.close();
    // statement by statement instead of one transaction
    db = await before.clone(); const was = await shape(db);
    await db.exec(M.slice(0, M.indexOf("-- ----"))); expect(await refused(db.exec(M.slice(M.indexOf("do $$"))))).toMatch(/not running as one transaction/); expect(await shape(db)).toBe(was);
  }, 60000);
});

describe("undoing", () => {
  it("the rollback puts back exactly what was there, also after the emergency block and with lines about pages in the log", async () => {
    db = await before.clone(); const was = await shape(db);
    await db.exec(M); expect(await shape(db)).not.toBe(was);
    const out = await db.exec(ROLLBACK); expect(out.at(-1).rows.map(r => r.ok)).toEqual([true, true]); expect(await shape(db)).toBe(was);
    await db.exec(M); await db.exec(EMERGENCY); await db.exec(ROLLBACK); expect(await shape(db)).toBe(was);
    expect(await refused(db.exec(ROLLBACK))).toMatch(/082 is not installed/);
    await db.exec(M); await save("all", null, { overview: "view" }, null);
    expect(await refused(db.exec(ROLLBACK))).toMatch(/1 accounts have custom access/);
    await as(db, A, "select public.user_admin_save($1, 'Test Fleet', 'fleet_manager', null, null)", [U]); await db.exec(ROLLBACK);
    expect((await log()).at(0).new).toMatchObject({ pages: { overview: "view" } });      // the history stays
    await as(db, A, "select public.user_admin_save($1, 'New Name', 'fleet_manager', null, null)", [U]);
    expect(await refused(sql(db, "insert into public.access_audit_log (target_id, action, new) values ($1, 'edited', '{\"pages\": {}}')", [U]))).toMatch(/access_audit_fields/);
  });
  it("the emergency block works by itself: old roles as before even when 082's tables are broken, checklists closed; and the runbook's block turns 082 on again", async () => {
    db = await live.clone(); await give("all", null, { fuel_invoices: "view" });
    await sql(db, "insert into public.fuel_invoice_records (data_source, invoice_number, cost, entry_date) values ('PetroApp', 'I1', 10, current_date)");
    const reads = (c) => as(db, c, "select count(*)::int as n from public.fuel_invoice_records").then(r => r[0].n, e => e.message);
    const good = await shape(db);
    expect([await reads(A), await reads(C)]).toEqual([1, 1]);
    await db.exec("alter table public.user_permissions rename to broken");
    expect(await reads(C)).toMatch(/does not exist/);
    const out = await db.exec(EMERGENCY); expect(out.at(-1).rows).toEqual([{ what: "082 is switched off", ok: true }]);
    expect([await reads(A), await reads(C)]).toEqual([1, 0]);
    expect((await as(db, claims("viewer"), "select public.my_account() as a"))[0].a).toEqual({ state: "ok" });
    await db.exec("alter table public.broken rename to user_permissions");
    const blocks = [...RUNBOOK.matchAll(/```sql\n([\s\S]*?)```/g)].map(m => m[1]), bare = (t) => t.split("\n").filter(l => l.trim() && !l.trim().startsWith("--")).join("\n");
    expect(bare(blocks[0])).toBe(bare(EMERGENCY));      // the first block of the runbook is this one
    expect(bare(blocks[1])).toBe(bare(E081));      // then that of 081
    const on = blocks.find(b => b.includes("users_082_saved")); await db.exec(on);
    expect(await shape(db)).toBe(good); expect(await reads(C)).toBe(1);
    // both blocks, then both on again
    await db.exec(EMERGENCY); await db.exec(E081); expect(await reads(A)).toBe(1); await db.exec(on); expect(await shape(db)).toBe(good);
  });
});

describe("saving a checklist", () => {
  beforeEach(async () => { db = await live.clone(); });
  it("switching: the old token is refused at once, the new one opens the ticked page; what goes to the sign-in system has no project", async () => {
    await sql(db, "insert into public.fuel_invoice_records (data_source, invoice_number, cost, entry_date) values ('PetroApp', 'I1', 10, current_date)");
    const n = (c) => as(db, c, "select count(*)::int as n from public.fuel_invoice_records").then(r => r[0].n);
    expect(await n(F)).toBe(1);
    expect(await save("assigned", "ADM", { fuel_invoices: "view" }, null)).toEqual({ role: "custom", project: null, account_status: "active", must_change_password: false });
    expect([await n(F), await n(C)]).toEqual([0, 1]);
    const me = (c) => as(db, c, "select public.my_account() as a").then(r => r[0].a);
    expect(await me(F)).toEqual({ state: "refresh" }); expect(await me(C)).toEqual({ state: "ok", access: { scope: "assigned", project: "ADM", pages: { fuel_invoices: "view" } } });
    expect(await me(claims("viewer"))).toEqual({ state: "ok" });
  });
  it("one line in the log for each save, only with what changed; nothing changed = no line", async () => {
    await give("all", null, { fuel_invoices: "view", overview: "view" }); await give("assigned", "ADM", { fuel_invoices: "edit" }); await give("assigned", "ADM", { fuel_invoices: "edit" });
    const l = await log(); expect(l).toHaveLength(2);
    expect(l[0]).toEqual({ action: "edited", old: { full_name: null, role: "fleet_manager", project_scope: null, pages: { fuel_invoices: "none", overview: "none" } }, new: { full_name: "Test Fleet", role: "custom", project_scope: "all", pages: { fuel_invoices: "view", overview: "view" } } });
    expect(l[1]).toEqual({ action: "edited", old: { project: null, project_scope: "all", pages: { fuel_invoices: "view", overview: "view" } }, new: { project: "ADM", project_scope: "assigned", pages: { fuel_invoices: "edit", overview: "none" } } });
  });
  it("two admins at once: the second save is refused, also when the account was switched meanwhile", async () => {
    await save("all", null, { overview: "view" }, null);
    expect(await refused(save("all", null, { records: "view" }, null))).toBe("USERS_CHANGED_RELOAD");
    const seen = { scope: "all", project: null, pages: { overview: "view" } };
    await save("all", null, { records: "view" }, seen, { by: claims("admin2") });
    expect(await refused(save("all", null, { overview: "edit" }, seen))).toMatch(/USERS_PAGE_INVALID/); expect(await refused(save("all", null, {}, seen))).toBe("USERS_CHANGED_RELOAD");
    expect((await now()).pages).toEqual({ records: "view" });
  });
  it("refuses: not an admin, yourself, a portal account, unknown pages, Edit on a View page, pages a one-project user can't have", async () => {
    for (const who of ["fleet", "viewer", "ADM", "portal1", "nobody"]) {
      expect(await refused(save("all", null, {}, null, { by: claims(who), user: uid(9) })), who).toBe("USERS_ADMIN_ONLY");
      expect(await refused(as(db, claims(who), "select public.user_access_list()"))).toBe("USERS_ADMIN_ONLY"); expect(await refused(as(db, claims(who), "select public.user_access_check_new('n@example.com', 'all', null, '{}')"))).toBe("USERS_ADMIN_ONLY");
    }
    await give("all", null, { fuel_invoices: "edit" }); expect(await refused(save("all", null, {}, null, { by: C, user: uid(9) }))).toBe("USERS_ADMIN_ONLY");
    expect(await refused(save("all", null, {}, null, { user: uid(1) }))).toBe("USERS_NOT_YOURSELF"); expect(await refused(save("all", null, {}, null, { user: uid(10) }))).toBe("USERS_PORTAL_ACCOUNT"); expect(await refused(save("all", null, {}, null, { user: uid(44) }))).toBe("USERS_NOT_FOUND");
    for (const [scope, project, pages, code] of [["all", null, { user_access: "view" }, "USERS_PAGE_INVALID"], ["all", null, { overview: "edit" }, "USERS_PAGE_INVALID"], ["all", null, { records: "delete" }, "USERS_PAGE_INVALID"], ["all", null, { records: null }, "USERS_PAGE_INVALID"], ["all", null, [], "USERS_PAGE_INVALID"],
      ["assigned", "ADM", { oil_changes: "view" }, "USERS_PAGE_NEEDS_ALL_PROJECTS"], ["assigned", "ADM", { automatic_fuel: "view" }, "USERS_PAGE_NEEDS_ALL_PROJECTS"], ["assigned", null, {}, "USERS_PROJECT_REQUIRED"], [null, null, {}, "USERS_PROJECT_REQUIRED"], ["assigned", "XYZ", {}, "USERS_PROJECT_INVALID"]])
      expect(await refused(give(scope, project, Array.isArray(pages) ? "[]" : pages)), JSON.stringify([scope, project, pages])).toBe(code);
    await give("assigned", "FDP", { automatic_fuel: "edit" });
    expect(await refused(save("all", null, {}, null, { user: uid(9), name: " " }))).toBe("USERS_NAME_REQUIRED"); expect(await refused(save("all", null, {}, null, { user: uid(9), department: "x" }))).toBe("USERS_DEPARTMENT_INVALID");
  });
  it("a new account; the last admin stays; every page can be ticked at once", async () => {
    const id = uid(30), all = Object.fromEntries(MODULES.map(m => [m[0], m[2] ? "edit" : "view"]));
    await as(db, A, "select public.user_access_check_new('new@example.com', 'all', null, $1)", [all]); expect(await refused(as(db, A, "select public.user_access_check_new('VIEWER@example.com', 'all', null, '{}')"))).toBe("USERS_EMAIL_USED");
    await sql(db, "insert into auth.users (id, email) values ($1, 'new@example.com')", [id]);
    expect(await save("all", null, all, null, { user: id, name: "New" })).toMatchObject({ role: "custom", must_change_password: true });
    expect((await log()).at(-1)).toMatchObject({ action: "created", old: null, new: { role: "custom", pages: { overview: "view", fuel_invoices: "edit" } } });
    await save("all", null, {}, null, { user: uid(2), name: "Second" });      // one admin is left
    expect((await as(db, A, "select public.user_access_list() as r"))[0].r[uid(2)].old_role).toBeNull();
    await sql(db, "update public.profiles set must_change_password = false where id = $1", [id]);
    expect(await refused(sql(db, "update public.profiles set role = 'custom', project_scope = 'all' where id = $1", [uid(1)]))).toBe("USERS_LAST_ADMIN");
  });
  it("back to the old role with its project, or to admin; the ticks go and stay in the log; no other old role", async () => {
    const S = uid(ACCOUNTS.JDL[0]), to = (role, project = null) => as(db, A, "select public.user_admin_save($1, 'J', $2, $3, null) as r", [S, role, project]).then(r => r[0].r);
    await save("all", null, { records: "edit" }, null, { user: S, name: "J" });
    expect((await as(db, A, "select public.user_access_list() as r"))[0].r[S]).toMatchObject({ old_role: "project_supervisor", old_project: "JDL" });
    expect(await refused(to("viewer"))).toBe("USERS_ROLE_INVALID");
    expect(await to("project_supervisor", "JDL")).toMatchObject({ role: "project_supervisor", project: "JDL" });
    expect((await log()).at(-1)).toMatchObject({ old: { role: "custom", pages: { records: "edit" } }, new: { role: "project_supervisor", project: "JDL", pages: { records: "none" } } });
    expect(await sql(db, "select count(*)::int as n from public.user_permissions")).toEqual([{ n: 0 }]);
    await save("all", null, { records: "edit" }, null, { user: S, name: "J" }); expect(await to("admin")).toMatchObject({ role: "admin", project: null }); expect(await refused(to("project_supervisor", "JDL"))).toBe("USERS_ROLE_INVALID");
  });
  it("the page that is on live now: it edits the name of a checklist account and leaves its access alone", async () => {
    await give("assigned", "ADM", { records: "edit" });
    expect(await as(db, A, "select public.user_admin_save($1, 'Renamed', 'custom', null, 'fleet') as r", [U])).toEqual([{ r: { role: "custom", project: null, account_status: "active", must_change_password: false } }]);
    expect(await now()).toEqual({ scope: "assigned", project: "ADM", pages: { records: "edit" }, old_role: "fleet_manager", old_project: null });
    expect((await log()).at(-1)).toEqual({ action: "edited", old: { full_name: "Test Fleet", department: null }, new: { full_name: "Renamed", department: "fleet" } });
    expect(await refused(as(db, A, "select public.user_admin_save($1, 'V', 'custom', null, null)", [uid(9)]))).toBe("USERS_ROLE_INVALID");
    expect((await as(db, A, "select id, role, state from public.user_admin_list()")).find(r => r.id === U)).toMatchObject({ role: "custom" });
  });
});

describe("real situations", () => {
  beforeEach(async () => {
    db = await live.clone();
    await db.exec(`insert into public.drivers (identity_number, full_name, project, assigned_vehicle_plate) values ('1001', 'D ONE', 'FDP', 'V1'), ('1002', 'D TWO', 'ADM', 'V2');
      insert into public.vehicles (vehicle_plate, model) values ('V1', 'M'), ('V2', 'M'); insert into public.stations (station_name) values ('S1');
      insert into public.shift_entries (identity_number, shift_date, vehicle_plate, odo_reading) values ('1001', current_date, 'V1', 100), ('1002', current_date, 'V2', 200);
      insert into public.driver_attendance (identity_number, project, attendance_date, status) values ('1001', 'FDP', current_date, 'P'), ('1002', 'ADM', current_date, 'P');
      insert into public.reinforcement_requests (identity_number, amount) values ('1001', 5), ('1002', 6);
      insert into public.fuel_invoice_records (data_source, invoice_number, cost, status, deduction_code, entry_date, branch) values ('PetroApp', 'I1', 10, 'Being Processed', null, current_date, 'FDP'), ('PetroApp', 'I2', 10, 'Added', 'C1', current_date, 'FDP'), ('PetroApp', 'I4', 10, 'Being Processed', 'C9', current_date, 'FDP');`);
  });
  const c = (s, p) => as(db, C, s, p), no = (s) => refused(c(s)), count = async (t) => (await c(`select count(*)::int as n from public.${t}`))[0].n;
  it("nothing ticked: no data at all; a tick applies on the next request with the same token; so does removing it", async () => {
    await give("all", null, {}); for (const t of ["vehicles", "stations", "drivers", "shift_entries", "fuel_invoice_records"]) expect(await count(t), t).toBe(0);
    await give("all", null, { fuel_invoices: "view" }); expect(await count("fuel_invoice_records")).toBe(3); expect(await count("drivers")).toBe(0);
    await give("all", null, {}); expect(await count("fuel_invoice_records")).toBe(0);
  });
  it("invoices: Edit changes and settles open ones, adds, never touches a settled one, never deletes; View changes nothing", async () => {
    const change = (s) => c(`${s} returning invoice_number`).then(r => r.map(x => x.invoice_number));
    await give("all", null, { fuel_invoices: "view" }); expect(await change("update public.fuel_invoice_records set remarks = 'x'")).toEqual([]);
    await give("all", null, { fuel_invoices: "edit" }); expect(await change("update public.fuel_invoice_records set remarks = 'x'")).toEqual(["I1"]);
    expect(await change("insert into public.fuel_invoice_records (data_source, invoice_number, cost, entry_date) values ('Futurehub', 'I3', 5, current_date)")).toEqual(["I3"]);
    expect(await change("update public.fuel_invoice_records set status = 'Added', deduction_code = 'C2' where invoice_number = 'I1'")).toEqual(["I1"]); expect(await change("update public.fuel_invoice_records set status = 'Being Processed' where invoice_number = 'I1'")).toEqual([]);
    expect(await change("delete from public.fuel_invoice_records")).toEqual([]);
  });
  it("one project: its own drivers, shifts, requests and attendance; all vehicles and invoices; no driver moved, stopped or marked elsewhere", async () => {
    await give("assigned", "ADM", { records: "edit", attendance: "edit", drivers: "edit", fuel_requests: "edit", fleet: "view", usage_report: "view" });
    for (const [t, n] of [["drivers", 1], ["shift_entries", 1], ["reinforcement_requests", 1], ["driver_attendance", 1], ["vehicles", 2], ["fuel_invoice_records", 3]]) expect(await count(t), t).toBe(n);
    expect(await c("update public.shift_entries set notes = 'x' returning identity_number")).toEqual([{ identity_number: "1002" }]);
    const mark = (nid, project) => `insert into public.driver_attendance (identity_number, project, attendance_date, status) values ('${nid}', '${project}', current_date - 1, 'P')`;
    expect(await no(mark("1001", "ADM"))).toMatch(/row-level security/); expect(await no(mark("1002", "FDP"))).toMatch(/row-level security/);
    expect(await no(`${mark("1002", "ADM")} on conflict (identity_number, attendance_date) do update set status = 'A'`)).toBe("ALLOWED");
    expect(await no("update public.drivers set project = 'FDP' where identity_number = '1002'")).toMatch(/row-level security/); expect(await no("insert into public.drivers (identity_number, project) values ('1003', 'FDP')")).toMatch(/row-level security/);
    const code = (await sql(db, "select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.drivers'::regclass and conname like '%reason%'"))[0].d.match(/'(\w+)'/)[1];
    const stop = (nid) => `select public.set_active_status('driver', '${nid}', false, null, current_date, '${code}', 'left for a made-up reason')`;
    expect(await no(stop("1001"))).toMatch(/NOT_ALLOWED/); expect(await no("update public.drivers set is_active = false where identity_number = '1002'")).toMatch(/set_active_status/); expect(await no("select public.set_active_status('vehicle', 'V1', false, 'a reason long enough')")).toMatch(/NOT_ALLOWED/);
    expect(await no(stop("1002"))).toBe("ALLOWED"); expect(await sql(db, "select count(*)::int as n from public.admin_notifications")).toEqual([{ n: 1 }]);      // the admins' bell
    expect(await no("select * from public.driver_activity_after('1002', current_date)")).toBe("ALLOWED"); expect(await no("select * from public.driver_activity_after('1001', current_date)")).toMatch(/NOT_ALLOWED|42501|not allowed|FORBIDDEN|ADMIN/i);
  });
  it("fuel requests: approves a waiting one, not a decided one", async () => {
    await db.exec("update public.reinforcement_requests set status = 'approved' where identity_number = '1001'"); await give("all", null, { fuel_requests: "edit" });
    expect(await c("update public.reinforcement_requests set status = 'approved', reviewed_by = 'x' returning identity_number")).toEqual([{ identity_number: "1002" }]); expect(await c("update public.reinforcement_requests set status = 'pending' returning 1")).toEqual([]);
  });
  it("oil changes: the two intervals of a vehicle and nothing else on it; the lists and a new change work", async () => {
    await give("all", null, { oil_changes: "edit" });
    expect(await c("update public.vehicles set oil_interval_km = 5000 where vehicle_plate = 'V1' returning vehicle_plate")).toHaveLength(1); expect(await no("update public.vehicles set model = 'Z' where vehicle_plate = 'V1'")).toBe("NOT_ALLOWED");
    expect(await no("select * from public.oil_fleet_status()")).toBe("ALLOWED"); expect(await no("insert into public.oil_changes (vehicle_plate, change_date, change_odo, change_interval_km) values ('V1', current_date, 90, 5000)")).toBe("ALLOWED");
    await give("all", null, { fleet: "edit" }); expect(await no("update public.vehicles set model = 'Z' where vehicle_plate = 'V1'")).toBe("ALLOWED");
  });
  it("PetroApp Wallet: Edit works through its functions and the trigger; voiding is for administrators; View changes nothing", async () => {
    await give("all", null, { petroapp_wallet: "edit" });
    const add = (type, amount, ref) => c("select public.petroapp_wallet_add_entry($1, $2, current_date, $3, null, null, null) as id", [type, amount, ref]);
    await add("opening_balance", 100, null); const id = (await add("recharge", 50, "R1"))[0].id;
    expect(await no(`select public.petroapp_wallet_edit_recharge('${id}', '{"amount": 60}', 'typed wrong amount')`)).toBe("ALLOWED"); expect(await no("update public.petroapp_wallet_entries set amount = 1")).toMatch(/permission|row-level|ALLOWED/); expect((await sql(db, "select amount::int as a from public.petroapp_wallet_entries where id = $1", [id]))[0].a).toBe(60);
    for (const s of ["petroapp_wallet_save_check(100, null)", "petroapp_set_branch_project('FDP', 'FDP')", "petroapp_wallet_statement()"]) expect(await no(`select public.${s}`), s).toBe("ALLOWED");
    expect(await no("select public.petroapp_service_invoice_void(gen_random_uuid(), 'made up reason here')")).toMatch(/ADMIN_ONLY/);
    await give("all", null, { petroapp_wallet: "view" }); expect(await refused(add("recharge", 5, "R2"))).toMatch(/ADMIN_ONLY/); expect(await no("select public.petroapp_wallet_statement()")).toBe("ALLOWED");
  });
  it("DA Directory, settlements, supervisors' accounts, and the hidden old wallet", async () => {
    await give("all", null, { da_directory: "edit" }); expect(await no("select public.da_directory_save('1000000009', 'MADE UP NAME', null, 'add', null)")).toBe("ALLOWED");
    await give("all", null, { supervisor_settlements: "view" }); expect(await no("select * from public.supervisor_admin_review(null)")).toBe("ALLOWED"); expect(await no("select public.supervisor_admin_approve(gen_random_uuid(), 1)")).toMatch(/ADMIN/);
    await give("all", null, { supervisor_settlements: "edit" }); expect(await no("select public.supervisor_admin_approve(gen_random_uuid(), 1)")).toMatch(/SETTLEMENT_NOT_FOUND/);
    for (const s of ["supervisor_admin_save(null, 'X', '2000000001')", "supervisor_admin_set_active(gen_random_uuid(), false)", "supervisor_admin_move_card(1, gen_random_uuid(), current_date)", "supervisor_admin_link_account(gen_random_uuid(), gen_random_uuid())", "supervisor_admin_mark_reset(gen_random_uuid())"]) expect(await no(`select public.${s}`), s).toMatch(/ADMIN/);
    await give("all", null, Object.fromEntries(MODULES.map(m => [m[0], m[2] ? "edit" : "view"])));
    const cat = (await sql(db, "select code from public.wallet_categories order by sort limit 2")).map(r => r.code); await db.exec("insert into public.wallet_accounts (category_id, code, name) select id, 'x' || sort, 'x' from public.wallet_categories limit 2");
    const ac = (await sql(db, "select code from public.wallet_accounts order by code limit 2")).map(r => r.code), why = "'made up reason'";
    for (const s of [`wallet_top_up(current_date, '${ac[0]}', 5, ${why})`, `wallet_transfer('${ac[0]}', '${ac[1]}', 5, ${why})`, `wallet_reverse_invoice(gen_random_uuid(), 'full_refund', ${why})`, `wallet_set_company_budget(current_date, 5, ${why})`, `wallet_allocate_category(current_date, '${cat[0]}', 5, ${why})`, `wallet_reallocate(current_date, '${cat[0]}', '${cat[1]}', 5, ${why})`, `wallet_set_account_allocation(current_date, '${ac[0]}', 5, ${why})`])
      expect(await no(`select public.${s}`), s).toMatch(/ADMIN/);
  });
  it("a stop, a temporary password and an ended session close a checklist account at once", async () => {
    await give("all", null, { fuel_invoices: "edit", fleet: "edit" }); expect(await count("vehicles")).toBe(2);
    for (const [bad, good] of [["account_status = 'suspended'", "account_status = 'active'"], ["must_change_password = true", "must_change_password = false"], ["sessions_valid_from = now() + interval '1 minute'", "sessions_valid_from = null"]]) {
      await sql(db, `update public.profiles set ${bad} where id = $1`, [U]); expect([await count("vehicles"), await count("fuel_invoice_records")], bad).toEqual([0, 0]); await sql(db, `update public.profiles set ${good} where id = $1`, [U]);
    }
    expect(await count("vehicles")).toBe(2);
  });
});

it("no real email, no password, no key in the files of 082", () => {
  for (const f of ["../migrations/082_user_access.sql", "../migrations/082_rollback.sql", "../migrations/082_emergency.sql", "../migrations/082_verify.sql", "../migrations/082_RUNBOOK.md", "./users-082.test.js", "./users-082-access.test.js", "./access-map.js", "./access-matrix.js"]) {
    const text = read(f); expect((text.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) || []).filter(e => !/@example\.com$/i.test(e)), f).toEqual([]); expect(text, f).not.toMatch(/eyJ[\w-]{20}|sb_(?=secret_)/);
  }
});
