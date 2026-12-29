// The Users page (081) on a database like live on 29 Dec: the real migrations in live's order, and
// the same mix of accounts.  Every person, email and NID here is made up.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCOUNTS, as, claims, liveDb, read, refused, shape, sql, uid } from "./live-db.js";

const M081 = read("../migrations/081_users.sql"), VERIFY = read("../migrations/081_verify.sql");
const ROLLBACK = read("../migrations/081_rollback.sql"), EMERGENCY = read("../migrations/081_emergency.sql");
// statements of a file: ; outside quotes, $$ bodies and comments
function statements(text) {
  const out = []; let from = 0, i = 0;
  while (i < text.length) {
    if (text.startsWith("--", i)) { const e = text.indexOf("\n", i); i = e < 0 ? text.length : e; } else if (text[i] === "'") i = text.indexOf("'", i + 1) + 1;
    else if (text.startsWith("$$", i)) i = text.indexOf("$$", i + 2) + 2; else if (text[i] === ";") { i += 1; out.push(text.slice(from, i)); from = i; } else i += 1;
  }
  return out;
}

let live, after, db;
beforeAll(async () => { live = await liveDb(); after = await live.clone(); await after.exec(M081); }, 60000);

describe("installing", () => {
  it("one paste: no begin or commit, and the last answer is the 10 rows, all ok", async () => {
    expect(M081.replace(/--.*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "")).not.toMatch(/\b(begin|commit|rollback|concurrently|vacuum)\b/i);
    db = await live.clone();
    const last = (await db.exec(M081)).at(-1).rows;
    expect(last.map(r => [r.n, r.ok])).toEqual(Array.from({ length: 10 }, (_, i) => [i + 1, true]));
    expect(last[0].info).toBe("9 accounts"); expect(last[1].info).toBe("0 refused"); expect(last[2].info).toBe("2 portal accounts"); expect(last[3].info).toBe("2");
    expect((await db.exec(VERIFY)).at(-1).rows).toEqual(last);
    expect(M081.endsWith(VERIFY.slice(VERIFY.indexOf("with acc")))).toBe(true);
    await db.close();
  });
  it("an error after any statement leaves nothing behind", async () => {
    db = await live.clone();
    const parts = statements(M081), before = await shape(db);
    expect(parts.length).toBeGreaterThan(40);
    for (let i = 0; i < parts.length; i++) {
      const message = await refused(db.exec([...parts.slice(0, i + 1), "\nselect 1 / 0;", ...parts.slice(i + 1)].join("")));
      expect(message, parts[i].slice(-200)).toBe("division by zero");
      if (await shape(db) !== before) throw new Error(`something stayed after statement ${i + 1}: ${parts[i].slice(0, 200)}`);
    }
    await db.exec(M081);      // and it still installs
    await db.close();
  }, 120000);
  it("STOPs before any change when the editor does not run it as one transaction", async () => {
    db = await live.clone();
    const before = await shape(db), parts = statements(M081);
    await db.exec(parts[0]);
    expect(await refused(db.exec(parts[1]))).toMatch(/^STOP: this file is not running as one transaction/);
    expect(await shape(db)).toBe(before);
    await db.close();
  });
  it("STOPs, changing nothing, when the database is not as expected", async () => {
    for (const [change, message] of [
      [M081, "STOP: 081 is already installed"],
      ["create table public.profiles (id uuid)", "STOP: 081 is already installed, or its tables exist (profiles)"],
      ["create or replace function private.app_role() returns text language sql stable as $$ select 'admin' $$", "STOP: private.app_role() is not the version"],
      [`update auth.users set raw_app_meta_data = raw_app_meta_data || '{"project": "SHC"}' where id = '${uid(8)}'`, "STOP: an account has a project outside the list: SHC"],
      [`update auth.users set raw_app_meta_data = raw_app_meta_data - 'project' where id = '${uid(8)}'`, "STOP: a project supervisor has no project"],
      [`update auth.users set banned_until = now() + interval '1 day' where id in ('${uid(1)}', '${uid(2)}')`, "STOP: there is no active admin"],
      ["create policy x on public.drivers for select to authenticated using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')", "STOP: something besides app_role"],
    ]) {
      db = await live.clone(); await db.exec(change);
      const before = await shape(db);
      expect(await refused(db.exec(M081))).toContain(message);
      expect(await shape(db)).toBe(before);
      await db.close();
    }
  }, 60000);
  it("copies role and project only, and no portal account", async () => {
    const rows = await sql(after, "select id, full_name, role, project, account_status, must_change_password, sessions_valid_from from public.profiles order by id");
    expect(rows.map(r => [r.id, r.role, r.project])).toEqual(Object.values(ACCOUNTS).filter(a => a[1] !== "portal_supervisor").map(([n, role, project]) => [uid(n), role, project ?? null]));
    for (const r of rows) expect(r).toMatchObject({ full_name: null, account_status: "active", must_change_password: false, sessions_valid_from: null });
  });
});

