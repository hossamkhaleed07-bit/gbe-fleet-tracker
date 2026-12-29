import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ sb: {} }));
const S = await import("./supervisorSettlements");
const { SUPERVISOR_SETTLEMENTS_I18N: I18N } = await import("./i18nSupervisorSettlements");
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const MIGRATION = read("../../supabase/migrations/077_supervisor_portal.sql");

const row = (over = {}, invoice = {}) => ({
  settlement_id: "s1", invoice_id: "i1", status: "submitted", version: 1, supervisor_id: "a", supervisor_name: "Test A", card: "GBE-CRD-9", proposed_nid: "1000000001",
  submitted_at: "2026-12-30T07:12:00Z", flags: [], changed_fields: [], original: { invoice_number: "900000108", cost: 72 }, invoice: { invoice_number: "900000108", cost: 72, ...invoice }, ...over,
});

const unsent = (id, state, over = {}, invoice = {}) => ({ invoice_id: id, state, problem: null, supervisor_id: "a", supervisor_name: "Test A", supervisor_active: true, card: "GBE-CRD-9", driver_name: null,
  invoice: { invoice_number: `U-${id}`, entry_date: "2026-12-28", cost: 10.1, ...invoice }, ...over });

describe("the months to choose from", () => {
  it("from the first card held to this month, newest first; this month when there are no cards", () => {
    expect(S.monthsOf([{ valid_from: "2027-01-05" }, { valid_from: "2026-11-30" }], "2027-02-01")).toEqual(["2027-02-01", "2027-01-01", "2026-12-01", "2026-11-01"]);
    expect(S.monthsOf([], "2026-12-28")).toEqual(["2026-12-01"]);
  });
});
describe("the list", () => {
  const REVIEW = [
    row({ invoice_id: "s1", directory_state: "found", directory_name: "KNOWN DRIVER", proposed_use_type: "DA Use" }, { entry_date: "2026-12-30" }),
    row({ invoice_id: "s2", status: "resubmitted", card: "GBE-CRD-22", supervisor_id: "b", supervisor_name: "Test B", proposed_use_type: "SUP Use" }, { invoice_number: "900000101", entry_date: "2026-12-29" }),
    row({ invoice_id: "s3", status: "returned" }, { entry_date: "2026-12-27" }), row({ invoice_id: "s4", status: "approved" }, { entry_date: "2026-12-27" }),
    row({ invoice_id: "s5", status: "approved" }, { entry_date: "2026-12-31" }), row({ invoice_id: "s6", status: "closed", invoice: null, original: { invoice_number: "900000108", cost: 72, entry_date: "2026-12-28" } })];
  const UNSENT = [unsent("u1", "not_sent", {}, { entry_date: "2026-12-29" }), unsent("u2", "not_sent", {}, { entry_date: "2026-12-27" }), unsent("u3", "hidden", { problem: "no_holder", supervisor_id: null, supervisor_name: null }),
    unsent("u4", "office", { driver_name: "OFFICE DRIVER" }), unsent("u5", "not_sent", { supervisor_id: "b", supervisor_name: "Test B", supervisor_active: false }, { cost: 0.2 }), unsent("s1", "not_sent")];
  const rows = S.mergeRows(REVIEW, UNSENT), ids = (f) => S.filterRows(rows, f).map(r => r.invoice_id);
  it("waiting first, then what is still to do (oldest first), then the finished (newest first); sent while loading appears once, as sent", () => {
    expect(ids({})).toEqual(["s1", "s2", "u3", "s3", "u2", "u5", "u1", "s5", "s4", "u4", "s6"]);
    expect(rows[0].status).toBe("submitted");
  });
  it("filters by status, supervisor, card, number, NID and driver", () => {
    expect(ids({ status: "waiting" })).toEqual(["s1", "s2"]);
    expect(ids({ status: "not_sent", supervisor: "b" })).toEqual(["u5"]);
    expect(ids({ card: "GBE-CRD-22" })).toEqual(["s2"]);
    expect(ids({ q: "#900000101" })).toEqual(["s2"]);
    expect(ids({ q: "1000000001", status: "waiting" })).toEqual(["s1", "s2"]);
    expect(ids({ q: "known dr" })).toEqual(["s1"]);
    expect(ids({ status: "closed", q: "900000108" })).toEqual(["s6"]);      // a deleted invoice is found by its copy
  });
  it("the date range is on the invoice date, both days included", () => {
    expect(ids({ from: "2026-12-29", to: "2026-12-30" })).toEqual(["s1", "s2", "u1"]);
    expect(ids({ to: "2026-12-27" })).toEqual(["s3", "u2", "s4"]);
  });
  it("counts follow the other filters, not the status", () => {
    expect(S.statusCounts(rows, { status: "closed" })).toEqual({ all: 11, waiting: 2, hidden: 1, returned: 1, not_sent: 3, approved: 2, changed: 0, office: 1, closed: 1 });
    expect(S.statusCounts(rows, { supervisor: "b" })).toMatchObject({ all: 2, waiting: 1, not_sent: 1, approved: 0 });
  });
  it("not sent yet by supervisor: count and SAR for the chosen dates, the most first", () => {
    expect(S.unsentBySupervisor(rows)).toEqual([{ id: "a", name: "Test A", active: true, invoices: 2, total: 20.2 }, { id: "b", name: "Test B", active: false, invoices: 1, total: 0.2 }]);
    expect(S.unsentBySupervisor(rows, { from: "2026-12-29", status: "closed", q: "x" })).toEqual([{ id: "a", name: "Test A", active: true, invoices: 1, total: 10.1 }]);
  });
  it("the driver: directory name, the supervisor himself, the office's, or why there is none", () => {
    const d = Object.fromEntries(rows.map(r => [r.invoice_id, S.driverOf(r)]));
    expect([d.s1, d.s2, d.u4, d.u1]).toEqual([{ state: "found", name: "KNOWN DRIVER" }, { state: "found", name: "Test B" }, { state: "found", name: "OFFICE DRIVER" }, { state: "none" }]);
    expect(S.driverOf(row({ directory_state: "missing", proposed_use_type: "DA Use" }))).toEqual({ state: "missing" });
  });
  it("an unsent invoice never counts as waiting and has nothing to approve", () => {
    for (const r of rows.filter(r => !r.settlement_id)) expect([S.isWaiting(r), r.settlement_id]).toEqual([false, undefined]);
  });
  it("changed after approval: still approved, found by its own filter, and only on an approved one", () => {
    const c = { fields: ["cost"], sent: { cost: 72 }, now: { cost: 80 } };
    const marked = S.withChanges(REVIEW, [{ invoice_id: "s4", ...c }, { invoice_id: "s3", ...c }]);
    expect(marked.filter(r => r.changed).map(r => [r.invoice_id, r.status, r.changed.now.cost])).toEqual([["s4", "approved", 80]]);
    expect(S.filterRows(marked, { status: "changed" }).map(r => r.invoice_id)).toEqual(["s4"]);
    expect(S.statusCounts(marked, {})).toMatchObject({ approved: 2, changed: 1 });
    expect(S.STATUS_CHOICES.filter(k => !I18N.ar.filters[k] || !I18N.en.filters[k])).toEqual([]);
  });
  it("only choices that exist", () => expect(S.reviewOptions(rows)).toEqual({ supervisors: [["a", "Test A"], ["b", "Test B"]], cards: ["GBE-CRD-9", "GBE-CRD-22"] }));
  it("the start date comes from the settings: it is not written in the screens", () => {
    for (const f of ["./supervisorSettlements.js", "../pages/SupervisorSettlements.jsx", "../pages/SupervisorCards.jsx", "../components/SupervisorDialogs.jsx"]) expect(read(f)).not.toMatch(/2026-12-2\d/);
  });
  it("says before the click why approval would be refused", () => {
    expect(S.approvalBlock(row())).toBeNull();
    expect(S.approvalBlock(row({ changed_fields: ["cost"], flags: ["invoice_changed"] }))).toBe("changed");
    expect(S.approvalBlock(row({ changed_fields: ["status"] }, { status: "Added" }))).toBe("settled");
    expect(S.approvalBlock(row({}, { deduction_code: "X-1" }))).toBe("settled");
    expect(S.approvalBlock(row({ flags: ["invoice_deleted"], invoice: null }))).toBe("deleted");
    expect(S.approvalBlock(row({ flags: ["own_nid", "warning_accepted"] }))).toBeNull();   // flags inform, they do not block
  });
});

