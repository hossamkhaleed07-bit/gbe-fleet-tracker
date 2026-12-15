// Settlement dates (070) on the page side: the estimate, a set date winning, estimated
// settlements kept out of the period, what a range would change, and the Settlements workbook.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildSettlementsWorkbook, planSettlementDates } from "./petroSettlements";
import { ERROR_CODES } from "./petroWallet";
import { accountingView, currentSettlementDates, halfMonthEnd, prepareInvoices, settledInRange, settlementsView } from "./petroWalletData";

const inv = (id, date, code, cost, extra = {}) => ({ id, entry_date: date, cost, status: "Added", use_type: "DA Use", branch: "GBE-CRD-23", nid: `25900000${id}`.slice(0, 10), da_name: `Driver ${id}`, deduction_code: code, invoice_number: `INV-${id}`, updated_at: "2026-12-05T08:00:00Z", ...extra });
// Round 1 (invoices to 15 Nov) and round 2 (to 30 Nov), all edited on 5 Dec, no status history.
const RAW = [
  inv(11, "2026-11-03", "GBE-FD-LON-6783", 40),
  inv(12, "2026-11-12", "GBE-FD-LON-6783", 60.5, { nid: "2590000011", da_name: "Driver 11" }),   // one person per code, as live
  inv(13, "2026-11-15", "GBE-FD-LON-6784", 100),
  inv(14, "2026-11-20", "GBE-FD-LON-7359", 70),
  inv(15, "2026-11-30", "GBE-FD-LON-7359", 30.25),
  inv(16, "2026-11-02", "GBE-FD-LON-7360", 200, { use_type: "SUP Use", nid: null, da_name: null, branch: "GBE-CRD-9" }),
  inv(17, "2026-11-29", "GBE-FD-LON-7360", 50, { use_type: "SUP Use", nid: null, da_name: null, branch: "GBE-CRD-9" }),
  inv(18, "2026-11-25", null, 9),
  { id: 19, entry_date: "2026-11-21", cost: 15, status: "Being Processed", use_type: "DA Use", branch: "GBE-CRD-23", deduction_code: "GBE-FD-LON-7361" },
];
const ALL = prepareInvoices(RAW, []);
const byId = (all, id) => all.find(i => i.id === id);

describe("the estimate", () => {
  it("is the end of the half-month: the 15th or the last day of the month", () => {
    expect(["2026-11-01", "2026-11-15", "2026-11-16", "2026-11-30", "2026-02-20", "2028-02-16", "2026-12-31"].map(halfMonthEnd))
      .toEqual(["2026-11-15", "2026-11-15", "2026-11-30", "2026-11-30", "2026-02-28", "2028-02-29", "2026-12-31"]);
  });

  it("follows the code's LATEST invoice, never the last edit and never before an invoice", () => {
    expect([11, 12, 13, 14, 15, 16, 17].map(id => byId(ALL, id).settledOn))
      .toEqual(["2026-11-15", "2026-11-15", "2026-11-15", "2026-11-30", "2026-11-30", "2026-11-30", "2026-11-30"]);
    expect(byId(ALL, 18)).toMatchObject({ settledOn: "2026-11-30", estimated: true, dateSource: "estimate" });   // no code: its own date
    expect(byId(ALL, 19).settledOn).toBeNull();
  });
});

describe("a date set for the code", () => {
  const dates = [
    { id: 1, deduction_code: "GBE-FD-LON-6783", code_key: "GBE-FD-LON-6783", settled_on: "2026-11-20", set_by_email: "a@x" },
    { id: 2, deduction_code: "GBE-FD-LON-6783", code_key: "GBE-FD-LON-6783", settled_on: "2026-11-22", note: "bank date", set_by_email: "a@x" },
    { id: 3, deduction_code: "gbe-fd-lon-7359 ", settled_on: "2026-11-25" },   // before invoice 15 (30 Nov)
  ];
  it("the newest row wins, whatever the case and spaces", () => {
    const m = currentSettlementDates(dates);
    expect(m.get("GBE-FD-LON-6783")).toMatchObject({ date: "2026-11-22", rows: 2, note: "bank date" });
    expect(m.get("GBE-FD-LON-7359")).toMatchObject({ date: "2026-11-25", rows: 1 });
  });
  it("replaces the estimate; a date before an invoice keeps the invoice's date and is flagged", () => {
    const all = prepareInvoices(RAW, [], dates);
    expect(byId(all, 11)).toMatchObject({ settledOn: "2026-11-22", estimated: false, dateSource: "set", settledLate: false });
    expect(byId(all, 14)).toMatchObject({ settledOn: "2026-11-25", settledLate: false });
    expect(byId(all, 15)).toMatchObject({ settledOn: "2026-11-30", settledLate: true });

  });
  it("a set date beats the status history", () => {
    const all = prepareInvoices(RAW, [{ invoice_id: 11, changed_at: "2026-12-01T10:00:00Z", old_status: "Being Processed", new_status: "Added" }], dates);
    expect(byId(all, 11)).toMatchObject({ settledOn: "2026-11-22", dateSource: "set" });
    expect(byId(prepareInvoices(RAW, [{ invoice_id: 13, changed_at: "2026-12-01T10:00:00Z", old_status: "", new_status: "Added" }]), 13))
      .toMatchObject({ settledOn: "2026-12-01", dateSource: "status", estimated: false });
  });
});

