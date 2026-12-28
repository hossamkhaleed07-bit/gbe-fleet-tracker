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

describe("the list", () => {
  const rows = [row(), row({ settlement_id: "s2", status: "resubmitted", card: "GBE-CRD-22", supervisor_id: "b", supervisor_name: "Test B" }, { invoice_number: "900000101" }),
    row({ settlement_id: "s3", status: "returned" }), row({ settlement_id: "s4", status: "approved", submitted_at: "2026-12-30T22:30:00Z" }), row({ settlement_id: "s5", status: "closed", invoice: null })];
  const ids = (f) => S.filterReview(rows, f).map(r => r.settlement_id);
  it("filters: waiting is both submitted and sent again", () => {
    expect(ids({})).toEqual(["s1", "s2"]);
    expect(ids({ status: "returned" })).toEqual(["s3"]);
    expect(ids({ status: "all" })).toHaveLength(5);
    expect(ids({ status: "all", supervisor: "b" })).toEqual(["s2"]);
    expect(ids({ status: "all", card: "GBE-CRD-22" })).toEqual(["s2"]);
    expect(ids({ q: "#900000101" })).toEqual(["s2"]);
    expect(ids({ q: "1000000001" })).toEqual(["s1", "s2"]);
    expect(ids({ status: "closed", q: "900000108" })).toEqual(["s5"]);      // a deleted invoice is found by its copy
  });
  it("the date sent is the Riyadh day", () => {
    expect(ids({ status: "all", date: "2026-12-31" })).toEqual(["s4"]);      // 22:30 UTC = 01:30 in Riyadh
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
    expect(S.cardDifferences([held(9)], [], "2026-12-28").nobody).not.toContain(9);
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
