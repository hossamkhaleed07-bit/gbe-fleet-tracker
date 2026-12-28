// The three Edge Functions of the supervisor portal: their real code, on the real 077 (PGlite)
// and a stand-in for Supabase Auth.  Every person, NID and password here is made up.
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { passwordProblem, randomPassword } from "../functions/_shared/password.js";
import { handler as accounts } from "../functions/supervisor-accounts/handler.js";
import { MIN_MS, handler as login } from "../functions/supervisor-login/handler.js";
import { handler as password } from "../functions/supervisor-password/handler.js";
import { fakeSupabase } from "./fake-supabase.js";
import { supervisorDb } from "./supervisor-db.js";

const M077 = readFileSync(new URL("../migrations/077_supervisor_portal.sql", import.meta.url), "utf8");
const NID = "2000000001", OTHER = "2000000009", OWN = "Riyadh-road-77";
const DOWN = { status: 503, message: `down ${NID}` };

let ready, db, auth, deps, admin, logged;
const run = async (role, claims, sql, params = []) => {
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ""]);
  if (role !== "postgres") await db.exec(`set role ${role}`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); }
};
const sql = (s, p) => run("postgres", null, s, p);
const supervisor = async (id) => (await sql("select * from public.supervisors where id = $1", [id]))[0];
const actions = async () => (await sql("select action, by_email from public.supervisor_account_log order by id")).map(r => `${r.action} ${r.by_email}`);

async function call(fn, body, token, init = {}) {
  const res = await fn(deps)(new Request("http://x.test/", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: token ? { authorization: `Bearer ${token}` } : {}, ...init }));
  return { status: res.status, body: res.status === 204 ? null : await res.json(), headers: res.headers };
}
const signIn = (pw, nid = NID) => call(login, { nid, password: pw });
const act = (action, id, token = admin) => call(accounts, { action, supervisor_id: id }, token);
const change = (token, current, next) => call(password, { current_password: current, new_password: next }, token);
const me = (token) => deps.as(token).rpc("supervisor_portal_me");
const add = async (nid = NID) => (await deps.as(admin).rpc("supervisor_admin_save", { p_id: null, p_full_name: "Test A", p_nid: nid })).data;
async function withAccount() {
  const id = await add(), first = (await act("create", id)).body.password;
  return { id, first, token: (await signIn(first)).body.access_token };
}
async function active() {
  const a = await withAccount();
  return { ...a, token: (await change(a.token, a.first, OWN)).body.access_token };
}

beforeAll(async () => { ready = await supervisorDb(); await ready.exec(M077); }, 60000);
afterAll(() => ready.close());
beforeEach(async () => {
  db = await ready.clone();
  auth = fakeSupabase(run); deps = auth.deps();
  admin = await auth.open(auth.addUser({ email: "admin@test", app_metadata: { role: "admin" } }));
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  // whatever happened, no password, NID or address was logged
  for (const line of logged.mock.calls.flat()) expect(String(line)).not.toMatch(/\d{10}|@|Riyadh|-[A-Za-z0-9]{4}-/);
  logged.mockRestore();
  await db.close();
});

describe("the whole way", () => {
  it("account, first sign-in, own password, reset, stop and restart", async () => {
    const id = await add();
    const made = await act("create", id);
    expect(made.status).toBe(200);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const user = auth.users.get((await supervisor(id)).user_id);
    expect(user).toMatchObject({ app_metadata: { role: "portal_supervisor" }, email_confirm: true, password: made.body.password });
    expect(user.email).toMatch(/^[0-9a-f-]{36}@portal\.invalid$/);

    const first = await signIn(made.body.password);
    expect(first.status).toBe(200);
    expect(Object.keys(first.body)).toEqual(["access_token", "refresh_token"]);
    expect((await me(first.body.access_token)).data.must_change_password).toBe(true);

    const own = await change(first.body.access_token, made.body.password, OWN);
    expect(own.status).toBe(200);
    expect((await me(own.body.access_token)).data.must_change_password).toBe(false);
    expect((await me(first.body.access_token)).error.message).toBe("SUP_PORTAL_NO_ACCESS");      // the first session ended
    expect((await signIn(made.body.password)).body).toEqual({ error: "LOGIN_FAILED" });

    const reset = await act("reset", id);
    expect(reset.body.password).not.toBe(made.body.password);
    expect((await me(own.body.access_token)).error.message).toBe("SUP_PORTAL_NO_ACCESS");
    expect((await signIn(OWN)).status).toBe(401);
    expect((await me((await signIn(reset.body.password)).body.access_token)).data.must_change_password).toBe(true);

    expect(await act("deactivate", id)).toMatchObject({ status: 200, body: {} });
    expect(user.banned).toBe(true);
    expect((await signIn(reset.body.password)).body).toEqual({ error: "LOGIN_FAILED" });
    expect((await act("activate", id)).status).toBe(200);
    expect((await signIn(reset.body.password)).status).toBe(200);
    expect(await actions()).toEqual(["created admin@test", "account_created admin@test", "password_changed supervisor",
      "password_reset admin@test", "deactivated admin@test", "activated admin@test"]);
  });
});

