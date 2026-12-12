// Service invoices (068) in the browser: the form's line check, which adjustments can be
// reversed, Fuel and Services as two lines in every total, and the 068 error codes.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ERROR_CODES, periodSummary, reversibleAdjustments, serviceLinesCheck } from "./petroWallet";
import { accountingView, dailyStatement, groupLedger, prepareServices, servicesView, walletLedger } from "./petroWalletData";

const RECEIPT_LINES = [
  { description: "Shell Rimula 15W40", quantity: "9", before_vat: "121.140", vat: "18.171", total: "139.311" },
  { description: "Service fee", quantity: "1", before_vat: "19.800", vat: "2.970", total: "" },
  { description: "Oil filter Mitsubishi ME227821", quantity: "1", before_vat: "71.000", vat: "10.650", total: "81.650" },
  { description: "", quantity: "1", before_vat: "", vat: "", total: "" },
];

describe("the form's lines", () => {
  it("receipt 317652: 211.940 + 31.791 = 243.731; an empty total is worked out; empty rows skipped", () => {
    const c = serviceLinesCheck(RECEIPT_LINES);
    expect([c.subtotal, c.vat, c.total, c.lines.length, c.errors]).toEqual([211.94, 31.791, 243.731, 3, []]);
    expect(c.lines[1].total).toBe(22.77);
  });
  it("a total that does not add up, a missing description, 4 decimals", () => {
    const c = serviceLinesCheck([
      { description: "x", quantity: "1", before_vat: "10", vat: "1.5", total: "11" },
      { description: "", quantity: "1", before_vat: "10", vat: "", total: "" },
      { description: "y", quantity: "1", before_vat: "1.2345", vat: "", total: "" },
    ]);
    expect(c.errors).toEqual([
      { line: 1, code: "PETRO_SERVICE_LINE_TOTAL_MISMATCH" }, { line: 2, code: "PETRO_SERVICE_LINE_INVALID" }, { line: 3, code: "PETRO_SERVICE_LINE_INVALID" },
    ]);
  });
});

describe("which adjustment the invoice replaces", () => {
  const entries = [
    { id: "a", entry_type: "adjustment", amount: -243.73, entry_date: "2026-12-08", note: "fee" },
    { id: "b", entry_type: "adjustment", amount: -34.5, entry_date: "2026-11-01", note: "smart cards" },
    { id: "c", entry_type: "adjustment", amount: -243.73, entry_date: "2026-11-20", note: "older" },
    { id: "d", entry_type: "recharge", amount: 243.73, entry_date: "2026-12-08" },
  ];
  it("same amount to the halala, same date first; recharges never", () => {
    expect(reversibleAdjustments(entries, 243.731, "2026-12-08").map(e => e.id)).toEqual(["a", "c"]);
  });
  it("not one already reversed, and not a reversal itself", () => {
    const after = [...entries, { id: "r", entry_type: "adjustment", amount: 243.73, entry_date: "2026-12-08", reverses_entry_id: "a" }];
    expect(reversibleAdjustments(after, 243.731, "2026-12-08").map(e => e.id)).toEqual(["c"]);
  });
});

// The 8 Dec day as the database statement returns it after the fix.
const STATEMENT = [
  { row_date: "2026-12-01", row_kind: "opening_balance", entry_id: "o", money_in: 1000, money_out: 0, running_balance: 1000 },
  { row_date: "2026-12-08", row_kind: "adjustment", entry_id: "a", note: "fee", money_in: 0, money_out: 243.73, running_balance: 756.27 },
  { row_date: "2026-12-08", row_kind: "adjustment", entry_id: "r", note: "reversal", money_in: 243.73, money_out: 0, running_balance: 1000 },
  { row_date: "2026-12-08", row_kind: "invoices", invoice_count: 1, money_in: 0, money_out: 100, running_balance: 900 },
  { row_date: "2026-12-08", row_kind: "services", entry_id: "s1", request_number: "317652", payment_reference: "DXA-3502", method: "oil_change", money_in: 0, money_out: 243.731, running_balance: 656.269 },
];
const ALL = [{ id: "f1", date: "2026-12-08", cost: 100, kind: "company", cls: "project", branch: "FDP" }];