describe("cards", () => {
  it("reads a card number however it is typed", () => {
    for (const v of ["GBE-CRD-9", "gbe-crd -9", " 9 ", "GBE-CRD-09", 9]) expect(S.cardNo(v)).toBe(9);
    for (const v of ["", null, "FDP", "0", "-3", "9x", "Supervisor"]) expect(S.cardNo(v)).toBeNull();
    expect(S.cardNo("G B E-2")).toBe(2);
  });
  const held = (n, from = "2026-12-29", to = null) => ({ card_no: n, supervisor_id: "a", valid_from: from, valid_to: to });
  it("where the table and the project reports' list differ", () => {
    const d = S.cardDifferences([held(9), held(98), held(1), held(22, "2026-12-29", "2026-12-31")],
      [{ problem: "no_holder", card: "GBE-CRD-22", cost: 50.5 }, { problem: "other_nid", card: "GBE-CRD-23", cost: 9 }], "2027-01-02");
    expect(d.unlisted).toEqual([98]);
    expect(d.project).toEqual([1]);
    expect(d.nobody).toContain(22);
    expect(d.nobody).not.toContain(9);
    expect([d.nobodyInvoices, d.nobodyTotal]).toEqual([1, 50.5]);
  });
  it("before the start date, a card held from the start date is not reported", () => {
    expect(S.cardDifferences([held(9)], [], "2026-12-28", "2026-12-29").nobody).not.toContain(9);
  });
  it("invoices without a status, by half month, supervisors' cards only", () => {
    const inv = (entry_date, internal_number, branch, cost) => ({ entry_date, internal_number, branch, cost });
    expect(S.unclassifiedByPeriod([inv("2026-12-29", "GBE-CRD-9", "FDP", 10.1), inv("2026-12-31", null, "gbe-crd-98", 5), inv("2027-01-03", "GBE-CRD-9", "", 7), inv("2026-12-30", "GBE-CRD-1", "", 99),
      inv("2026-12-30", null, "FDP", 99)], [held(98)])).toEqual([{ from: "2026-12-16", invoices: 2, total: 15.1 }, { from: "2027-01-01", invoices: 1, total: 7 }]);
  });
});

