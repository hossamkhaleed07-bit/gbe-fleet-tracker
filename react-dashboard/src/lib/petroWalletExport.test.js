// Accounting statement and the full workbook: the three equations close on data shaped
// like the real wallet, and every total in the workbook equals the page's.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { accountingView, advancesAging, advancesOpenOn, companyCostView, groupDetail, groupLedger, groupTotals, prepareInvoices, walletLedger, weekStart } from "./petroWalletData";
import { buildWalletWorkbook, exportFileName, nidText, walletExportModel } from "./petroWalletExport";

// Fake invoices (made-up NIDs), like fuel_invoice_records.
const RAW = [
  { id: 1, entry_date: "2026-09-20", cost: 70, status: "Being Processed", use_type: "LH use", branch: "LH", nid: "2590000033" }, // before the wallet
  { id: 2, entry_date: "2026-11-02", cost: 100, status: "Not Required", use_type: "FDP use", branch: "FDP", invoice_number: "INV-2" },
  { id: 3, entry_date: "2026-11-03", cost: 50.15, status: "Being Processed", use_type: "DA Use", branch: "FDP", card_type: "GBE-CRD-9", nid: "2590000011", da_name: "Ali K." },
  { id: 4, entry_date: "2026-11-04", cost: 80, status: "Being Processed", use_type: "SUP Use", branch: "GBE-CRD-23" },
  { id: 5, entry_date: "2026-11-05", cost: 40, status: "Added", use_type: "DA Use", branch: "GBE-CRD-23", nid: "2590000022", da_name: "Sami R.", deduction_code: "GBE-FD-0001", updated_at: "2026-11-20T10:00:00Z" },
  { id: 6, entry_date: "2026-11-06", cost: 60.1, status: "Being Processed", use_type: "DA Use", branch: "GBE-CRD-23", nid: "2590000022", da_name: "Sami R." },
  { id: 7, entry_date: "2026-11-06", cost: 30.2, status: "Not Required", use_type: "GBE Vehicle", branch: "GBE-CRD-23" },
  { id: 8, entry_date: "2026-11-07", cost: 20, status: "Not Required", use_type: "SUP Use", branch: "GBE-CRD-9" },
  { id: 9, entry_date: "2026-11-07", cost: 12.35, status: "Not Required", use_type: "Management Use", branch: "Management" },
  { id: 10, entry_date: "2026-11-20", cost: 35, status: "Added", use_type: "DA Use", branch: "GBE-CRD-9", nid: "2590000044", deduction_code: "GBE-FD-0002", updated_at: "2026-12-05T08:00:00Z" },
  { id: 11, entry_date: "2026-12-02", cost: 25, status: "", use_type: "DA Use", branch: "GBE-CRD-23" },
  { id: 12, entry_date: "2026-12-03", cost: 44.4, status: "Not Required", use_type: "ADM use", branch: "ADM" },
];
// Invoice 5 became Added on 2 Dec (Riyadh) after tracking started; invoice 10 before, with no
// date set: estimated (30 Nov), so it is issued and "settled before tracking" in November.
const HISTORY = [{ invoice_id: 5, changed_at: "2026-12-01T21:30:00Z", old_status: "Being Processed", new_status: "Added" }];
const ENTRIES = [
  { id: "o", entry_type: "opening_balance", amount: "1000", entry_date: "2026-11-01" },
  { id: "r1", entry_type: "recharge", amount: "500", entry_date: "2026-11-10", request_number: "R1", created_at: "1" },
  { id: "j", entry_type: "adjustment", amount: "-20", entry_date: "2026-11-12", note: "fee" },
  { id: "r2", entry_type: "recharge", amount: "300.5", entry_date: "2026-12-01", request_number: "R2", created_at: "2" },
];
const ALL = prepareInvoices(RAW, HISTORY);

