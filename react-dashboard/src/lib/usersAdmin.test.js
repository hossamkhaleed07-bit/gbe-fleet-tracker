// The Users page and the check of a closed account (081): pure functions and what they ask for.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkAccount, gateOf } from "./accountGate";
import { USERS_I18N } from "./i18nUsers";
import { DEPARTMENTS, ERROR_CODES, ROLES, STATES, actionsFor, changesOf, filterUsers, functionError, newPasswordProblem, rolesFor, usersError } from "./usersAdmin";

vi.mock("./supabase", () => ({ sb: {} }));
afterEach(() => vi.restoreAllMocks());

describe("is the account still open", () => {
  it("without 081, or with any trouble, the dashboard opens as before", async () => {
    const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function public.my_account" } };
    for (const a of [missing, { data: null, error: { message: "fetch failed" } }, { data: null, error: null }, { data: { state: "ok" }, error: null }, { data: { state: "something new" }, error: null }, undefined]) expect(gateOf(a)).toBe("open");
    const refreshSession = vi.fn();
    expect(await checkAccount({ rpc: async () => missing, auth: { refreshSession } })).toMatchObject({ gate: "open", renewed: false });
    expect(await checkAccount({ rpc: async () => { throw new Error("offline"); }, auth: { refreshSession } })).toMatchObject({ gate: "open", renewed: false });
    expect(refreshSession).not.toHaveBeenCalled();
  });
  it("closed states; an old role renews the token once, never in a loop", async () => {
    for (const state of ["change_password", "stopped", "signed_out"]) expect((await checkAccount({ rpc: async () => ({ data: { state } }), auth: {} })).gate).toBe(state);
    const client = (states, error = null) => ({ rpc: vi.fn(async () => ({ data: { state: states.shift() } })), auth: { refreshSession: vi.fn(async () => ({ error })) } });
    const good = client(["refresh", "ok"]); expect(await checkAccount(good)).toMatchObject({ gate: "open", renewed: true });
    const stuck = client(["refresh", "refresh"]); expect(await checkAccount(stuck)).toMatchObject({ gate: "waiting", renewed: true }); expect(stuck.auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(await checkAccount(client(["refresh"], { message: "x" }))).toMatchObject({ gate: "waiting", renewed: false });
    expect((await checkAccount(client(["refresh", "stopped"]))).gate).toBe("stopped");
  });
});

describe("the page", () => {
  const users = [{ id: 1, full_name: "Test A", email: "a@example.com", role: "admin", state: "active", is_me: true }, { id: 2, full_name: null, email: "b@example.com", role: "viewer", state: "stopped" }, { id: 3, full_name: "Test C", email: "c@example.com", role: "fleet_manager", state: "unfinished" }];
  it("filters", () => {
    expect(filterUsers(users, { q: " B@EX " }).map(u => u.id)).toEqual([2]); expect(filterUsers(users, { role: "admin" }).map(u => u.id)).toEqual([1]);
    expect(filterUsers(users, { state: "unfinished", q: "test" }).map(u => u.id)).toEqual([3]); expect(filterUsers(users)).toHaveLength(3);
  });
  it("what can be done with whom", () => {
    expect(users.map(actionsFor)).toEqual([[], ["start"], ["finish"]]); expect(actionsFor({ state: "first" })).toEqual(["edit", "reset", "stop"]);
    expect(rolesFor(null)).toEqual(["admin"]); expect(rolesFor({ role: "viewer" })).toEqual(["viewer", "admin"]); expect(rolesFor({ role: "admin" })).toEqual(["admin"]); expect(rolesFor({ role: "custom" })).toEqual(["admin"]);
  });
  it("the log line", () => {
    expect(changesOf({ action: "edited", old: { role: "viewer", project: null }, new: { role: "admin", project: null } })).toEqual([{ field: "role", from: "viewer", to: "admin" }]);
    expect(changesOf({ action: "seeded", new: { role: "admin" } })).toEqual([]); expect(changesOf({ action: "password_reset", old: null, new: null })).toEqual([]);
  });
  it("passwords", () => {
    expect(newPasswordProblem("short-1", "short-1")).toBe("rules"); expect(newPasswordProblem("only-letters", "only-letters")).toBe("rules"); expect(newPasswordProblem("good-road-77", "other")).toBe("mismatch"); expect(newPasswordProblem("طريق-طويل-٧٧", "طريق-طويل-٧٧")).toBeNull();
  });
  it("errors: missing 081, missing function, known and unknown codes", async () => {
    expect(usersError({ code: "PGRST202", message: "Could not find the function" })).toBe("USERS_NOT_INSTALLED"); expect(usersError({ code: "42501", message: "USERS_ADMIN_ONLY" })).toBe("USERS_ADMIN_ONLY"); expect(usersError({ message: "?" })).toBe("FAILED"); expect(usersError(null)).toBeNull();
    const answer = (status, body) => ({ context: new Response(JSON.stringify(body), { status }) });
    expect(await functionError(answer(404, {}))).toEqual({ message: "NOT_DEPLOYED" }); expect(await functionError({})).toEqual({ message: "NOT_DEPLOYED" });
    expect(await functionError(answer(400, { error: "PASSWORD_RULES", rule: "weak" }))).toEqual({ message: "PASSWORD_RULES", rule: "weak" }); expect(await functionError(answer(500, { error: "x" }))).toEqual({ message: "FAILED" });
  });
  it("both languages have every text, and every code of the functions and the database is known", () => {
    const keys = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? keys(v, `${p}${k}.`) : [`${p}${k}`])).sort();
    expect(keys(USERS_I18N.ar)).toEqual(keys(USERS_I18N.en));
    for (const l of ["ar", "en"]) {
      for (const c of [...ERROR_CODES, "FAILED"]) expect(USERS_I18N[l].errors[c], c).toBeTruthy(); for (const r of ROLES) expect(USERS_I18N[l].roles[r]).toBeTruthy();
      for (const d of DEPARTMENTS) expect(USERS_I18N[l].departments[d]).toBeTruthy(); for (const s of STATES) expect(USERS_I18N[l].states[s]).toBeTruthy();
      for (const r of ["short", "letters", "long", "same", "weak"]) expect(USERS_I18N[l].rules[r]).toBeTruthy();
    }
    const read = (p) => readFileSync(new URL(`../../supabase/${p}`, import.meta.url), "utf8");
    const used = new Set(["functions/dashboard-users/handler.js", "functions/dashboard-password/handler.js", "functions/_shared/users.js"].flatMap(p => [...read(p).matchAll(/Refusal\("([A-Z_]+)"/g)].map(m => m[1]))
      .concat([...(read("migrations/081_users.sql") + read("migrations/082_user_access.sql")).matchAll(/raise exception '(USERS_[A-Z_]+)'/g)].map(m => m[1])));
    // never shown: a broken request, only for SQL typed by hand, only inside a function
    for (const c of ["BAD_REQUEST", "USERS_APPEND_ONLY", "USERS_NEVER_DELETED", "USERS_STATUS_INVALID", "RESET_MEANWHILE"]) used.delete(c);
    expect([...used].filter(c => !ERROR_CODES.includes(c))).toEqual([]);
  });
});