describe("accounts", () => {
  it("state", () => {
    expect(S.accountState({ user_id: null, is_active: false, must_change_password: true })).toBe("none");
    expect(S.accountState({ user_id: "u", is_active: true, must_change_password: true })).toBe("first");
    expect(S.accountState({ user_id: "u", is_active: true, must_change_password: false })).toBe("active");
    expect(S.accountState({ user_id: "u", is_active: false, must_change_password: false })).toBe("inactive");
  });
  it("times are Riyadh's, written as in the design", () => {
    expect(S.fmtAt("2026-12-30T07:12:00Z", "ar")).toBe("30 ديسمبر 10:12 ص");
    expect(S.fmtAt("2026-12-30T07:12:00Z", "en")).toBe("30 December 10:12 am");
  });
  it("NID: ten digits, Arabic digits too", () => {
    expect(S.nidDigits(" ٢٠٠٠٠٠٠٠٠١ ")).toBe("2000000001");
    expect(S.nidOk("200000000")).toBe(false);
  });
  it("the accounts function: not deployed, a known error, anything else", async () => {
    expect(await S.functionError(new Error("Failed to send"))).toEqual({ message: "ACCOUNTS_NOT_DEPLOYED" });
    expect(await S.functionError({ context: { status: 404 } })).toEqual({ message: "ACCOUNTS_NOT_DEPLOYED" });
    expect(await S.functionError({ context: { status: 409, json: async () => ({ error: "SUP_PORTAL_ALREADY_LINKED" }) } })).toEqual({ message: "SUP_PORTAL_ALREADY_LINKED" });
    expect(await S.functionError({ context: { status: 500, json: async () => { throw new Error("x"); } } })).toEqual({ message: "ACCOUNTS_FAILED" });
  });
});

describe("messages", () => {
  const paths = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? paths(v, `${p}${k}.`) : [`${p}${k}`])).sort();
  it("Arabic and English have the same keys", () => expect(paths(I18N.ar)).toEqual(paths(I18N.en)));
  it("every status has a filter, a label and a colour", () => {
    for (const g of S.GROUPS) expect(I18N.ar.filters[g], g).toBeTruthy();
    for (const k of Object.keys(S.PILL)) expect(I18N.ar.status[k], k).toBeTruthy();
    for (const k of ["not_sent", "hidden", "office"]) expect(I18N.ar.unsent[k], k).toBeTruthy();
  });
  it("every error an admin function of 077 raises has a message", () => {
    const adminPart = MIGRATION.slice(MIGRATION.indexOf("-- 6) The admin's functions"), MIGRATION.indexOf("-- 8) Sign-in"));
    const raised = new Set([...adminPart.matchAll(/raise exception '(SUP_PORTAL_\w+)'/g)].map(m => m[1]).concat("SUP_PORTAL_ADMIN_ONLY"));
    expect(raised.size).toBeGreaterThan(15);
    for (const code of [...raised, ...S.ERROR_CODES]) {
      expect(S.settlementError({ message: code })).toMatchObject({ key: code });
      expect(I18N.ar.errors[code], code).toBeTruthy();
    }
  });
  it("077 missing, and anything unknown", () => {
    expect(S.settlementError({ message: "Could not find the function public.supervisor_admin_review in the schema cache" }).key).toBe("NOT_INSTALLED");
    expect(S.settlementError({ message: "boom" }).key).toBe("UNKNOWN");
    expect(S.settlementError(null)).toBeNull();
  });
});