describe("supervisor-login", () => {
  it("an unknown NID, a wrong password and a stopped account look the same", async () => {
    const { id, first } = await withAccount();
    const seen = [];
    for (const [nid, pw, before] of [[OTHER, first], [NID, "wrong-pass-1"], [NID, first, () => act("deactivate", id)], ["12", first]]) {
      await before?.();
      deps = auth.deps(); auth.calls.length = 0;
      const r = await signIn(pw, nid);
      seen.push([r.status, r.body, auth.calls.filter(c => c === "signIn").length, deps.waits.length === 1 && deps.waits[0] > MIN_MS / 2]);
    }
    expect(seen).toEqual(Array(4).fill([401, { error: "LOGIN_FAILED" }, 1, true]));
  });
  it("locks after 5, for an unknown NID too, and then doesn't try the password", async () => {
    const { first } = await withAccount();
    for (const nid of [NID, OTHER]) {
      for (let i = 0; i < 5; i++) expect((await signIn("wrong-pass-1", nid)).status).toBe(401);
      auth.calls.length = 0;
      const r = await signIn(first, nid);
      expect(r.status).toBe(429);
      expect(r.body.error).toBe("LOCKED");
      expect(new Date(r.body.locked_until).getTime()).toBeGreaterThan(Date.now() + 14 * 60000);
      expect(auth.calls).not.toContain("signIn");
    }
  });
  it("a success clears the count; Arabic digits work; a reset lifts the lock", async () => {
    const { id, first } = await withAccount();
    for (let i = 0; i < 4; i++) await signIn("wrong-pass-1");
    expect((await signIn(first, "٢٠٠٠٠٠٠٠٠١")).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await signIn("wrong-pass-1")).status).toBe(401);
    expect((await signIn(first)).status).toBe(429);
    expect((await signIn((await act("reset", id)).body.password)).status).toBe(200);
  });
  it("an account without the portal role gets no session", async () => {
    const { id, first } = await withAccount();
    auth.users.get((await supervisor(id)).user_id).app_metadata = { role: "admin" };
    expect((await signIn(first)).body).toEqual({ error: "LOGIN_FAILED" });
  });
  it("a trouble at Supabase is not called a wrong password", async () => {
    const { first } = await withAccount();
    auth.fail.set("signIn", DOWN);
    expect(await signIn(first)).toMatchObject({ status: 500, body: { error: "FAILED" } });
    auth.fail.set("signIn", { status: 429, code: "over_request_rate_limit" });
    expect(await signIn(first)).toMatchObject({ status: 503, body: { error: "TRY_LATER" } });
    auth.fail.set("supervisor_login_begin", DOWN);
    expect((await signIn(first)).status).toBe(500);
  });
  it("refuses anything that isn't a NID and a password", async () => {
    for (const body of ["", "[]", "null", { nid: NID }, { nid: 2000000001, password: "x" }, { nid: NID, password: "x".repeat(201) }]) {
      expect(await call(login, body)).toMatchObject({ status: 400, body: { error: "BAD_REQUEST" } });
    }
    const get = await login(deps)(new Request("http://x.test/"));
    expect(get.status).toBe(405);
  });
  it("answers the browser's first question (CORS)", async () => {
    const r = await login(deps)(new Request("http://x.test/", { method: "OPTIONS", headers: { "access-control-request-headers": "authorization,apikey,x-new" } }));
    expect([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("access-control-allow-headers")]).toEqual([204, "*", "authorization,apikey,x-new"]);
  });
});

describe("supervisor-password", () => {
  it("each rule", async () => {
    const { first, token } = await withAccount();
    for (const [next, rule] of [["short-1", "short"], ["onlyletters", "letters"], ["1234567890123", "letters"], [`a${NID}`, "nid"], ["a٢٠٠٠٠٠٠٠٠١", "nid"], ["a1".repeat(40), "long"], [first, "same"]]) {
      expect((await change(token, first, next)).body).toEqual({ error: "PASSWORD_RULES", rule });
    }
    auth.fail.set("set password", { code: "weak_password", status: 422 });
    expect((await change(token, first, OWN)).body).toEqual({ error: "PASSWORD_RULES", rule: "weak" });
  });
  it("a wrong current password counts towards the lock", async () => {
    const { first, token } = await withAccount();
    for (let i = 0; i < 5; i++) expect((await change(token, "wrong-pass-1", OWN)).body).toEqual({ error: "CURRENT_WRONG" });
    expect((await change(token, first, OWN)).body.error).toBe("LOCKED");
    expect((await signIn(first)).body.error).toBe("LOCKED");
  });
  it("only a supervisor, active, with a live session", async () => {
    const { id, first, token } = await withAccount();
    expect((await change(null, first, OWN)).status).toBe(401);
    expect((await change("made-up", first, OWN)).status).toBe(401);
    expect(await change(admin, first, OWN)).toMatchObject({ status: 403, body: { error: "SUP_PORTAL_NO_ACCESS" } });
    await act("deactivate", id);
    expect((await change(token, first, OWN)).body).toEqual({ error: "SUP_PORTAL_NO_ACCESS" });
  });
  it("saved, but the rest failed: sign in again, and never past the first-password step by mistake", async () => {
    const { id, first, token } = await withAccount();
    auth.fail.set("supervisor_password_changed", DOWN);
    expect(await change(token, first, OWN)).toMatchObject({ status: 409, body: { error: "SIGN_IN_AGAIN" } });
    expect((await supervisor(id)).must_change_password).toBe(true);
    expect((await signIn(OWN)).status).toBe(200);
  });
});