describe("emergency and rollback", () => {
  it("the emergency block works by itself: lock-out, a database error, or tables gone", async () => {
    for (const broken of ["update public.profiles set sessions_valid_from = now()", "alter table public.profiles rename to profiles_x", "alter table public.profiles drop column role cascade",
      "create or replace function private.account_gate(p_user uuid, p_role text, p_project text, p_session text) returns text language plpgsql as $$ begin raise exception 'broken'; end $$; update public.profiles set must_change_password = true"]) {
      db = await after.clone(); await db.exec("insert into public.vehicles (vehicle_plate) values ('T 1')"); await db.exec(broken);
      const look = () => as(db, claims("admin1"), "select private.is_admin() as admin, (select count(*)::int from public.vehicles) as v, public.my_account() as a").catch(e => e.message);
      expect(await look()).not.toEqual([{ admin: true, v: 1, a: { state: "ok" } }]);
      expect((await db.exec(EMERGENCY)).at(-1).rows).toEqual([{ what: "app_role is the old version again", ok: true }]);
      expect(await look()).toEqual([{ admin: true, v: 1, a: { state: "ok" } }]);
      expect(await as(db, claims("ADM"), "select private.is_admin() as admin, private.app_role() as r")).toEqual([{ admin: false, r: "project_supervisor" }]);
      await db.close();
    }
  }, 60000);
  it("the emergency block runs without 081 too, and adds nothing", async () => {
    db = await live.clone(); const before = await shape(db);
    await db.exec(EMERGENCY); expect(await shape(db)).toBe(before); await db.close();
  });
  it("081 can be turned on again after an emergency", async () => {
    db = await after.clone(); const before = await shape(db);
    await db.exec(EMERGENCY); expect(await shape(db)).not.toBe(before);
    const again = /```sql\n(do \$\$[^`]*users_081_saved[\s\S]*?)```/.exec(read("../migrations/081_RUNBOOK.md"))[1];
    await db.exec(again); expect(await shape(db)).toBe(before); await db.close();
  });
  it("the emergency block at the top of the runbook is the file, word for word", () => {
    const body = (t) => t.replace(/^--.*\n/gm, "").trim();
    expect(body(/```sql\n([\s\S]*?)```/.exec(read("../migrations/081_RUNBOOK.md"))[1])).toBe(body(EMERGENCY));
  });
  it("the rollback puts back exactly what was there, and 081 installs again", async () => {
    db = await live.clone(); const before = await shape(db);
    await db.exec(M081);
    const last = (await db.exec(ROLLBACK)).at(-1).rows;
    expect(last.map(r => r.ok)).toEqual([true, true]); expect(await shape(db)).toBe(before);
    expect((await db.exec(M081)).at(-1).rows.every(r => r.ok)).toBe(true); await db.close();
  });
  it("the rollback STOPs, changing nothing", async () => {
    for (const [change, message] of [
      [`update public.profiles set must_change_password = true where id = '${uid(9)}'`, "temporary password"],
      [`update public.profiles set account_status = 'suspended' where id = '${uid(9)}'`, "Not finished"],
      [`update public.profiles set role = 'viewer' where id = '${uid(2)}'`, "Not finished"],
      [`insert into public.access_audit_log (target_id, action) values ('${uid(9)}', 'password_reset')`, "the change log has entries"],
      ["create table public.modules (id int)", "082 is installed"],
    ]) {
      db = await after.clone(); await db.exec(change); const before = await shape(db);
      expect(await refused(db.exec(ROLLBACK))).toContain(message); expect(await shape(db)).toBe(before); await db.close();
    }
    db = await live.clone(); expect(await refused(db.exec(ROLLBACK))).toContain("STOP: 081 is not installed"); await db.close();
  }, 60000);
  it("the rollback runs from the emergency state, and with the log exported", async () => {
    db = await live.clone(); const before = await shape(db);
    await db.exec(M081); await db.exec(EMERGENCY); await sql(db, "insert into public.access_audit_log (target_id, action) values ($1, 'password_reset')", [uid(9)]);
    await db.exec(ROLLBACK.replace("  if exists (select 1 from public.access_audit_log", "  -- if exists (select 1 from public.access_audit_log"));
    expect(await shape(db)).toBe(before); await db.close();
  });
});

describe("the rules", () => {
  const A = claims("admin1"), B = claims("admin2");
  const save = (c, who, name, role, project = null, dep = null) => as(db, c, "select public.user_admin_save($1, $2, $3, $4, $5) as r", [who, name, role, project, dep]).then(r => r[0].r);
  const active = (c, who, on) => as(db, c, "select public.user_admin_set_active($1, $2) as r", [who, on]).then(r => r[0].r);
  const reset = (c, who, again = false) => as(db, c, "select public.user_admin_mark_reset($1, $2)", [who, again]);
  const state = async (c) => (await as(db, c, "select public.my_account() as a, private.app_role() as r"))[0];
  const list = async (c = A) => as(db, c, "select * from public.user_admin_list()");
  const log = async () => sql(db, "select action, actor_email as by, old, new from public.access_audit_log where action <> 'seeded' order by id");
  const session = (id, user, at = "now()") => sql(db, `insert into auth.sessions values ($1, $2, ${at})`, [id, user]);
  beforeEach(async () => { db = await after.clone(); });
  afterEach(() => db.close());

  it("only an active admin; the others and signed-out get nothing", async () => {
    const calls = ["user_admin_list()", "user_admin_log()", `user_admin_check_new('n@example.com', 'admin', null)`, `user_admin_save('${uid(9)}', 'x', 'admin', null, null)`,
      `user_admin_set_active('${uid(9)}', false)`, `user_admin_mark_reset('${uid(9)}')`, `user_admin_read('${uid(9)}')`];
    for (const who of ["fleet", "ADM", "FDP", "JDL", "LMS", "MGF", "viewer", "portal1", "nobody"]) for (const c of calls) expect(await refused(as(db, claims(who), `select public.${c}`)), `${who} ${c}`).toBe("USERS_ADMIN_ONLY");
    for (const c of [...calls, "my_account()"]) expect(await refused(as(db, null, `select public.${c}`, [], "anon"))).toMatch(/permission denied/);
    for (const c of [`user_password_begin('${uid(9)}')`, `user_password_changed('${uid(9)}', null)`]) for (const who of ["admin1", "viewer"]) expect(await refused(as(db, claims(who), `select public.${c}`))).toMatch(/permission denied/);
    // an admin added by hand in Supabase has no row: refused until another admin finishes the account
    expect(await refused(as(db, claims("x", { sub: uid(30), app_metadata: { role: "admin" } }), "select public.user_admin_list()"))).toBe("USERS_ADMIN_ONLY");
  });
  it("the list: never a portal account, and the four states", async () => {
    await sql(db, "insert into auth.users (id, email) values ($1, 'half@example.com')", [uid(30)]);
    await active(A, uid(9), false); await sql(db, "update auth.users set banned_until = now() + interval '100 years' where id = $1", [uid(9)]);
    await reset(A, uid(3)); await active(A, uid(4), false);
    const rows = await list(), by = Object.fromEntries(rows.map(r => [r.email, r]));
    expect(rows).toHaveLength(10); expect(Object.keys(by).filter(e => e.startsWith("portal"))).toEqual([]);
    expect(by["viewer@example.com"].state).toBe("stopped"); expect(by["fleet@example.com"].state).toBe("first"); expect(by["fdp@example.com"]).toMatchObject({ state: "active", project: "FDP", is_me: false });
    expect(by["adm@example.com"].state).toBe("unfinished");      // stopped here, not banned yet
    expect(by["half@example.com"]).toMatchObject({ state: "unfinished", registered: false, role: null }); expect(by["admin1@example.com"].is_me).toBe(true);
  });
  it("nobody changes himself, a portal account or an unknown one", async () => {
    for (const [who, message] of [[uid(1), "USERS_NOT_YOURSELF"], [uid(10), "USERS_PORTAL_ACCOUNT"], [uid(77), "USERS_NOT_FOUND"]]) {
      expect(await refused(save(A, who, "x", "admin"))).toBe(message); expect(await refused(active(A, who, false))).toBe(message); expect(await refused(reset(A, who))).toBe(message);
    }
  });
  it("roles: admin for everybody, an old role only where it is, custom not yet", async () => {
    for (const [who, role, project, message] of [[uid(9), "fleet_manager", null, "USERS_ROLE_INVALID"], [uid(9), "custom", null, "USERS_ROLE_INVALID"], [uid(9), "portal_supervisor", null, "USERS_ROLE_INVALID"], [uid(9), null, null, "USERS_ROLE_INVALID"],
      [uid(4), "project_supervisor", "", "USERS_PROJECT_REQUIRED"], [uid(4), "project_supervisor", "SHC", "USERS_PROJECT_INVALID"]]) expect(await refused(save(A, who, "x", role, project))).toBe(message);
    expect(await refused(save(A, uid(9), "  ", "viewer"))).toBe("USERS_NAME_REQUIRED"); expect(await refused(save(A, uid(9), "x".repeat(121), "viewer"))).toBe("USERS_NAME_INVALID");
    expect(await refused(save(A, uid(9), "x", "viewer", null, "nope"))).toBe("USERS_DEPARTMENT_INVALID");
    expect(await save(A, uid(4), " Test P ", "project_supervisor", "FDP", "finance")).toEqual({ role: "project_supervisor", project: "FDP", account_status: "active", must_change_password: false });
    expect((await log())[0]).toEqual({ action: "edited", by: "admin1@example.com", old: { full_name: null, project: "ADM", department: null }, new: { full_name: "Test P", project: "FDP", department: "finance" } });
    await save(A, uid(4), "Test P", "project_supervisor", "FDP", "finance"); expect(await log()).toHaveLength(1);      // nothing changed, nothing logged
    expect(await save(A, uid(4), "Test P", "admin")).toMatchObject({ role: "admin", project: null });
  });
  it("a new account: email, role, and it must change its password", async () => {
    for (const [e, m] of [["VIEWER@example.com", "USERS_EMAIL_USED"], ["portal1@example.com", "USERS_EMAIL_USED"], ["no-at", "USERS_EMAIL_INVALID"], [null, "USERS_EMAIL_INVALID"]]) expect(await refused(as(db, A, "select public.user_admin_check_new($1, 'admin', null)", [e]))).toBe(m);
    for (const role of ["viewer", "fleet_manager", "project_supervisor", "custom"]) expect(await refused(as(db, A, "select public.user_admin_check_new('n@example.com', $1, 'FDP')", [role]))).toBe("USERS_ROLE_INVALID");
    await sql(db, "insert into auth.users (id, email) values ($1, 'new@example.com')", [uid(30)]);
    expect(await save(A, uid(30), "Test New", "admin")).toMatchObject({ must_change_password: true });
    expect((await log())[0]).toMatchObject({ action: "created", old: null, new: { full_name: "Test New", role: "admin" } });
    // one that was given its role by hand keeps its password and its old role
    await sql(db, `insert into auth.users (id, email, raw_app_meta_data) values ($1, 'hand@example.com', '{"role": "viewer"}')`, [uid(31)]);
    expect(await save(A, uid(31), "Test Hand", "viewer")).toMatchObject({ must_change_password: false, role: "viewer" });
  });
  it("a new role or project closes the old token at once; the new token opens", async () => {
    await save(A, uid(4), "P", "project_supervisor", "FDP");
    expect(await state(claims("ADM"))).toEqual({ a: { state: "refresh" }, r: "" });
    expect(await state(claims("ADM", { app_metadata: { role: "project_supervisor", project: "FDP" } }))).toEqual({ a: { state: "ok" }, r: "project_supervisor" });
  });
  it("two admins: the first demotes the second, whose old token can do nothing", async () => {
    await sql(db, "update public.profiles set role = 'viewer' where id = $1", [uid(2)]);
    expect(await state(B)).toEqual({ a: { state: "refresh" }, r: "" });
    expect(await refused(active(B, uid(1), false))).toBe("USERS_ADMIN_ONLY"); expect(await refused(as(db, B, "select public.supervisor_admin_save(null, 'x', '2000000001')"))).toBe("SUP_PORTAL_ADMIN_ONLY");
  });
  it("one admin who can sign in stays, even for SQL typed by hand", async () => {
    await active(A, uid(2), false);
    for (const s of ["role = 'viewer'", "account_status = 'suspended'"]) expect(await refused(sql(db, `update public.profiles set ${s} where id = $1`, [uid(1)]))).toBe("USERS_LAST_ADMIN");
    await active(A, uid(2), true); await reset(A, uid(2));
    expect(await refused(sql(db, "update public.profiles set role = 'viewer' where id = $1", [uid(1)]))).toBe("USERS_LAST_ADMIN");      // the other one has a temporary password
    await sql(db, "update public.profiles set must_change_password = false where id = $1", [uid(2)]); await sql(db, "delete from auth.users where id = $1", [uid(2)]);
    expect(await refused(sql(db, "update public.profiles set role = 'viewer' where id = $1", [uid(1)]))).toBe("USERS_LAST_ADMIN");      // the other one is not there any more
    expect(await refused(sql(db, "delete from public.profiles where id = $1", [uid(9)]))).toBe("USERS_NEVER_DELETED");
  });
  it("stop and reactivate: at once, and the old session stays closed", async () => {
    await session(uid(59), uid(9), "now() - interval '1 hour'");
    expect((await state(claims("viewer"))).r).toBe("viewer");
    await active(A, uid(9), false); expect(await state(claims("viewer"))).toEqual({ a: { state: "stopped" }, r: "" });
    expect(await refused(reset(A, uid(9)))).toBe("USERS_STOPPED");
    await active(A, uid(9), true); expect(await state(claims("viewer"))).toEqual({ a: { state: "signed_out" }, r: "" });
    await session(uid(70), uid(9)); expect((await state(claims("viewer", { session_id: uid(70) }))).r).toBe("viewer");
    await session(uid(71), uid(3)); expect((await state(claims("viewer", { session_id: uid(71) }))).a.state).toBe("signed_out");      // somebody else's session
    await active(A, uid(9), true); expect((await log()).map(l => l.action)).toEqual(["stopped", "reactivated"]);      // no second line for no change
  });
  it("a temporary password opens nothing until it is changed; an admin's newer reset wins", async () => {
    const begin = async () => (await as(db, {}, "select public.user_password_begin($1) as at", [uid(9)], "service_role"))[0].at, done = async (at) => (await as(db, {}, "select public.user_password_changed($1, $2) as ok", [uid(9), at], "service_role"))[0].ok;
    await sql(db, "insert into public.vehicles (vehicle_plate) values ('T 1')");
    await reset(A, uid(9)); await session(uid(70), uid(9)); const c = claims("viewer", { session_id: uid(70) });
    expect(await state(c)).toEqual({ a: { state: "change_password" }, r: "" }); expect(await as(db, c, "select * from public.vehicles")).toEqual([]);
    expect(await refused(as(db, c, "update public.profiles set must_change_password = false"))).toMatch(/permission denied/);
    const at = await begin(); await reset(A, uid(9), true); expect(await done(at)).toBe(false); expect((await state(c)).a.state).toBe("change_password");
    expect(await done((await sql(db, "select password_reset_at::text as at from public.profiles where id = $1", [uid(9)]))[0].at)).toBe(true); expect((await state(c)).r).toBe("viewer");
    expect((await log()).map(l => [l.action, l.by, l.old, l.new])).toEqual([["password_reset", "admin1@example.com", null, null], ["password_changed", "viewer@example.com", null, null]]);
  });
  it("the log takes five fields, and nobody changes it", async () => {
    for (const k of ["password", "temporary_password", "email"]) expect(await refused(sql(db, "insert into public.access_audit_log (target_id, action, new) values ($1, 'edited', $2)", [uid(9), { [k]: "x" }]))).toMatch(/access_audit_fields/);
    for (const s of ["update public.access_audit_log set old = null", "delete from public.access_audit_log", "truncate public.access_audit_log"]) expect(await refused(sql(db, s))).toBe("USERS_APPEND_ONLY");
  });
  it("changing a department leaves the project somebody carries", async () => {
    await sql(db, `update auth.users set raw_app_meta_data = raw_app_meta_data || '{"project": "FDP"}' where id = $1`, [uid(3)]); await sql(db, "update public.profiles set project = 'FDP' where id = $1", [uid(3)]);
    expect(await save(A, uid(3), "F", "fleet_manager", null, "fleet")).toMatchObject({ project: "FDP" });
  });
});

describe("the files", () => {
  it("no real email, no password, no key", () => {
    for (const f of ["../migrations/081_users.sql", "../migrations/081_rollback.sql", "../migrations/081_emergency.sql", "../migrations/081_verify.sql", "../migrations/081_RUNBOOK.md", "../functions/dashboard-users/handler.js",
      "../functions/dashboard-password/handler.js", "../functions/_shared/users.js", "./users-081.test.js", "./users-functions.test.js", "./live-db.js", "./access-probe.js"]) {
      const text = read(f);
      expect((text.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) || []).filter(e => !/@example\.com$|@2\.\d/i.test(e)), f).toEqual([]); expect(text, f).not.toMatch(/eyJ[\w-]{20}|sb_(?=secret_)/);
    }
  });
});
