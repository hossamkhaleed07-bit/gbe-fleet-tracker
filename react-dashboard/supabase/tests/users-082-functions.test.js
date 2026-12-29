// dashboard-users with 082: custom access through the real function and the real migrations, each
// failing step, the page that is on live before 082, and the supervisor portal.  All made up.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handler as myPassword } from "../functions/dashboard-password/handler.js";
import { handler as usersFn } from "../functions/dashboard-users/handler.js";
import { handler as accounts } from "../functions/supervisor-accounts/handler.js";
import { handler as login } from "../functions/supervisor-login/handler.js";
import { handler as password } from "../functions/supervisor-password/handler.js";
import { fakeSupabase } from "./fake-supabase.js";
import { liveDb, read } from "./live-db.js";

const M081 = read("../migrations/081_users.sql"), M082 = read("../migrations/082_user_access.sql"), ROLLBACK = read("../migrations/082_rollback.sql"), EMERGENCY = read("../migrations/082_emergency.sql");
const DOWN = { status: 503, message: "down someone@example.com" }, OWN = "Riyadh-road-77", OLD = "Old-password-1", fixed = { provider: "email", providers: ["email"] };
let live, db, auth, deps, logged, admin, people;
const run = async (role, claims, sql, params = []) => {
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ""]);
  if (role !== "postgres") await db.exec(`set role ${role}`);
  try { return (await db.query(sql, params, { parsers: { 1184: (v) => v } })).rows; } finally { await db.exec("reset role"); }
};
const sql = (s, p) => run("postgres", null, s, p);
async function call(fn, body, token) {
  const res = await fn(deps)(new Request("http://x.test/", { method: "POST", body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
}
const act = (action, body = {}, token = admin) => call(usersFn, { action, ...body }, token);
const enter = async (email, pw) => (await deps.signIn(email, pw)).data.session?.access_token;
const mine = async (token) => (await deps.as(token).rpc("my_account")).data;
const invoices = async (token) => (await run("authenticated", auth.claimsOf(token), "select count(*)::int as n from public.fuel_invoice_records"))[0].n;
const list = async () => (await deps.as(admin).rpc("user_access_list")).data;
const stateOf = async (id) => (await run("authenticated", auth.claimsOf(admin), "select state from public.user_admin_list() where id = $1", [id]))[0]?.state;
const NEW = { email: "new.person@example.com", full_name: "Test New", role: "custom", department: "", scope: "assigned", project: "ADM", pages: { fuel_invoices: "view" }, seen: null };
const made = () => [...auth.users.values()].find(u => u.email === NEW.email);

beforeAll(async () => { live = await liveDb({ accounts: false }); await live.exec("insert into public.fuel_invoice_records (data_source, invoice_number, cost, entry_date) values ('Aldrees', 'T-1', 10, '2026-12-01')"); }, 60000);
beforeEach(async () => {
  db = await live.clone(); auth = fakeSupabase(run, { real: true }); deps = auth.deps(); people = {};
  for (const [name, app] of Object.entries({ boss: { role: "admin" }, second: { role: "admin" }, fleet: { role: "fleet_manager" }, adm: { role: "project_supervisor", project: "ADM", tag: "keep" }, viewer: { role: "viewer" } })) {
    const u = people[name] = auth.addUser({ email: `${name}@example.com`, password: OLD, app_metadata: { ...fixed, ...app } });
    await sql("insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, $3)", [u.id, u.email, u.app_metadata]);
  }
  await db.exec(M081); await db.exec(M082); admin = await auth.open(people.boss);
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  for (const line of logged.mock.calls.flat()) expect(String(line)).not.toMatch(/\d{10}|@|Riyadh|Old-pass|-[A-Za-z0-9]{4}-/);
  logged.mockRestore(); await db.close();
});

describe("custom access", () => {
  it("a new account: temporary password, own password, then its pages only; no project in the token", async () => {
    const r = await act("create", NEW); expect(r.status).toBe(200); expect(Object.keys(r.body)).toEqual(["password"]);
    expect(made().app_metadata).toEqual({ ...fixed, role: "custom" });
    const first = await enter(NEW.email, r.body.password); expect(await mine(first)).toEqual({ state: "change_password" }); expect(await invoices(first)).toBe(0);
    const own = (await call(myPassword, { current_password: r.body.password, new_password: OWN }, first)).body.access_token;
    expect(await mine(own)).toEqual({ state: "ok", access: { scope: "assigned", project: "ADM", pages: { fuel_invoices: "view" } } }); expect(await invoices(own)).toBe(1);
    expect((await act("stop", { user_id: people.viewer.id }, own)).body.error).toBe("USERS_ADMIN_ONLY");
  });
  it("switching an account and back: other keys stay, the old token is closed, the renewed one opens", async () => {
    const id = people.adm.id, token = await auth.open(people.adm);
    expect(await act("update", { user_id: id, full_name: "P", role: "custom", scope: "all", project: null, pages: { records: "edit" }, seen: null })).toMatchObject({ status: 200 });
    expect(people.adm.app_metadata).toEqual({ ...fixed, role: "custom", tag: "keep" }); expect((await mine(token)).state).toBe("refresh"); auth.refresh(token); expect((await mine(token)).access.pages).toEqual({ records: "edit" });
    expect((await act("update", { user_id: id, full_name: "P", role: "custom", scope: "all", pages: {}, seen: null })).body).toEqual({ error: "USERS_CHANGED_RELOAD" });
    // saved by the page itself, without the function: nothing changes in the sign-in system
    auth.calls.length = 0; await deps.as(admin).rpc("user_access_save", { p_user: id, p_full_name: "P", p_department: null, p_scope: "all", p_project: null, p_pages: { fuel_invoices: "view" }, p_seen: { scope: "all", project: null, pages: { records: "edit" } } });
    expect(await mine(token)).toMatchObject({ state: "ok", access: { pages: { fuel_invoices: "view" } } }); expect(auth.calls).not.toContain("set role"); expect(await stateOf(id)).toBe("active");
    await act("update", { user_id: id, full_name: "P", role: "project_supervisor", project: "ADM" });
    expect(people.adm.app_metadata).toEqual({ ...fixed, role: "project_supervisor", project: "ADM", tag: "keep" }); expect(await list()).toEqual({});
  });
  it("refusals make no account; a bad checklist is refused before anything", async () => {
    for (const [over, error] of [[{ scope: "assigned", project: "" }, "USERS_PROJECT_REQUIRED"], [{ pages: { user_access: "view" } }, "USERS_PAGE_INVALID"], [{ pages: { overview: "edit" } }, "USERS_PAGE_INVALID"], [{ pages: { oil_changes: "view" } }, "USERS_PAGE_NEEDS_ALL_PROJECTS"], [{ email: "viewer@example.com" }, "USERS_EMAIL_USED"],
      [{ pages: ["records"] }, "BAD_REQUEST"], [{ pages: { records: 1 } }, "BAD_REQUEST"], [{ pages: null }, "BAD_REQUEST"], [{ scope: 5 }, "BAD_REQUEST"], [{ pages: undefined }, "USERS_ROLE_INVALID"]]) expect((await act("create", { ...NEW, ...over })).body, JSON.stringify(over)).toEqual({ error });
    expect(auth.users.size).toBe(5);
    expect((await act("update", { ...NEW, user_id: people.boss.id })).body).toEqual({ error: "USERS_NOT_YOURSELF" });
  });
  it("create, each step fails: no access, listed as not finished, and Finish completes it with the same checklist", async () => {
    for (const step of ["user_access_check_new", "createUser"]) { auth.fail.set(step, DOWN); expect(await act("create", NEW), step).toMatchObject({ status: 500, body: { error: "FAILED" } }); expect(made()).toBeUndefined(); }
    for (const step of ["user_access_save", "lost user_access_save", "getUserById", "set role"]) {
      const email = `${step.replace(/\W/g, "").toLowerCase()}@example.com`; auth.fail.set(step, step === "user_access_save" ? { message: "x", code: "57014" } : DOWN);
      expect((await act("create", { ...NEW, email })).body, step).toEqual({ error: "USERS_SAVED_NOT_FINISHED" });
      const u = [...auth.users.values()].find(x => x.email === email); expect(u.app_metadata.role, step).toBeUndefined(); expect(await invoices(await auth.open(u)), step).toBe(0); expect(await stateOf(u.id), step).toBe("unfinished");
      const saved = (await list())[u.id];
      const done = await act("finish", { ...NEW, email, user_id: u.id, seen: saved ? { scope: saved.scope, project: saved.project, pages: saved.pages } : null });
      expect(done.body.password, step).toMatch(/^\S{4}-\S{4}-\S{4}$/); expect(await stateOf(u.id), step).toBe("first"); expect((await list())[u.id].pages).toEqual({ fuel_invoices: "view" });
    }
  });
  it("switching, each step fails: not saved = nothing changed; saved = closed until Finish", async () => {
    const id = people.viewer.id, token = await auth.open(people.viewer), body = { ...NEW, user_id: id };
    auth.fail.set("user_access_save", DOWN); expect((await act("update", body)).status).toBe(500); expect((await mine(token)).state).toBe("ok"); expect(await list()).toEqual({});
    auth.fail.set("set role", DOWN); expect((await act("update", body)).body).toEqual({ error: "USERS_SAVED_NOT_FINISHED" }); expect((await mine(token)).state).toBe("refresh"); expect(await invoices(token)).toBe(0); expect(await stateOf(id)).toBe("unfinished");
    expect((await act("finish", { user_id: id })).status).toBe(200); auth.refresh(token); expect((await mine(token)).state).toBe("ok"); expect((await list())[id].pages).toEqual({ fuel_invoices: "view" });
    await act("stop", { user_id: id }); expect((await mine(token)).state).toBe("stopped"); await act("start", { user_id: id }); expect((await list())[id].pages).toEqual({ fuel_invoices: "view" });
  });
});

describe("in between the steps", () => {
  const old = () => ({ user_id: people.viewer.id, full_name: "Renamed", role: "custom", project: "", department: "" });
  it("the page that is on live now sends no pages: every action works as in 081, and a checklist account keeps its access", async () => {
    expect((await act("create", { ...NEW, role: "admin", scope: undefined, pages: undefined, seen: undefined, project: "" })).status).toBe(200);
    expect((await act("update", old())).body).toEqual({ error: "USERS_ROLE_INVALID" });
    await act("update", { ...NEW, user_id: people.viewer.id }); expect((await act("update", old())).status).toBe(200);
    expect((await list())[people.viewer.id]).toMatchObject({ scope: "assigned", project: "ADM", pages: { fuel_invoices: "view" } }); expect(await stateOf(people.viewer.id)).toBe("active");
  });
  it("without 082 in the database: the four roles work, custom access is refused and nothing is made", async () => {
    await db.exec(ROLLBACK);
    expect((await act("create", NEW)).body).toEqual({ error: "USERS_NOT_INSTALLED" }); expect((await act("update", { ...NEW, user_id: people.viewer.id })).body).toEqual({ error: "USERS_NOT_INSTALLED" }); expect(auth.users.size).toBe(5);
    expect((await act("update", { user_id: people.adm.id, full_name: "P", role: "admin" })).status).toBe(200); expect((await act("create", { ...NEW, role: "admin", project: "" })).status).toBe(200);
  });
  it("the supervisor portal works with 082, with its emergency block and after its rollback", async () => {
    let n = 0;
    for (const step of [null, EMERGENCY, ROLLBACK]) {
      if (step) await db.exec(step);
      const nid = `200000000${++n}`, id = (await deps.as(admin).rpc("supervisor_admin_save", { p_id: null, p_full_name: "Test S", p_nid: nid })).data;
      const acc = (action) => call(accounts, { action, supervisor_id: id }, admin), signIn = (pw) => call(login, { nid, password: pw });
      const first = (await acc("create")).body.password, t1 = (await signIn(first)).body.access_token;
      expect((await deps.as(t1).rpc("supervisor_portal_me")).data.must_change_password).toBe(true); expect((await deps.as(t1).rpc("supervisor_portal_invoices")).error.message).toBe("SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
      const own = await call(password, { current_password: first, new_password: OWN }, t1); expect(own.status).toBe(200);
      const c = auth.claimsOf(own.body.access_token);
      for (const s of ["supervisor_portal_invoices()", "supervisor_portal_me()"]) await run("authenticated", c, `select * from public.${s}`);
      expect(await run("authenticated", c, "select count(*)::int as n from public.fuel_invoice_records")).toEqual([{ n: 0 }]);
      await acc("deactivate"); expect((await signIn(OWN)).status).toBe(401); await acc("activate"); expect((await signIn(OWN)).status).toBe(200);
      const portal = [...auth.users.values()].filter(u => u.app_metadata.role === "portal_supervisor").at(-1);
      if (!step) expect((await act("update", { ...NEW, user_id: portal.id })).body).toEqual({ error: "USERS_PORTAL_ACCOUNT" });
    }
  }, 30000);
});