describe("supervisor-accounts", () => {
  it("only an admin, as Supabase knows him", async () => {
    const id = await add();
    for (const role of ["fleet_manager", "viewer", "portal_supervisor", undefined]) {
      const token = await auth.open(auth.addUser({ app_metadata: { role } }));
      expect(await act("create", id, token)).toMatchObject({ status: 403, body: { error: "SUP_PORTAL_ADMIN_ONLY" } });
    }
    expect((await act("create", id, null)).status).toBe(401);
    auth.fail.set("getUser", DOWN);
    expect((await act("create", id)).status).toBe(500);
    expect((await supervisor(id)).user_id).toBeNull();
  });
  it("refuses an unknown action, id or supervisor, and a second account", async () => {
    const id = await add();
    for (const [a, i] of [["constructor", id], ["", id], ["delete", id], ["create", "1 or 1=1"]]) expect((await act(a, i)).body).toEqual({ error: "BAD_REQUEST" });
    expect((await act("create", crypto.randomUUID())).body).toEqual({ error: "SUP_PORTAL_SUPERVISOR_NOT_FOUND" });
    for (const a of ["reset", "activate"]) expect((await act(a, id)).body).toEqual({ error: "SUP_PORTAL_ACCOUNT_REQUIRED" });
    await act("create", id);
    expect((await act("create", id)).body).toEqual({ error: "SUP_PORTAL_ALREADY_LINKED" });
    expect(auth.users.size).toBe(2);
  });
  it("create: a refused link leaves no account behind", async () => {
    const id = await add();
    auth.fail.set("supervisor_admin_link_account", { message: "SUP_PORTAL_ALREADY_LINKED" });
    expect(await act("create", id)).toMatchObject({ status: 409, body: { error: "SUP_PORTAL_ALREADY_LINKED" } });
    expect(auth.users.size).toBe(1);
    expect((await act("create", id)).status).toBe(200);
  });
  it("create: linked although the answer was lost, so the account is kept", async () => {
    const id = await add();
    auth.fail.set("lost supervisor_admin_link_account", { message: "fetch failed" });
    const r = await act("create", id);
    expect(r.status).toBe(200);
    expect((await signIn(r.body.password)).status).toBe(200);
  });
  it("reset: if the new password can't be set, the old one opens nothing and the reset is repeated", async () => {
    const { id, token } = await active();
    auth.fail.set("set password", DOWN);
    expect((await act("reset", id)).status).toBe(500);
    expect((await deps.as(token).rpc("supervisor_portal_invoices")).error.message).toBe("SUP_PORTAL_PASSWORD_CHANGE_REQUIRED");
    expect((await signIn((await act("reset", id)).body.password)).status).toBe(200);
  });
  it("stop: refused at once, even if the ban fails; restart: not half done", async () => {
    const { id, token } = await active();
    auth.fail.set("ban", DOWN);
    expect((await act("deactivate", id)).status).toBe(200);
    expect((await me(token)).error.message).toBe("SUP_PORTAL_NO_ACCESS");
    expect((await signIn(OWN)).status).toBe(401);
    auth.fail.set("ban", DOWN);
    expect((await act("activate", id)).status).toBe(500);
    expect((await supervisor(id)).is_active).toBe(false);
  });
});

describe("passwords", () => {
  it("made ones follow the rules and don't repeat", () => {
    const made = Array.from({ length: 500 }, randomPassword);
    expect(new Set(made).size).toBe(500);
    for (const p of made) { expect(p).toMatch(/^[A-HJ-NP-Za-kmnp-z2-9]{4}(-[A-HJ-NP-Za-kmnp-z2-9]{4}){2}$/); expect(passwordProblem(p, NID)).toBeNull(); }
  });
  it("Arabic letters and digits are fine", () => expect(passwordProblem("طريقالرياض٧٧", NID)).toBeNull());
});