describe("estimated settlements stay out of the period", () => {
  const STATEMENT = [{ row_date: "2026-11-01", row_kind: "opening_balance", entry_id: "o", money_in: 5000, money_out: 0, running_balance: 5000 }];
  it("1–15 Dec shows none of November's estimated settlements, and the balance does not drop", () => {
    expect(settledInRange(ALL, "2026-12-01", "2026-12-15")).toEqual({ tracked: [], before: [] });
    const dec = accountingView({ all: ALL, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15" });
    // only invoice 19 (Being Processed, 21 Nov) is still owed
    expect(dec.advances).toMatchObject({ start: 15, issued: 0, settled: 0, settledBefore: 0, end: 15, ok: true });
  });
  it("November: issued and in its own group; only the open advance is left at the end", () => {
    const nov = accountingView({ all: ALL, statement: STATEMENT, from: "2026-11-01", to: "2026-11-30" });
    expect(nov.advances).toMatchObject({ start: 0, issued: 574.75, settled: 0, settledBefore: 559.75, end: 15, ok: true, beforeCount: 8 });
  });
  it("with real dates set, the same invoices are settled in the period of the date", () => {
    const all = prepareInvoices(RAW, [], [{ id: 1, deduction_code: "GBE-FD-LON-7359", settled_on: "2026-12-05" }]);
    const dec = settledInRange(all, "2026-12-01", "2026-12-15");
    expect(dec.tracked.map(i => i.id)).toEqual([14, 15]);
    expect(settlementsView(all.filter(i => !i.estimated), "2026-12-01", "2026-12-15").rows).toMatchObject([{ code: "GBE-FD-LON-7359", date: "2026-12-05", source: "set", total: 100.25 }]);
  });
  it("one row per code with person, card and first/last invoice dates", () => {
    const v = settlementsView(ALL.filter(i => i.estimated), "2026-11-01", "2026-11-30");
    const r = v.rows.find(x => x.code === "GBE-FD-LON-7360");
    expect(r).toMatchObject({ first: "2026-11-02", last: "2026-11-29", count: 2, total: 250, estimated: true, source: "estimate", people: 1,
      person: { cardOnly: true, card: "GBE-CRD-9" }, cards: ["GBE-CRD-9"] });
    expect(v.total).toBe(559.75);
  });
});

describe("what setting a date would do", () => {
  const current = currentSettlementDates([{ id: 1, deduction_code: "GBE-FD-LON-6784", settled_on: "2026-11-20" }]);
  it("a range: the existing settled codes, the missing numbers, new / change / same", () => {
    const p = planSettlementDates(ALL, current, "GBE-FD-LON-6783", "6785", "2026-11-20");
    expect(p.rows.map(r => [r.code, r.count, r.total, r.last, r.status])).toEqual([
      ["GBE-FD-LON-6783", 2, 100.5, "2026-11-12", "new"], ["GBE-FD-LON-6784", 1, 100, "2026-11-15", "same"]]);
    expect(p.missing).toEqual(["GBE-FD-LON-6785"]);
    expect(p).toMatchObject({ needsReason: false, blocked: false, error: null });
    expect(planSettlementDates(ALL, current, "GBE-FD-LON-6783", "GBE-FD-LON-6784", "2026-11-21")).toMatchObject({ needsReason: true });
  });
  it("blocks a date before a code's latest invoice", () => {
    const p = planSettlementDates(ALL, current, "gbe-fd-lon-7359", "", "2026-11-29");
    expect(p.rows).toMatchObject([{ code: "GBE-FD-LON-7359", status: "before", last: "2026-11-30" }]);
    expect(p.blocked).toBe(true);
  });
  it("the same errors as the database", () => {
    expect(planSettlementDates(ALL, current, "GBE-FD-LON-6783", "XX-6784", "2026-11-20").error).toBe("PETRO_WALLET_CODE_RANGE_PREFIX");
    expect(planSettlementDates(ALL, current, "GBE-FD-LON-6784", "6783", "2026-11-20").error).toBe("PETRO_WALLET_CODE_RANGE_ORDER");
    expect(planSettlementDates(ALL, current, "GBE-FD-LON-1", "5000", "2026-11-20").error).toBe("PETRO_WALLET_CODE_RANGE_TOO_BIG");
    expect(planSettlementDates(ALL, current, "GBE-FD-LON-7361", "", "2026-11-20").error).toBe("PETRO_WALLET_SETTLEMENT_NO_CODES");   // not Added
    for (const c of ["PETRO_WALLET_CODE_RANGE_PREFIX", "PETRO_WALLET_CODE_RANGE_ORDER", "PETRO_WALLET_CODE_RANGE_TOO_BIG", "PETRO_WALLET_SETTLEMENT_NO_CODES",
      "PETRO_WALLET_SETTLEMENT_BEFORE_INVOICE", "PETRO_WALLET_CODE_REQUIRED"]) expect(ERROR_CODES).toContain(c);
  });
});

describe("the Settlements workbook", () => {
  const all = prepareInvoices(RAW, [], [{ id: 1, deduction_code: "GBE-FD-LON-6783", settled_on: "2026-11-20" }]);
  const model = { tracked: settlementsView(all.filter(i => !i.estimated), "2026-11-01", "2026-11-30"), before: settlementsView(all.filter(i => i.estimated), "2026-11-01", "2026-11-30") };
  const meta = { from: "2026-11-01", to: "2026-11-30", by: "someone@example.com", at: "2026-12-14 10:00 (Riyadh)" };
  const wb = buildSettlementsWorkbook(ExcelJS, model, { ...meta, isAdmin: false });
  const ws = wb.getWorksheet("Settlements"); const w2 = wb.getWorksheet("Invoices");
  const val = (c) => (c.value && typeof c.value === "object" && "result" in c.value ? c.value.result : c.value);
  const rowOf = (sheet, label) => { let n = null; sheet.eachRow((r, i) => { if (n == null && r.getCell(1).value === label) n = i; }); return n; };

  it("two sheets; one row per code with the asked columns; NID masked for non-admins", () => {
    expect(wb.worksheets.map(w => w.name)).toEqual(["Settlements", "Invoices"]);
    expect(ws.getRow(6).values.slice(1, 11)).toEqual(["Deduction Code", "Person", "NID", "Card", "Invoices", "First Invoice Date", "Last Invoice Date", "Settlement Date", "Estimated", "Amount"]);
    const r = ws.getRow(7);
    expect([r.getCell(1).value, r.getCell(2).value, r.getCell(3).value, r.getCell(5).value, r.getCell(9).value, r.getCell(10).value])
      .toEqual(["GBE-FD-LON-6783", "Driver 11", "••••0011", 2, "No", 100.5]);
    expect(r.getCell(8).value.toISOString().slice(0, 10)).toBe("2026-11-20");
    expect(buildSettlementsWorkbook(ExcelJS, model, { ...meta, isAdmin: true }).getWorksheet("Settlements").getRow(7).getCell(3).value).toBe("2590000011");
  });

  it("a Total row with SUM / COUNT formulas and the two groups", () => {
    const t = rowOf(ws, "Total");
    expect(ws.getCell(t, 10).value.formula).toBe("SUM(J7:J11)");
    expect(ws.getCell(t, 5).value.formula).toBe("SUM(E7:E11)");
    expect(ws.getCell(t, 2).value.formula).toBe("COUNTA(A7:A11)&\" codes\"");
    expect([val(ws.getCell(t, 10)), val(ws.getCell(t, 5)), val(ws.getCell(t, 2))]).toEqual([559.75, 8, "5 codes"]);
    const yes = ws.getCell(t + 2, 10).value;
    expect(yes.formula).toBe("SUMIFS(J7:J11,I7:I11,\"Yes\")");
    expect([val(ws.getCell(t + 1, 10)), yes.result]).toEqual([100.5, 459.25]);
  });

  it("sheet 2 has every invoice; each code and the total check against it", () => {
    expect(w2.getRow(6).values.slice(1)).toEqual(["Deduction Code", "Invoice No.", "Invoice Date", "Use Type", "Amount"]);
    let n = 0; w2.eachRow((r, i) => { if (i > 6 && r.getCell(1).value !== "Total") n += 1; });
    expect(n).toBe(8);
    const r7 = ws.getRow(7);
    expect(r7.getCell(11).value.formula).toBe("COUNTIF(Invoices!$A$7:$A$14,A7)");
    expect(r7.getCell(12).value.formula).toBe("SUMIF(Invoices!$A$7:$A$14,A7,Invoices!$E$7:$E$14)");
    for (let i = 7; i <= 11; i++) expect(val(ws.getCell(i, 13))).toBe("OK");
    expect(val(ws.getCell(rowOf(ws, "Total"), 13))).toBe("OK");
    expect(val(w2.getCell(rowOf(w2, "Total"), 5))).toBe(559.75);
    expect(ws.getCell(rowOf(ws, "(no code)"), 11).value.formula).toContain("A");   // the no-code row checks too
  });
});