describe("Fuel and Services, two lines everywhere", () => {
  it("period summary", () => {
    const ps = periodSummary(STATEMENT, "2026-12-01", "2026-12-15");
    expect([ps.fuel, ps.services, ps.spent, ps.serviceCount, ps.adjustments, ps.closing]).toEqual([100, 243.731, 343.731, 1, 0, 656.269]);
  });
  it("the day: the wrong adjustment and its reversal cancel out", () => {
    const [d] = dailyStatement(STATEMENT, "2026-12-08", "2026-12-08", "2026-12-08");
    expect([d.opening, d.adjustments, d.fuel, d.services, d.spent, d.closing, d.serviceCount]).toEqual([1000, 0, 100, 243.731, 343.731, 656.269, 1]);
  });
  it("accounting: Total Spent = company + advances + services, and the wallet closes", () => {
    const acc = accountingView({ all: ALL, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15", loadedTo: "2026-12-08" });
    expect([acc.spent.total, acc.spent.company, acc.spent.services, acc.spent.ok, acc.wallet.ok]).toEqual([343.731, 100, 243.731, true, true]);
  });
  it("ledger: the service invoice is a row of its own and lowers the balance", () => {
    const l = walletLedger({ all: ALL, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15", opening: 1000, advancesStart: 0 });
    const svc = l.rows.find(r => r.type === "service");
    expect([svc.ref, svc.plate, svc.credit]).toEqual(["317652", "DXA-3502", 243.731]);
    expect(l.closing).toBe(656.269);
    expect(groupLedger(l, "day").find(g => g.key === "2026-12-08").services).toBe(243.731);
  });
  it("services view: by project and card; voided ones do not count", () => {
    const list = prepareServices([
      { id: "s1", invoice_date: "2026-12-08", receipt_number: "317652", vehicle_plate: "DXA-3502", service_type: "oil_change", project: "FDP", card: null, subtotal: 211.94, vat: 31.791, total: 243.731 },
      { id: "s2", invoice_date: "2026-12-09", receipt_number: "2", vehicle_plate: "X", service_type: "other", project: "ADM", card: "GBE-CRD-4", subtotal: 10, vat: 1.5, total: 11.5 },
      { id: "s3", invoice_date: "2026-12-09", receipt_number: "3", vehicle_plate: "X", service_type: "other", project: "ADM", card: null, subtotal: 50, vat: 0, total: 50 },
    ], [{ invoice_id: "s1", line_no: 1, description: "oil", quantity: 9, before_vat: 121.14, vat: 18.171, total: 139.311 }],
    [{ invoice_id: "s3", reason: "wrong" }]);
    const v = servicesView(list, "2026-12-01", "2026-12-15");
    expect([v.count, v.total, v.oilChange, v.other, v.voided.length]).toEqual([2, 255.231, 243.731, 11.5, 1]);
    expect(v.projects.map(p => [p.key, p.total])).toEqual([["FDP", 243.731], ["ADM", 11.5]]);
    expect(v.cards.map(p => [p.key, p.total])).toEqual([["", 243.731], ["GBE-CRD-4", 11.5]]);
    expect(list[0].lines[0].total).toBe(139.311);
  });
});

it("every PETRO_* code raised by 068 is known", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../supabase/migrations/068_petroapp_service_invoices.sql", import.meta.url)), "utf8");
  const raised = new Set([...sql.matchAll(/raise exception '(PETRO_[A-Z_]+)/g)].map(m => m[1]));
  expect(raised.size).toBeGreaterThan(20);
  expect([...raised].filter(c => !ERROR_CODES.includes(c))).toEqual([]);
});
