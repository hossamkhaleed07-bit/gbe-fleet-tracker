// The checklist on the screens (082): the same list as the database, and what it opens.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("./supabase", () => ({ sb: { rpc: vi.fn(async () => ({ data: null, error: null })), functions: { invoke: vi.fn(async () => ({ data: {}, error: null })) } } }));
import { MODULES } from "../../supabase/tests/access-map.js";
import { GROUPS, OLD_ROLE_PAGES, PAGES, PAGE_KEYS, accessChanges, allowedPages, allows, countPages, firstPath, hasEdit, isSettled, needsAll, pageOf } from "./access";
import { checkAccount, customGate } from "./accountGate";
import { USERS_I18N } from "./i18nUsers";
import { sb } from "./supabase";
import { changesOf, loadAccess, oldRoleOf, rolesFor, saveUser } from "./usersAdmin";

const A = (pages, project = null) => ({ scope: project ? "assigned" : "all", project, pages });
describe("the list", () => {
  it("is the database's list (public.modules), in the same order", () => {
    expect(PAGE_KEYS.map(k => PAGES[k].slice(0, 3))).toEqual(MODULES.map(m => [m[1], !!m[2], m[3] || ""])); expect(PAGE_KEYS).toEqual(MODULES.map(m => m[0]));
  });
  it("every page has an address in the app, a name in both languages, and every address is known or refused", () => {
    const routes = [...readFileSync(new URL("../App.jsx", import.meta.url), "utf8").matchAll(/<Route path="([^"]+)" element=\{<(\w+)/g)].filter(m => m[2] !== "Navigate").map(m => m[1]);
    for (const k of PAGE_KEYS) { expect(routes, k).toContain(PAGES[k][3]); for (const l of ["ar", "en"]) expect(USERS_I18N[l].access.pages[k], k).toBeTruthy(); }
    for (const l of ["ar", "en"]) expect(Object.keys(USERS_I18N[l].access.groups)).toEqual(GROUPS);
    // a new page fails here until it is on the checklist, or refused on purpose
    expect(routes.filter(r => !pageOf(r.replace(/:\w+/g, "x")))).toEqual(["/login", "/form-response-demo", "/users", "/fuel-invoice/supervisor-settlements/cards", "/fuel-invoice/wallet"]);
  });
  it("addresses: exact, with a slash, below a page, and nothing else", () => {
    for (const [p, k] of [["/fleet", "fleet"], ["/fleet/", "fleet"], ["/fleet/oil-changes", "oil_changes"], ["/fleet/other", null], ["/driver-performance/ADM/1", "driver_performance"], ["/fuel-invoice/petroapp-wallet/statement", "petroapp_wallet"], ["/users", null], ["/fuel-invoice/supervisor-settlements/cards", null], ["", null], ["/records/../users", null]]) expect(pageOf(p), p).toBe(k);
  });
});
describe("what it opens", () => {
  it("view, edit, nothing, one project", () => {
    const a = A({ records: "view", drivers: "edit" });
    expect([allows(a, "records"), allows(a, "records", "edit"), allows(a, "drivers"), allows(a, "drivers", "edit"), allows(a, "fleet"), allows(null, "records"), allows(a, null), allows(A({ users: "edit" }), "users")]).toEqual([true, false, true, true, false, false, false, false]);
    expect(allows(A({ oil_changes: "edit", automatic_fuel: "view" }, "ADM"), "oil_changes")).toBe(false); expect(allows(A({ automatic_fuel: "view" }, "ADM"), "automatic_fuel")).toBe(false); expect(allows(A({ automatic_fuel: "view" }, "FDP"), "automatic_fuel")).toBe(true); expect(needsAll("fleet", "ADM")).toBe(false);
    expect([firstPath(a), firstPath(A({})), firstPath(null)]).toEqual(["/records", null, null]); expect(countPages(a.pages)).toEqual({ v: 1, e: 1 });
  });
  it("the old role's pages are pages of the list, without Edit where there is none", () => {
    for (const r in OLD_ROLE_PAGES) for (const [k, l] of Object.entries(OLD_ROLE_PAGES[r])) { expect(PAGE_KEYS).toContain(k); if (l === "edit") expect(hasEdit(k), k).toBe(true); }
    expect(allowedPages(OLD_ROLE_PAGES.fleet_manager, "ADM")).not.toHaveProperty("oil_changes"); expect(Object.values(OLD_ROLE_PAGES.viewer)).not.toContain("edit");
  });
  it("settled = the rule of the policy", () => { expect([{ status: "Added" }, { deduction_code: "C" }, { deduction_code: "  " }, { status: "Being Processed" }, null].map(isSettled)).toEqual([true, true, false, false, false]); });
});
describe("the account's answer", () => {
  it("a custom account opens only with its pages; no answer keeps the ones it had; an answer without pages (emergency) waits", () => {
    const p = A({ records: "view" });
    expect(customGate("open", p, null)).toEqual({ gate: "open", access: p }); expect(customGate("open", undefined, p)).toEqual({ gate: "open", access: p }); expect(customGate("open", undefined, null).gate).toBe("waiting"); expect(customGate("open", null, p).gate).toBe("waiting"); expect(customGate("stopped", p, p)).toEqual({ gate: "stopped", access: null });
  });
  it("without 081, without 082, and with it", async () => {
    const ask = (r) => checkAccount({ rpc: async () => r });
    expect(await ask({ data: null, error: { code: "PGRST202" } })).toEqual({ gate: "open", access: undefined, renewed: false }); expect(await ask({ data: { state: "ok" } })).toEqual({ gate: "open", access: null, renewed: false }); expect((await ask({ data: { state: "ok", access: A({}) } })).access).toEqual(A({}));
  });
});
describe("the Users page", () => {
  const custom = { id: "1", role: "custom", registered: true, access: { ...A({ records: "view" }), old_role: "viewer", old_project: null } };
  it("types offered: with and without 082, and back to the old role", () => {
    expect(rolesFor(null)).toEqual(["admin"]); expect(rolesFor(null, true)).toEqual(["custom", "admin"]); expect(rolesFor({ role: "viewer" }, true)).toEqual(["viewer", "custom", "admin"]); expect(rolesFor({ role: "viewer" })).toEqual(["viewer", "admin"]);
    expect(rolesFor(custom, true)).toEqual(["viewer", "custom", "admin"]); expect(oldRoleOf({ role: "custom", access: { old_role: null } })).toBeNull();
  });
  it("saving: a checklist account by the database alone, everything else by the function", async () => {
    const f = { full_name: "N", department: "", role: "custom", email: "n@example.com", project: "", access: { project: "ADM", pages: { records: "edit" } } };
    await saveUser(custom, f); expect(sb.rpc).toHaveBeenLastCalledWith("user_access_save", { p_user: "1", p_full_name: "N", p_department: null, p_scope: "assigned", p_project: "ADM", p_pages: { records: "edit" }, p_seen: { scope: "all", project: null, pages: { records: "view" } } });
    const sent = async (u, x) => { await saveUser(u, x); return sb.functions.invoke.mock.lastCall[1].body; };
    expect(await sent(null, f)).toEqual({ action: "create", full_name: "N", department: "", email: "n@example.com", role: "custom", scope: "assigned", project: "ADM", pages: { records: "edit" }, seen: null });
    expect(await sent({ id: "2", role: "viewer", registered: true }, f)).toMatchObject({ action: "update", user_id: "2", role: "custom", seen: null });
    expect(await sent(custom, { ...f, role: "viewer" })).toEqual({ action: "update", user_id: "1", full_name: "N", department: "", role: "viewer", project: "" });
  });
  it("without 082 the list is null and nothing is an error; another error is shown", async () => {
    sb.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "x" } }); expect(await loadAccess()).toEqual({ data: null, error: null });
    sb.rpc.mockResolvedValueOnce({ data: null, error: { message: "USERS_ADMIN_ONLY" } }); expect((await loadAccess()).error).toBeTruthy();
  });
  it("what will change, and the same line in the log", () => {
    expect(accessChanges({ role: "viewer" }, { role: "custom", project: "", pages: { records: "edit" } })).toEqual([{ field: "role", from: "viewer", to: "custom" }, { field: "project", from: null, to: "all" }, { field: "page", page: "records", from: "none", to: "edit" }]);
    expect(accessChanges({ role: "custom", project: null, pages: { records: "edit" } }, { role: "admin" })).toEqual([{ field: "role", from: "custom", to: "admin" }, { field: "project", from: "all", to: null }, { field: "page", page: "records", from: "edit", to: "none" }]);
    expect(changesOf({ action: "edited", old: { role: "viewer", project_scope: null, pages: { records: "none" } }, new: { role: "custom", project_scope: "all", pages: { records: "edit" } } })).toEqual(accessChanges({ role: "viewer" }, { role: "custom", project: "", pages: { records: "edit" } }));
  });
});
it("no screen asks for a role of its own again: a new isAdmin-only page must be decided", () => {
  // files that may use the old flags without asking can(): administrators' own pages and the shell
  const ok = ["Users.jsx", "SupervisorCards.jsx", "Compare.jsx", "WalletOverview.jsx"];
  const pages = readdirSync(new URL("../pages/", import.meta.url)).filter(f => f.endsWith(".jsx") && !ok.includes(f));
  expect(pages.filter(f => { const s = readFileSync(new URL(`../pages/${f}`, import.meta.url), "utf8"); return /isAdmin|isFleetManager|canEditShift/.test(s) && !/\bcan\(/.test(s); })).toEqual([]);
});