// The statement as 066 builds it: entries, one invoices row per day from the opening, running balance.
function statementOf(entries, invoices, opening = "2026-11-01") {
  const rows = entries.map(e => {
    const a = Number(e.amount);
    return { row_date: e.entry_date, row_kind: e.entry_type, entry_id: e.id, request_number: e.request_number, note: e.note, money_in: a > 0 ? a : 0, money_out: a < 0 ? -a : 0 };
  });
  const byDay = new Map();
  for (const i of invoices) if (i.date >= opening) byDay.set(i.date, [...(byDay.get(i.date) || []), i]);
  for (const [d, l] of byDay) rows.push({ row_date: d, row_kind: "invoices", money_in: 0, money_out: l.reduce((n, i) => n + Math.round(i.cost * 100), 0) / 100, invoice_count: l.length });
  const rank = { opening_balance: 0, recharge: 1, adjustment: 1, invoices: 2 };
  rows.sort((a, b) => a.row_date.localeCompare(b.row_date) || rank[a.row_kind] - rank[b.row_kind]);
  let bal = 0;
  for (const r of rows) { bal += Math.round(r.money_in * 100) - Math.round(r.money_out * 100); r.running_balance = bal / 100; }
  return rows;
}
const STATEMENT = statementOf(ENTRIES, ALL);
const SUMMARY = { today: "2026-12-06", invoices_loaded_to: "2026-12-05", opening_date: "2026-11-01" };

