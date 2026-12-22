// Accounting statement and the full workbook: the three equations close on data shaped
// like the real wallet, and every total in the workbook equals the page's.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { accountingView, advancesAging, advancesOpenOn, companyCostView, groupDetail, groupLedger, groupTotals, prepareInvoices, prepareServices, walletLedger, weekStart } from "./petroWalletData";
import { OK, buildWalletWorkbook, exportFileName, nidText, walletExportModel } from "./petroWalletExport";
import { recalc, sameValue } from "./xlsxRecalc";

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


// ---------------------------------------------------------------------------
// The workbook: data sheets + formulas.  Recalculated here with a small formula engine, so
// every formula must give the value cached next to it and every Check must say OK.
// ---------------------------------------------------------------------------
const SERVICE = prepareServices([{ id: "s1", invoice_date: "2026-12-03", receipt_number: "317652", vehicle_plate: "DXA-3502", odometer: 355069, provider_name: "Ultra", provider_city: "Taif",
  service_type: "oil_change", project: "ADM", card: null, subtotal: 211.94, vat: 31.791, total: 243.731, created_by_email: "a@x" }], [
  { invoice_id: "s1", line_no: 1, description: "Shell Rimula 15W40", quantity: 9, before_vat: 121.14, vat: 18.171, total: 139.311 },
  { invoice_id: "s1", line_no: 2, description: "Service fee", quantity: 1, before_vat: 19.8, vat: 2.97, total: 22.77 },
  { invoice_id: "s1", line_no: 3, description: "Oil filter", quantity: 1, before_vat: 71, vat: 10.65, total: 81.65 },
]);
// December: a fee entered by mistake, its reversal and the service invoice; one unclassified invoice.
const RAW_DEC = [...RAW, { id: 13, entry_date: "2026-12-03", cost: 15.5, status: "Rejected?", use_type: "GBE Vehicle", branch: "G B E-2", invoice_number: "INV-13" }];
const ALL_DEC = prepareInvoices(RAW_DEC, HISTORY);
const ENTRIES_DEC = [...ENTRIES,
  { id: "fee", entry_type: "adjustment", amount: "-243.73", entry_date: "2026-12-03", note: "PetroApp fee", created_at: "3" },
  { id: "rev", entry_type: "adjustment", amount: "243.73", entry_date: "2026-12-03", note: "Entered as fee by mistake, recorded as service invoice 317652", created_at: "4" },
];
function statementWithServices(entries, invoices, services) {
  const rows = statementOf(entries, invoices);
  for (const s of services) rows.push({ row_date: s.date, row_kind: "services", entry_id: s.id, request_number: s.receipt, payment_reference: s.plate, method: s.type, note: s.providerName, money_in: 0, money_out: s.total });
  const rank = { opening_balance: 0, recharge: 1, adjustment: 1, invoices: 2, services: 3 };
  rows.sort((a, b) => a.row_date.localeCompare(b.row_date) || rank[a.row_kind] - rank[b.row_kind]);
  let bal = 0;
  for (const r of rows) { bal += Math.round(r.money_in * 1000) - Math.round(r.money_out * 1000); r.running_balance = bal / 1000; }
  return rows;
}
const STATEMENT_DEC = statementWithServices(ENTRIES_DEC, ALL_DEC, SERVICE);
const DEC = { from: "2026-12-01", to: "2026-12-15" };

function decWorkbook({ checks } = {}) {
  const base = walletExportModel({ all: ALL_DEC, statement: STATEMENT_DEC, entries: ENTRIES_DEC, checks: [], summary: SUMMARY, range: DEC, services: SERVICE });
  // PetroApp's balance on 3 Dec: the wallet's closing that day, 0.003 off (opening rounding)
  const day3 = base.days.find(d => d.date === "2026-12-03");
  const list = checks ?? [{ id: 1, checked_on: "2026-12-03", app_balance: String(day3.closing + 0.003), system_balance: String(day3.closing), difference: "0.003", created_at: "1" }];
  const model = walletExportModel({ all: ALL_DEC, statement: STATEMENT_DEC, entries: ENTRIES_DEC, checks: list, summary: SUMMARY, range: DEC, services: SERVICE });
  return { model, wb: buildWalletWorkbook(ExcelJS, model, { by: "someone@example.com", at: "2026-12-06 10:00", isAdmin: false }) };
}
const column = (ws, header) => { let n = 0; ws.getRow(6).eachCell((c, i) => { if (c.value === header) n = i; }); return n; };
const rowWhere = (ws, col, text) => { let found = null; ws.eachRow((row, r) => { if (!found && row.getCell(col).value === text) found = r; }); return found; };

