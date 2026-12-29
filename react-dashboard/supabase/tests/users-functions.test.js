// The two Edge Functions of the Users page: their real code, on the real migrations up to 081 in
// live's order, and a stand-in for Supabase Auth.  The supervisor portal's three functions run
// here too, with 081 installed.  Every person, email, NID and password is made up.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handler as myPassword } from "../functions/dashboard-password/handler.js";
import { handler as usersFn } from "../functions/dashboard-users/handler.js";
import { handler as accounts } from "../functions/supervisor-accounts/handler.js";
import { handler as login } from "../functions/supervisor-login/handler.js";
import { handler as password } from "../functions/supervisor-password/handler.js";
import { fakeSupabase } from "./fake-supabase.js";
import { liveDb, read } from "./live-db.js";

const M081 = read("../migrations/081_users.sql"), ROLLBACK = read("../migrations/081_rollback.sql");
const DOWN = { status: 503, message: "down someone@example.com" }, OWN = "Riyadh-road-77", OLD = "Old-password-1";
let live, db, auth, deps, logged, admin, people;
const run = async (role, claims, sql, params = []) => {
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ""]);
  if (role !== "postgres") await db.exec(`set role ${role}`);
  try { return (await db.query(sql, params, { parsers: { 1184: (v) => v } })).rows; } finally { await db.exec("reset role"); }      // times as text, like the API
};
const sql = (s, p) => run("postgres", null, s, p);
async function call(fn, body, token) {
  const res = await fn(deps)(new Request("http://x.test/", { method: "POST", body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json(), headers: res.headers };
}
const act = (action, body = {}, token = admin) => call(usersFn, { action, ...body }, token);
const change = (token, current, next = OWN) => call(myPassword, { current_password: current, new_password: next }, token);
const enter = async (email, pw) => (await deps.signIn(email, pw)).data.session?.access_token;
const mine = async (token) => (await deps.as(token).rpc("my_account")).data?.state;
const canRead = async (token) => (await run("authenticated", auth.claimsOf(token), "select (select count(*)::int from public.fuel_invoice_records) as i, (select count(*)::int from public.vehicles) as v"))[0];
const row = async (id) => (await sql("select full_name, role, project, department, account_status, must_change_password from public.profiles where id = $1", [id]))[0];
const log = async () => (await sql("select action, actor_email from public.access_audit_log where action <> 'seeded' order by id")).map(l => `${l.action} ${l.actor_email}`);
const stateOf = async (email) => (await deps.as(admin).rpc("user_admin_list")) && (await run("authenticated", auth.claimsOf(admin), "select state from public.user_admin_list() where email = $1", [email]))[0]?.state;
const NEW = { email: " New.Person@Example.com ", full_name: "Test New", role: "admin", project: "", department: "finance" };
const fixed = { provider: "email", providers: ["email"] };

beforeAll(async () => { live = await liveDb({ accounts: false }); await live.exec("insert into public.vehicles (vehicle_plate) values ('T 1'); insert into public.fuel_invoice_records (data_source, invoice_number, cost, entry_date) values ('Aldrees', 'T-1', 10, '2026-12-01')"); }, 60000);
beforeEach(async () => {
  db = await live.clone(); auth = fakeSupabase(run, { real: true }); deps = auth.deps();
  people = {};
  for (const [name, app] of Object.entries({ boss: { role: "admin", tag: { keep: 1 } }, second: { role: "admin" }, fleet: { role: "fleet_manager" }, adm: { role: "project_supervisor", project: "ADM", tag: "keep" }, viewer: { role: "viewer" } })) {
    const u = people[name] = auth.addUser({ email: `${name}@example.com`, password: OLD, app_metadata: { ...fixed, ...app } });
    await sql("insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, $3)", [u.id, u.email, u.app_metadata]);
  }
  await db.exec(M081);
  admin = await auth.open(people.boss);
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  for (const line of logged.mock.calls.flat()) expect(String(line)).not.toMatch(/\d{10}|@|Riyadh|Old-pass|-[A-Za-z0-9]{4}-/);
  logged.mockRestore(); await db.close();
});

describe("dashboard-users", () => {
  it("the whole way: add, first sign-in, own password, new password, stop, reactivate", async () => {
    const made = await act("create", NEW);
    expect(made.status).toBe(200); expect(Object.keys(made.body)).toEqual(["password"]); expect(made.headers.get("cache-control")).toBe("no-store");
    const user = [...auth.users.values()].find(u => u.email === "new.person@example.com");
    expect(user.app_metadata).toEqual({ ...fixed, role: "admin" }); expect(await row(user.id)).toEqual({ full_name: "Test New", role: "admin", project: null, department: "finance", account_status: "active", must_change_password: true });
    expect(await stateOf("new.person@example.com")).toBe("first");

    const first = await enter(user.email, made.body.password);
    expect(await mine(first)).toBe("change_password"); expect(await canRead(first)).toEqual({ i: 0, v: 0 });
    expect((await act("stop", { user_id: people.viewer.id }, first)).body.error).toBe("USERS_ADMIN_ONLY");
    const own = await change(first, made.body.password);
    expect(own.status).toBe(200); expect(Object.keys(own.body)).toEqual(["access_token", "refresh_token"]);
    expect(await mine(own.body.access_token)).toBe("ok"); expect(await canRead(own.body.access_token)).toEqual({ i: 1, v: 1 });
    expect(await enter(user.email, made.body.password)).toBeUndefined();

    const again = await act("reset", { user_id: user.id });
    expect(again.body.password).not.toBe(made.body.password); expect(await canRead(own.body.access_token)).toEqual({ i: 0, v: 0 });
    expect(await enter(user.email, OWN)).toBeUndefined(); expect(await mine(await enter(user.email, again.body.password))).toBe("change_password");

    expect(await act("stop", { user_id: user.id })).toMatchObject({ status: 200, body: {} });
    expect(user.banned).toBe(true); expect(await stateOf(user.email)).toBe("stopped"); expect(await enter(user.email, again.body.password)).toBeUndefined();
    expect((await act("reset", { user_id: user.id })).body.error).toBe("USERS_STOPPED");
    expect((await act("start", { user_id: user.id })).status).toBe(200); expect(await enter(user.email, again.body.password)).toBeTruthy();
    expect(await log()).toEqual(["created boss@example.com", "password_changed new.person@example.com", "password_reset boss@example.com", "stopped boss@example.com", "reactivated boss@example.com"]);
    expect(auth.users.size).toBe(6);
  });
  it("only an active admin, by the current record: every other role, a demoted or stopped admin, no token", async () => {
    for (const who of ["fleet", "adm", "viewer"]) expect(await act("stop", { user_id: people.second.id }, await auth.open(people[who]))).toMatchObject({ status: 403, body: { error: "USERS_ADMIN_ONLY" } });
    expect((await act("stop", { user_id: people.second.id }, null)).status).toBe(401); expect((await act("stop", { user_id: people.second.id }, "made-up")).status).toBe(401);
    const portal = await auth.open(auth.addUser({ email: "p@example.com", app_metadata: { role: "portal_supervisor" } })); expect((await act("create", NEW, portal)).body.error).toBe("USERS_ADMIN_ONLY");
    const second = await auth.open(people.second);
    expect((await act("update", { user_id: people.second.id, full_name: "B", role: "admin" })).status).toBe(200);
    // demoted in the database only: the sign-in system still says admin
    await sql("update public.profiles set role = 'viewer' where id = $1", [people.second.id]);
    for (const [a, b] of [["create", NEW], ["update", { user_id: people.boss.id, full_name: "x", role: "admin" }], ["reset", { user_id: people.boss.id }], ["stop", { user_id: people.boss.id }], ["start", { user_id: people.boss.id }], ["finish", { user_id: people.viewer.id }]]) {
      expect(await act(a, b, second), a).toMatchObject({ status: 403, body: { error: "USERS_ADMIN_ONLY" } });
    }
    expect(auth.users.size).toBe(6); auth.fail.set("getUser", DOWN); expect((await act("stop", { user_id: people.viewer.id })).status).toBe(500);
  });
  it("nobody himself, no portal account, no unknown one, no unknown action", async () => {
    const portal = auth.addUser({ email: "p@example.com", app_metadata: { role: "portal_supervisor" } }); await sql("insert into auth.users (id, email, raw_app_meta_data) values ($1, 'p@example.com', $2)", [portal.id, portal.app_metadata]);
    for (const [id, error] of [[people.boss.id, "USERS_NOT_YOURSELF"], [portal.id, "USERS_PORTAL_ACCOUNT"], [crypto.randomUUID(), "USERS_NOT_FOUND"]]) for (const a of ["update", "reset", "stop", "start", "finish"]) {
      expect((await act(a, { user_id: id, full_name: "x", role: "admin" })).body, a).toEqual({ error });
    }
    for (const [a, b] of [["constructor", {}], ["delete", { user_id: people.viewer.id }], [undefined, {}], ["stop", {}], ["stop", { user_id: "1 or 1=1" }], ["create", { ...NEW, email: 5 }], ["create", { ...NEW, full_name: "" }]]) expect((await act(a, b)).body).toEqual({ error: "BAD_REQUEST" });
    for (const [b, error] of [[{ ...NEW, email: "viewer@example.com" }, "USERS_EMAIL_USED"], [{ ...NEW, email: "nope" }, "USERS_EMAIL_INVALID"], [{ ...NEW, role: "viewer" }, "USERS_ROLE_INVALID"], [{ ...NEW, role: "custom" }, "USERS_ROLE_INVALID"]]) expect((await act("create", b)).body).toEqual({ error });
    expect(auth.users.size).toBe(6);
  });
  it("a new role or project: the old token is refused, the renewed one opens, and other keys stay", async () => {
    const token = await auth.open(people.adm);
    expect((await act("update", { user_id: people.adm.id, full_name: "P", role: "project_supervisor", project: "FDP" })).status).toBe(200);
    expect(people.adm.app_metadata).toEqual({ ...fixed, role: "project_supervisor", project: "FDP", tag: "keep" });
    expect(await mine(token)).toBe("refresh"); auth.refresh(token); expect(await mine(token)).toBe("ok");
    await act("update", { user_id: people.adm.id, full_name: "P", role: "admin" });
    expect(people.adm.app_metadata).toEqual({ ...fixed, role: "admin", tag: "keep" });      // the project is gone, the rest is not
    auth.calls.length = 0; await act("update", { user_id: people.adm.id, full_name: "P2", role: "admin", department: "emu" }); expect(auth.calls).not.toContain("set role");      // a name needs no second step
  });
  it("if Supabase ever replaced app_metadata instead of merging it, the other keys are put back", async () => {
    const { updateUserById } = deps.service.auth.admin; let first = true;
    deps.service.auth.admin.updateUserById = async (id, c) => { if (first && c.app_metadata) { first = false; auth.users.get(id).app_metadata = {}; } return updateUserById(id, c); };
    await act("update", { user_id: people.adm.id, full_name: "P", role: "project_supervisor", project: "LMS" });
    expect(people.adm.app_metadata).toEqual({ ...fixed, role: "project_supervisor", project: "LMS", tag: "keep" });
  });
});

describe("dashboard-users: each step fails", () => {
  const user = () => [...auth.users.values()].find(u => u.email === "new.person@example.com");
  it("create: nothing exists before the account is made", async () => {
    for (const step of ["user_admin_check_new", "createUser"]) { auth.fail.set(step, DOWN); expect(await act("create", NEW), step).toMatchObject({ status: 500, body: { error: "FAILED" } }); expect(user()).toBeUndefined(); }
    auth.fail.set("createUser", { code: "email_exists", status: 422 }); expect((await act("create", NEW)).body).toEqual({ error: "USERS_EMAIL_USED" });
  });
  it("create: after that, whatever fails, the account opens nothing, is listed, and Finish completes it with a new password", async () => {
    for (const step of ["user_admin_save", "lost user_admin_save", "getUserById", "set role"]) {
      auth.fail.set(step, step === "user_admin_save" ? { message: "x", code: "57014" } : DOWN);
      expect(await act("create", NEW), step).toEqual(expect.objectContaining({ status: 409, body: { error: "USERS_SAVED_NOT_FINISHED" } }));
      const u = user(); expect(u.app_metadata.role, step).toBeUndefined();
      const token = await auth.open(u); expect(await canRead(token), step).toEqual({ i: 0, v: expect.any(Number) }); expect(await stateOf(u.email), step).toBe("unfinished");
      const done = await act("finish", { user_id: u.id, ...NEW });
      expect(done.body.password, step).toMatch(/^\S{4}-\S{4}-\S{4}$/); expect(await stateOf(u.email)).toBe("first");
      const t = await enter(u.email, done.body.password); expect(await mine(t)).toBe("change_password"); expect((await change(t, done.body.password)).status).toBe(200);
      auth.users.delete(u.id); await sql("alter table public.profiles disable trigger all"); await sql("delete from public.profiles where id = $1", [u.id]); await sql("alter table public.profiles enable trigger all"); await sql("delete from auth.users where id = $1", [u.id]);
    }
  });
  it("update: not saved = nothing changed; saved but not written = closed until Finish", async () => {
    const token = await auth.open(people.adm), body = { user_id: people.adm.id, full_name: "P", role: "project_supervisor", project: "FDP" };
    auth.fail.set("user_admin_save", DOWN); expect((await act("update", body)).status).toBe(500); expect(await mine(token)).toBe("ok"); expect((await row(people.adm.id)).project).toBe("ADM");
    for (const step of ["getUserById", "set role"]) { auth.fail.set(step, DOWN); expect((await act("update", body)).body).toEqual({ error: "USERS_SAVED_NOT_FINISHED" }); expect(await mine(token)).toBe("refresh"); auth.refresh(token); expect(await mine(token)).toBe("refresh"); expect(await stateOf("adm@example.com")).toBe("unfinished"); }
    expect(await act("finish", { user_id: people.adm.id })).toMatchObject({ status: 200, body: {} }); auth.refresh(token); expect(await mine(token)).toBe("ok"); expect(await stateOf("adm@example.com")).toBe("active");
  });
  it("reset: whatever fails, the old password opens nothing and no password is shown; then it is repeated", async () => {
    const id = people.viewer.id; let token = await auth.open(people.viewer);
    auth.fail.set("user_admin_mark_reset", DOWN); expect((await act("reset", { user_id: id })).status).toBe(500); expect(await mine(token)).toBe("ok");
    auth.fail.set("set password", DOWN); expect((await act("reset", { user_id: id })).body).toEqual({ error: "USERS_RESET_AGAIN" });
    token = await enter("viewer@example.com", OLD); expect(await mine(token)).toBe("change_password"); expect(await canRead(token)).toEqual({ i: 0, v: 0 });
    // somebody with the old password hurries through before the admin repeats it: the repeat closes him out
    const hurry = await change(token, OLD); expect(await mine(hurry.body.access_token)).toBe("ok");
    const given = (await act("reset", { user_id: id })).body.password; expect(await mine(hurry.body.access_token)).toBe("signed_out"); expect(await enter("viewer@example.com", OWN)).toBeUndefined();
    expect(await mine(await enter("viewer@example.com", given))).toBe("change_password");
    // the third step: the password is set but not marked again
    const rpc = deps.as; deps.as = (t) => { const c = rpc(t); return { ...c, rpc: (n, a) => (n === "user_admin_mark_reset" && a.p_again ? Promise.resolve({ data: null, error: DOWN }) : c.rpc(n, a)) }; };
    expect((await act("reset", { user_id: id })).body).toEqual({ error: "USERS_RESET_AGAIN" }); expect((await row(id)).must_change_password).toBe(true);
  });
  it("stop: closed at once even when the ban fails, and Finish bans; reactivate: closed until Finish", async () => {
    const id = people.viewer.id, token = await auth.open(people.viewer);      // signed in a minute ago
    await sql("update auth.sessions set created_at = now() - interval '1 minute' where user_id = $1", [id]);
    auth.fail.set("user_admin_set_active", DOWN); expect((await act("stop", { user_id: id })).status).toBe(500); expect(await mine(token)).toBe("ok");
    auth.fail.set("ban", DOWN); expect((await act("stop", { user_id: id })).body).toEqual({ error: "USERS_SAVED_NOT_FINISHED" }); expect(await mine(token)).toBe("stopped"); expect(await canRead(token)).toEqual({ i: 0, v: 0 });
    expect(await stateOf("viewer@example.com")).toBe("unfinished"); expect((await act("finish", { user_id: id })).body).toEqual({}); expect(await stateOf("viewer@example.com")).toBe("stopped"); expect(people.viewer.banned).toBe(true);
    auth.fail.set("ban", DOWN); expect((await act("start", { user_id: id })).body).toEqual({ error: "USERS_SAVED_NOT_FINISHED" }); expect(await enter("viewer@example.com", OLD)).toBeUndefined();
    await act("finish", { user_id: id }); expect(await mine(await enter("viewer@example.com", OLD))).toBe("ok"); expect(await mine(token)).toBe("signed_out");
    expect(auth.users.size).toBe(5); expect(auth.calls).not.toContain("deleteUser");
  });
  it("without 081 in the database: says so, and changes nothing", async () => {
    await db.exec(ROLLBACK); const before = JSON.stringify([...auth.users]);
    for (const [a, b] of [["create", NEW], ["stop", { user_id: people.viewer.id }], ["reset", { user_id: people.viewer.id }], ["update", { user_id: people.viewer.id, full_name: "x", role: "viewer" }]]) expect((await act(a, b)).body, a).toEqual({ error: "USERS_NOT_INSTALLED" });
    expect((await change(await auth.open(people.viewer), OLD)).body).toEqual({ error: "USERS_NOT_INSTALLED" }); expect(JSON.stringify([...auth.users])).toBe(before);
  });
});

describe("dashboard-password", () => {
  const reset = async () => { const p = (await act("reset", { user_id: people.viewer.id })).body.password; return [await enter("viewer@example.com", p), p]; };
  it("who: any dashboard account, not a portal one, not a stopped or signed-out one", async () => {
    for (const who of ["fleet", "adm", "viewer"]) expect((await change(await auth.open(people[who]), OLD)).status, who).toBe(200);
    expect((await change(null, OLD)).status).toBe(401); expect((await change("made-up", OLD)).status).toBe(401);
    for (const role of ["portal_supervisor", undefined]) expect((await change(await auth.open(auth.addUser({ email: `${role}@example.com`, app_metadata: { role } })), OLD)).body).toEqual({ error: "USERS_NO_ACCESS" });
    const t = await auth.open(people.fleet); await sql("update public.profiles set account_status = 'suspended' where id = $1", [people.fleet.id]); expect((await change(t, OWN)).body).toEqual({ error: "USERS_STOPPED" });
    await sql("update public.profiles set account_status = 'active', sessions_valid_from = now() + interval '1 hour' where id = $1", [people.fleet.id]); expect((await change(t, OWN)).body).toEqual({ error: "USERS_SIGNED_OUT" });
  });
  it("each rule, and a wrong current password", async () => {
    const [t, p] = await reset();
    for (const [next, rule] of [["short-1", "short"], ["onlyletters", "letters"], ["1234567890123", "letters"], ["a1".repeat(40), "long"], [p, "same"]]) expect((await change(t, p, next)).body).toEqual({ error: "PASSWORD_RULES", rule });
    for (const [code, rule] of [["weak_password", "weak"], ["same_password", "same"]]) { auth.fail.set("set password", { code, status: 422 }); expect((await change(t, p)).body).toEqual({ error: "PASSWORD_RULES", rule }); }
    expect(await change(t, "wrong-pass-1")).toMatchObject({ status: 401, body: { error: "CURRENT_WRONG" } }); expect(await mine(t)).toBe("change_password");
  });
  it("each step fails: the mark is never lifted without a new password", async () => {
    let [t, p] = await reset();
    for (const step of ["my_account", "user_password_begin", "signIn", "set password"]) { auth.fail.set(step, DOWN); expect((await change(t, p)).status, step).toBe(500); expect(await mine(t), step).toBe("change_password"); }
    auth.fail.set("signIn", { status: 429, code: "over_request_rate_limit" }); expect((await change(t, p)).body).toEqual({ error: "TRY_LATER" });
    auth.fail.set("user_password_changed", DOWN); expect(await change(t, p)).toMatchObject({ status: 409, body: { error: "SIGN_IN_AGAIN" } });
    expect((await row(people.viewer.id)).must_change_password).toBe(true); t = await enter("viewer@example.com", OWN); expect((await change(t, OWN, "Another-road-88")).status).toBe(200);
  });
  it("an admin's new password in the middle wins: the mark stays", async () => {
    const [t, p] = await reset(), { updateUserById } = deps.service.auth.admin; let once = true;
    deps.service.auth.admin.updateUserById = async (id, c) => { if (once) { once = false; await act("reset", { user_id: id }); } return updateUserById(id, c); };
    expect((await change(t, p)).body).toEqual({ error: "SIGN_IN_AGAIN" }); expect((await row(people.viewer.id)).must_change_password).toBe(true);
  });
  it("other devices are signed out", async () => {
    const other = await auth.open(people.viewer), t = await auth.open(people.viewer); await sql("update auth.sessions set created_at = now() - interval '1 day'");
    expect((await change(t, OLD)).status).toBe(200); expect(await mine(other)).not.toBe("ok");
  });
});

describe("the supervisor portal, with 081 installed and after its rollback", () => {
  it("account, sign-in, first password, own invoices refused before it, reset, stop", async () => {
    for (const step of ["081", "rolled back"]) {
      if (step !== "081") await db.exec(ROLLBACK);
      const nid = step === "081" ? "2000000001" : "2000000002";
      const id = (await deps.as(admin).rpc("supervisor_admin_save", { p_id: null, p_full_name: "Test S", p_nid: nid })).data;
      const acc = (action, token = admin) => call(accounts, { action, supervisor_id: id }, token), signIn = (pw) => call(login, { nid, password: pw });
      const first = (await acc("create")).body.password, s1 = await signIn(first), t1 = s1.body.access_token;
      expect(s1.status, step).toBe(200); expect((await deps.as(t1).rpc("supervisor_portal_me")).data.must_change_password).toBe(true);
      expect((await deps.as(t1).rpc("supervisor_portal_invoices")).error.message).toBe("SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
      expect((await call(password, { current_password: "wrong-pass-1", new_password: OWN }, t1)).body.error).toBe("CURRENT_WRONG");
      const own = await call(password, { current_password: first, new_password: OWN }, t1); expect(own.status).toBe(200);
      expect((await deps.as(own.body.access_token).rpc("supervisor_portal_me")).data.must_change_password).toBe(false); expect(await run("authenticated", auth.claimsOf(own.body.access_token), "select * from public.supervisor_portal_invoices()")).toEqual([]);
      expect((await signIn("wrong-pass-1")).body).toEqual({ error: "LOGIN_FAILED" }); const again = (await acc("reset")).body.password; expect((await signIn(OWN)).status).toBe(401); expect((await signIn(again)).status).toBe(200);
      await acc("deactivate"); expect((await signIn(again)).status).toBe(401); await acc("activate"); expect((await signIn(again)).status).toBe(200);
      if (step === "081") {
        const portal = [...auth.users.values()].find(u => u.app_metadata.role === "portal_supervisor"); expect(await row(portal.id)).toBeUndefined(); expect(await stateOf(portal.email)).toBeUndefined();
        // an admin stopped on the Users page can no longer use the supervisors' accounts either
        const second = await auth.open(people.second); await sql("update public.profiles set account_status = 'suspended' where id = $1", [people.second.id]);
        for (const a of ["create", "reset", "deactivate"]) expect((await acc(a, second)).status, a).toBeGreaterThanOrEqual(400); expect((await signIn(again)).status).toBe(200);
        await sql("update public.profiles set account_status = 'active' where id = $1", [people.second.id]);
      }
    }
  }, 30000);
});