describe("the three equations", () => {
  it("November: wallet, spent and advances all close", () => {
    const v = accountingView({ all: ALL, statement: STATEMENT, from: "2026-11-01", to: "2026-11-30", loadedTo: "2026-12-05" });
    expect(v.wallet).toMatchObject({ opening: 1000, recharges: 480, spent: 427.8, closing: 1052.2, calc: 1052.2, ok: true });
    expect(v.spent).toMatchObject({ total: 427.8, company: 162.55, issued: 265.25, unclassified: 0, ok: true });
    // start: the September advance; settled: none in November (5 is settled 2 Dec); 10 has an
    // estimated date: its own group in its invoice's period, never open
    expect(v.advances).toMatchObject({ start: 70, issued: 265.25, settled: 0, settledBefore: 35, end: 300.25, ok: true, beforeCount: 1 });
    expect(v.before.map(i => i.id)).toEqual([10]);
  });

  it("1–15 Dec: a tracked settlement counts; an estimated one from November is not there", () => {
    const v = accountingView({ all: ALL, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15", loadedTo: "2026-12-05" });
    expect(v.wallet).toMatchObject({ opening: 1052.2, recharges: 300.5, spent: 69.4, closing: 1283.3, ok: true });
    expect(v.spent).toMatchObject({ company: 44.4, issued: 25, ok: true });
    expect(v.advances).toMatchObject({ start: 300.25, issued: 25, settled: 40, settledBefore: 0, end: 285.25, ok: true, settledCount: 1, beforeCount: 0 });
    expect(v.tracked.map(i => i.id)).toEqual([5]);
    expect(v.before).toEqual([]);
  });

  it("a real date set for the code: owed until then and settled in that period", () => {
    const all = prepareInvoices(RAW, HISTORY, [{ id: 1, deduction_code: "gbe-fd-0002 ", settled_on: "2026-12-05" }]);
    expect(all.find(i => i.id === 10)).toMatchObject({ settledOn: "2026-12-05", estimated: false, dateSource: "set" });
    const nov = accountingView({ all, statement: STATEMENT, from: "2026-11-01", to: "2026-11-30" });
    expect(nov.advances).toMatchObject({ settled: 0, settledBefore: 0, end: 335.25, ok: true });
    const dec = accountingView({ all, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15" });
    expect(dec.advances).toMatchObject({ start: 335.25, settled: 75, settledBefore: 0, end: 285.25, ok: true, settledCount: 2 });
    expect(advancesOpenOn(all, "2026-12-04")).toBe(320.25);
    expect(advancesOpenOn(all, "2026-12-05")).toBe(285.25);
  });

  it("an unrecognised status breaks the spent equation by its amount", () => {
    const all = prepareInvoices([...RAW, { id: 99, entry_date: "2026-11-08", cost: 15, status: "Rejected?", use_type: "GBE Vehicle", branch: "G B E-2" }], HISTORY);
    const v = accountingView({ all, statement: statementOf(ENTRIES, all), from: "2026-11-01", to: "2026-11-30" });
    expect(v.wallet.ok).toBe(true);
    expect(v.spent).toMatchObject({ unclassified: 15, ok: false });
    expect(v.spent.total - v.spent.sum).toBeCloseTo(15, 2);
  });

  it("an advance is owed from its date until it is settled", () => {
    expect(advancesOpenOn(ALL, "2026-11-04")).toBe(200.15); // 70 + 50.15 + 80
    expect(advancesOpenOn(ALL, "2026-12-02")).toBe(285.25); // 5 settled on 2 Dec, 11 issued; 10 (estimated) never open
    expect(advancesOpenOn(ALL, "2026-11-25")).toBe(300.25); // 10 does not move the balance on any day
  });
});

describe("ledger, company cost, aging", () => {
  const acc = accountingView({ all: ALL, statement: STATEMENT, from: "2026-11-01", to: "2026-11-30", loadedTo: "2026-12-05" });
  it("every movement; the running balances end at the closing balance and advances at end", () => {
    const l = walletLedger({ all: ALL, statement: STATEMENT, from: "2026-11-01", to: "2026-11-30", opening: acc.wallet.opening, advancesStart: acc.advances.start });
    expect(l.rows[0]).toMatchObject({ type: "opening", balance: 1000, advances: 70 });
    expect(l.rows.map(r => r.type)).toEqual(["opening", "company", "advance", "advance", "advance", "advance", "company", "company", "company", "recharge", "adjustment", "advance", "settledBefore"]);
    expect(l).toMatchObject({ debit: 500, credit: 447.8, closing: acc.wallet.closing, advancesEnd: acc.advances.end, settled: 0, settledBefore: 35 });
    // the estimated settlement is on the invoice's own day: the balance after that day is unchanged
    expect(l.rows.at(-1)).toMatchObject({ date: "2026-11-20", advances: l.rows.at(-3).advances });
  });
  it("December: the settlement lowers the advances balance, not the wallet", () => {
    const dec = accountingView({ all: ALL, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15", loadedTo: "2026-12-05" });
    const l = walletLedger({ all: ALL, statement: STATEMENT, from: "2026-12-01", to: "2026-12-15", opening: dec.wallet.opening, advancesStart: dec.advances.start });
    expect(l.rows.map(r => r.type)).toEqual(["opening", "recharge", "advance", "settled", "company"]);
    expect(l).toMatchObject({ settled: 40, settledBefore: 0, closing: dec.wallet.closing, advancesEnd: dec.advances.end, debit: 300.5, credit: 69.4 });
  });
  it("company cost per project, card and other; per day and per active driver", () => {
    const c = companyCostView(acc.list, acc.ps.days);
    expect(c.projects).toEqual([{ branch: "FDP", count: 1, total: 100 }]);
    expect(c.cards).toEqual([{ card: "GBE-CRD-9", count: 1, sup: 20, da: 0, other: 0, total: 20 }, { card: "GBE-CRD-23", count: 1, sup: 0, da: 0, other: 30.2, total: 30.2 }]);
    expect(c.other).toEqual([{ branch: "Management", count: 1, total: 12.35 }]);
    expect(c.total).toBe(acc.spent.company);
    expect(c.projectTotal + c.cardTotals.total + c.otherTotal).toBeCloseTo(c.total, 2);
    expect(c).toMatchObject({ days: 30, drivers: 3, perDay: 5.42, perDriver: 54.18 });
  });
  it("aging buckets 0–15, 16–30, 31–60, 60+ add up to what is open", () => {
    const a = advancesAging(ALL, "2026-11-30");
    expect(a.total).toMatchObject({ open: 300.25, people: 4, d0: 0, d16: 230.25, d31: 0, d61: 70 });
    expect(a.people.find(p => p.nidLast4 === "0022")).toMatchObject({ open: 100.1, count: 2, lastSettled: null });
  });
  it("NIDs: full for admins, last 4 for everyone else", () => {
    expect(nidText({ nid: "2590000022" }, true)).toBe("2590000022");
    expect(nidText({ nid: "2590000022" }, false)).toBe("••••0022");
    expect(nidText({ nid: null }, false)).toBe("");
  });
});

describe("the workbook", () => {
  const range = { from: "2026-12-01", to: "2026-12-15" };
  const checks = [{ id: 1, checked_on: "2026-12-04", app_balance: "1290", system_balance: "1283.3", difference: "6.7" }, { id: 2, checked_on: "2026-11-20", app_balance: "1", system_balance: "1", difference: "0" }];
  const model = walletExportModel({ all: ALL, statement: STATEMENT, entries: ENTRIES, checks, summary: SUMMARY, range });
  const wb = buildWalletWorkbook(ExcelJS, model, { by: "someone@example.com", at: "2026-12-06 10:00", isAdmin: false });
  const cell = (sheet, label, col = 2) => {
    const ws = wb.getWorksheet(sheet);
    let found = null;
    ws.eachRow((row) => { if (!found && row.getCell(1).value === label) found = row.getCell(col).value; });
    return found;
  };
  const val = (v) => (v && typeof v === "object" && "result" in v ? v.result : v);

  it("twelve English sheets, the file name, a title block and frozen header", () => {
    expect(wb.worksheets.map(w => w.name)).toEqual(["Summary", "Ledger", "Ledger Summary", "Daily Statement", "Recharges", "Cost by Project", "Cost by Card", "Advances Aging", "Settlements", "Invoices", "Service Invoices", "Reconciliation"]);
    expect(exportFileName(range.from, range.to)).toBe("GBE_PetroApp_Wallet_2026-12-01_to_2026-12-15.xlsx");
    for (const ws of wb.worksheets) {
      expect(ws.getCell("A1").value).toBe("GBE Logistics");
      expect(ws.getCell("A3").value).toBe("Period: 2026-12-01 to 2026-12-15");
      expect(ws.getCell("A4").value).toBe("Exported: 2026-12-06 10:00 by someone@example.com");
      expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 6 });
    }
  });

  it("summary: the three checks match and the figures equal the page's", () => {
    const acc = model.acc;
    expect(val(cell("Summary", "Opening Balance"))).toBe(acc.wallet.opening);
    expect(val(cell("Summary", "Closing Balance (wallet statement)"))).toBe(acc.wallet.closing);
    expect(val(cell("Summary", "Company Cost"))).toBe(acc.spent.company);
    expect(val(cell("Summary", "Advances Settled"))).toBe(40);
    expect(val(cell("Summary", "Settled Before Tracking Started (own group)"))).toBe(0);   // invoice 10 is in November
    const checksCells = [];
    wb.getWorksheet("Summary").eachRow((row) => { if (row.getCell(1).value === "Check") checksCells.push(row.getCell(2).value); });
    expect(checksCells).toHaveLength(3);
    for (const c of checksCells) { expect(c.formula).toMatch(/^IF\(ROUND\(/); expect(c.result).toBe("Matches ✓"); }
  });

  it("totals are SUM formulas whose values equal the page's totals", () => {
    const inv = cell("Invoices", "Total · 2 invoices", 16);
    expect(inv.formula).toMatch(/^SUM\(P7:P8\)$/);
    expect(inv.result).toBe(69.4);
    const ws = wb.getWorksheet("Ledger");
    let total = null;
    ws.eachRow((row) => { if (row.getCell(2).value === "Total (wallet)") total = row; });
    expect(val(total.getCell(8).value)).toBe(model.ledger.debit);
    expect(val(total.getCell(9).value)).toBe(model.ledger.credit);
    expect(model.ledger.closing).toBe(model.acc.wallet.closing);
    let grand = null;
    wb.getWorksheet("Recharges").eachRow((row) => { if (row.getCell(2).value === "Grand Total") grand = row.getCell(5).value; });
    expect(grand).toMatchObject({ formula: expect.stringMatching(/^SUBTOTAL\(9,/), result: 300.5 });
    let settled = null;
    wb.getWorksheet("Settlements").eachRow((row) => { if (row.getCell(1).value === "Advances Settled (period total)") settled = row.getCell(6).value; });
    expect(settled.result).toBe(model.acc.advances.settled);
  });

  it("NIDs are text, last 4 only; only the period's checks; the file opens again", async () => {
    let nid = null;
    wb.getWorksheet("Advances Aging").eachRow((row, n) => { if (n > 6 && !nid && row.getCell(2).value) nid = row.getCell(2); });
    expect(nid.value).toMatch(/^••••\d{4}$/);
    expect(nid.numFmt).toBe("@");
    expect(wb.getWorksheet("Reconciliation").getCell("D7").value).toBe(6.7);
    expect(wb.getWorksheet("Reconciliation").getCell("A8").value).toBeNull();
    const again = new ExcelJS.Workbook();
    await again.xlsx.load(await wb.xlsx.writeBuffer());
    let opening = null;
    again.getWorksheet("Summary").eachRow((row) => { if (row.getCell(1).value === "Opening Balance") opening = row.getCell(2); });
    expect(opening.numFmt).toBe("#,##0.00;[Red]-#,##0.00");
    expect(opening.value).toBe(1052.2);
    expect(again.getWorksheet("Ledger").autoFilter).toBeTruthy();
  });
});

describe("ledger grouped by day, week, month", () => {
  const dec = accountingView({ all: ALL, statement: STATEMENT, from: "2026-11-01", to: "2026-12-15", loadedTo: "2026-12-05" });
  const l = walletLedger({ all: ALL, statement: STATEMENT, from: "2026-11-01", to: "2026-12-15", opening: dec.wallet.opening, advancesStart: dec.advances.start });
  it.each(["day", "week", "month"])("%s: the groups add up to the ledger and end at its balances", (by) => {
    const g = groupLedger(l, by);
    const t = groupTotals(g);
    expect(t.recharges).toBe(l.debit - 20); // the -20 adjustment is a credit
    expect((t.company * 1000 + t.issued * 1000 + t.unclassified * 1000) / 1000).toBe(dec.spent.total);
    expect(t).toMatchObject({ settled: l.settled, settledBefore: l.settledBefore, company: dec.spent.company, issued: dec.spent.issued });
    expect(g.at(-1)).toMatchObject({ balance: l.closing, advBalance: l.advancesEnd });
  });
  it("one row per day with movement; weeks start on Sunday; months", () => {
    expect(groupLedger(l, "day").map(g => g.key)).toEqual(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-10", "2026-11-12", "2026-11-20", "2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(weekStart("2026-11-04")).toBe("2026-11-01");
    expect(groupLedger(l, "week")[0]).toMatchObject({ key: "2026-11-01", from: "2026-11-02", to: "2026-11-07" });
    expect(groupLedger(l, "month").map(g => [g.key, g.company, g.issued])).toEqual([["2026-11", 162.55, 265.25], ["2026-12", 44.4, 25]]);
  });
  it("a day opens into recharges, company cost by project and card, advances per person, settlements per code", () => {
    const d = groupDetail(groupLedger(l, "day").find(g => g.key === "2026-12-02"));
    expect(d.people).toMatchObject([{ card: "GBE-CRD-23", cardOnly: true, total: 25, count: 1 }]);
    expect(d.settlements).toEqual([{ key: "settled|GBE-FD-0001", code: "GBE-FD-0001", before: false, count: 1, people: 1, total: 40 }]);
    const n7 = groupDetail(groupLedger(l, "day").find(g => g.key === "2026-11-07"));
    expect(n7.company).toMatchObject({ total: 32.35, cards: [{ card: "GBE-CRD-9", sup: 20, total: 20 }], other: [{ branch: "Management", total: 12.35 }] });
    expect(groupDetail(groupLedger(l, "day").find(g => g.key === "2026-11-20")).settlements[0]).toMatchObject({ before: true, total: 35 });   // on its invoice day
  });
});

describe("Ledger Summary sheet", () => {
  const range = { from: "2026-11-01", to: "2026-12-15" };
  const model = walletExportModel({ all: ALL, statement: STATEMENT, entries: ENTRIES, checks: [], summary: SUMMARY, range });
  const wb = buildWalletWorkbook(ExcelJS, model, { by: "x", at: "now" });
  const ws = wb.getWorksheet("Ledger Summary");
  let total = null; const days = [];
  ws.eachRow((row, n) => { if (row.getCell(1).value === "Total") total = row; else if (n > 7 && row.getCell(1).value instanceof Date) days.push(row); });
  const val = (v) => (v && typeof v === "object" && "result" in v ? v.result : v);
  it("one row per day; totals are SUMs equal to the page's day grouping", () => {
    const page = groupTotals(groupLedger(model.ledger, "day"));
    expect(days).toHaveLength(groupLedger(model.ledger, "day").length);
    expect(total.getCell(3).value).toMatchObject({ formula: expect.stringMatching(/^SUM\(C8:C\d+\)$/), result: page.recharges });
    expect(val(total.getCell(4).value)).toBe(page.company);
    expect(val(total.getCell(5).value)).toBe(page.issued);
    expect(total.getCell(6).value).toMatchObject({ formula: expect.stringMatching(/^SUM\(F8:F\d+\)$/) }); // services: none in this data
    expect(page.services).toBe(0);
    expect(val(total.getCell(8).value)).toBe(page.settled);
    expect(val(total.getCell(9).value)).toBe(page.settledBefore);
    expect(val(total.getCell(10).value)).toBe(model.acc.wallet.closing);
    expect(val(total.getCell(11).value)).toBe(model.acc.advances.end);
  });
  it("balances are running formulas from the opening row", () => {
    expect(ws.getCell("J7").value).toBe(model.acc.wallet.opening);
    expect(ws.getCell("J8").value.formula).toBe("J7+C8-D8-E8-F8-G8");
    expect(ws.getCell("K8").value.formula).toBe("K7+E8-H8-I8");
  });
});