describe("the workbook: data sheets, everything else formulas", () => {
  const { model, wb } = decWorkbook();
  const calc = recalc(wb);

  it("twelve English sheets, the file name, a title block and frozen header", () => {
    expect(wb.worksheets.map(w => w.name)).toEqual(["Summary", "Ledger", "Ledger Summary", "Daily Statement", "Recharges", "Cost by Project and Card", "Advances", "Advances Aging",
      "Settlements", "Invoices", "Service Invoices", "Reconciliation"]);
    expect(exportFileName(DEC.from, DEC.to)).toBe("GBE_PetroApp_Wallet_2026-12-01_to_2026-12-15.xlsx");
    for (const ws of wb.worksheets) {
      expect(ws.getCell("A1").value).toBe("GBE Logistics");
      expect(ws.getCell("A3").value).toBe("Period: 2026-12-01 to 2026-12-15");
      expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 6 });
    }
  });

  it("every formula recalculates to the value cached next to it", () => {
    expect(calc.formulas.length).toBeGreaterThan(100);
    const wrong = calc.formulas.filter(x => !sameValue(x.cached, x.value)).map(x => `${x.sheet}!${x.address} ${x.formula} cached ${x.cached} got ${x.value}`);
    expect(wrong).toEqual([]);
  });

  it("every Check says OK, and no day says CHECK THIS DAY", () => {
    const checks = calc.formulas.filter(x => x.formula.includes('"Off by "'));
    expect(checks.length).toBeGreaterThanOrEqual(12);
    expect(checks.filter(x => x.value !== OK).map(x => `${x.sheet}!${x.address} = ${x.value}`)).toEqual([]);
    const status = calc.formulas.filter(x => x.formula.includes("CHECK THIS DAY"));
    expect(status.map(x => x.value).filter(Boolean)).toEqual([OK]); // one PetroApp balance, 3 Dec
  });

  it("Ledger: wallet only, In/Out signed, day order, running balance; closing = Summary closing", () => {
    const ws = wb.getWorksheet("Ledger");
    const types = []; ws.eachRow((row, r) => { if (r > 6) types.push(row.getCell(2).value); });
    expect(types).not.toContain("Advance Settled");
    expect(types.join("|")).not.toMatch(/Settled/);
    expect(ws.getRow(6).values.slice(1)).toEqual(["Date", "Type", "Reference", "Branch", "Group", "Person", "NID", "Use Type", "In (+)", "Out (−)", "Balance"]);
    // 3 Dec: fee (Out), reversal (In), then fuel, then the service invoice
    const dec3 = []; ws.eachRow((row, r) => { const d = row.getCell(1).value; if (r > 7 && d instanceof Date && d.toISOString().startsWith("2026-12-03")) dec3.push([row.getCell(2).value, row.getCell(9).value, row.getCell(10).value]); });
    expect(dec3).toEqual([["Adjustment", null, 243.73], ["Adjustment", 243.73, null], ["Company cost", null, 44.4], ["Unclassified", null, 15.5], ["Service invoice", null, 243.731]]);
    expect(ws.getCell("K7").font.color.argb).toBe("FF1F4FB4"); // the opening balance is an input
    expect(ws.getCell("K7").note).toMatch(/Input/);
    const last = rowWhere(ws, 2, "Total") - 1;
    const closing = calc.get("Ledger", `K${last}`);
    expect(closing).toBeCloseTo(model.acc.wallet.closing, 3);
    const s = wb.getWorksheet("Summary");
    expect(calc.get("Summary", `B${rowWhere(s, 1, "Closing balance 2026-12-15 (calculated)")}`)).toBeCloseTo(closing, 3);
  });

  it("Cost by Project and Card: one table, one column per use type, totals = Invoices totals", () => {
    const ws = wb.getWorksheet("Cost by Project and Card");
    const heads = ws.getRow(6).values.slice(1);
    expect(heads).not.toContain("Other Use");
    expect(heads.slice(0, 7)).toEqual(["Group", "Branch", "Invoices", "Fuel total", "Company cost", "Advances issued", "Unclassified"]);
    expect(heads.slice(-4)).toEqual(["Services", "Cost to company", "Share of cost", "Project"]);
    for (const u of ["ADM use", "DA Use", "GBE Vehicle"]) expect(heads).toContain(u);
    const branches = []; ws.eachRow((row, r) => { if (r > 6 && ["Project", "Card", "Other"].includes(row.getCell(1).value) && !String(row.getCell(2).value).startsWith("Subtotal")) branches.push(row.getCell(2).value); });
    expect(branches).toEqual(["ADM", "GBE-CRD-2", "GBE-CRD-23"]); // projects, then cards by number (G B E-2 = GBE-CRD-2)
    const total = rowWhere(ws, 1, "Total");
    const inv = wb.getWorksheet("Invoices"); const invTotal = rowWhere(inv, 1, "Total");
    expect(calc.get("Cost by Project and Card", `D${total}`)).toBeCloseTo(calc.get("Invoices", `Q${invTotal}`), 3);
    expect(calc.get("Cost by Project and Card", `C${total}`)).toBe(calc.get("Invoices", `B${invTotal}`));
    const svcCol = column(ws, "Services");
    expect(calc.get("Cost by Project and Card", `${ws.getRow(total).getCell(svcCol).address}`)).toBeCloseTo(243.731, 3);
    const adm = rowWhere(ws, 2, "ADM");
    expect(calc.get("Cost by Project and Card", ws.getRow(adm).getCell(column(ws, "Cost to company")).address)).toBeCloseTo(44.4 + 243.731, 3);
  });

  it("Settlements: one row per invoice, two groups with SUBTOTALs; Advances closes on Advances Aging", () => {
    const ws = wb.getWorksheet("Settlements");
    const invs = []; ws.eachRow((row, r) => { if (r > 6 && (row.getCell(2).value === "Yes" || row.getCell(2).value === "No")) invs.push([row.getCell(2).value, row.getCell(8).value]); });
    // since 070 the estimated settlement of invoice 10 is on its own day (November), so 1–15 Dec
    // has no "settled before tracking" row: that group is empty and its SUBTOTAL is 0
    expect(invs).toEqual([["No", 40]]);
    const subs = calc.formulas.filter(x => x.sheet === "Settlements" && x.formula.startsWith("SUBTOTAL(9,")).map(x => x.value);
    expect(subs).toEqual([40, 0, 40]);
    const a = wb.getWorksheet("Advances");
    expect(calc.get("Advances", `B${rowWhere(a, 1, "Advances at end (calculated)")}`)).toBeCloseTo(model.acc.advances.end, 3);
  });

  it("Daily Statement: opening = previous closing; PetroApp closing from Reconciliation, else a yellow input", () => {
    const ws = wb.getWorksheet("Daily Statement");
    expect(ws.getCell("B8").value.formula).toBe("I7");
    let row3 = null; ws.eachRow((row, r) => { const d = row.getCell(1).value; if (d instanceof Date && d.toISOString().startsWith("2026-12-03")) row3 = r; });
    expect(ws.getCell(`J${row3}`).value.formula).toBe("Reconciliation!B7");
    expect(calc.get("Daily Statement", `K${row3}`)).toBeCloseTo(-0.003, 3);
    expect(ws.getCell(`J${row3 + 1}`).fill.fgColor.argb).toBe("FFFFF4C2");
  });

  it("Recharges: the period opening, recharges and adjustments with reasons, each with SUBTOTAL", () => {
    const ws = wb.getWorksheet("Recharges");
    const texts = []; ws.eachRow((row, r) => { if (r > 6) texts.push(row.getCell(5).value); });
    expect(texts).toContain("PetroApp fee");
    expect(texts).toContain("Entered as fee by mistake, recorded as service invoice 317652");
    expect(texts.join("|")).not.toMatch(/Opening Balance$/);
    const subs = calc.formulas.filter(x => x.sheet === "Recharges" && x.formula.startsWith("SUBTOTAL(9,")).map(x => x.value);
    expect(subs[0]).toBe(300.5); expect(subs[1]).toBeCloseTo(0, 3); expect(subs[2]).toBe(300.5);
  });

  it("money has 3 decimals; NIDs are text, last 4 only; the file opens again and recalculates the same", async () => {
    const opening = wb.getWorksheet("Ledger").getCell("K7");
    expect(opening.numFmt).toBe("#,##0.000;[Red]-#,##0.000");
    let nid = null;
    wb.getWorksheet("Advances Aging").eachRow((row, n) => { if (n > 6 && !nid && row.getCell(2).value) nid = row.getCell(2); });
    expect(nid.value).toMatch(/^••••\d{4}$/);
    const again = new ExcelJS.Workbook();
    await again.xlsx.load(await wb.xlsx.writeBuffer());
    const re = recalc(again);
    expect(re.formulas.length).toBe(calc.formulas.length);
    const before = new Map(calc.formulas.map(x => [`${x.sheet}!${x.address}`, x.value]));
    expect(re.formulas.filter(x => !sameValue(before.get(`${x.sheet}!${x.address}`), x.value)).map(x => `${x.sheet}!${x.address}`)).toEqual([]);
  });

  it("a PetroApp balance that moves shows CHECK THIS DAY and the Summary check is Off", () => {
    const day3 = model.days.find(d => d.date === "2026-12-03");
    const day5 = model.days.find(d => d.date === "2026-12-05");
    const { wb: wb2 } = decWorkbook({ checks: [
      { id: 1, checked_on: "2026-12-03", app_balance: String(day3.closing), system_balance: "0", difference: "0", created_at: "1" },
      { id: 2, checked_on: "2026-12-05", app_balance: String(day5.closing - 10), system_balance: "0", difference: "0", created_at: "2" },
    ] });
    const c2 = recalc(wb2);
    expect(c2.formulas.filter(x => !sameValue(x.cached, x.value))).toEqual([]);
    expect(c2.formulas.filter(x => x.formula.includes("CHECK THIS DAY")).map(x => x.value).filter(Boolean)).toEqual([OK, "CHECK THIS DAY"]);
    const s = wb2.getWorksheet("Summary");
    const checks = []; s.eachRow((row) => { if (row.getCell(1).value === "Check") checks.push(c2.get("Summary", row.getCell(2).address)); });
    expect(checks).toEqual([OK, OK, OK, "Off by 10.000"]);
  });
});
