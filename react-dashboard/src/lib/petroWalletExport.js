// PetroApp Wallet: the full workbook for one period (English only, left to right).
//   walletExportModel()  -> every sheet's rows and totals (pure; the pages show the same numbers)
//   buildWalletWorkbook() -> an exceljs Workbook: title block, frozen header, auto-filter,
//                            #,##0.00 with negatives in red, totals as SUM formulas
//   downloadWalletWorkbook() -> builds it in the browser and saves it
import { addEditHistorySheet } from "./petroWalletEditHistory";
import {
  AGING, accountingView, groupLedger, groupTotals, advancesAging, companyCostView, costView, dailyStatement, rechargesView, servicesView, settlementsView, sumOf, walletLedger,
} from "./petroWalletData";

export const exportFileName = (from, to) => `GBE_PetroApp_Wallet_${from}_to_${to}.xlsx`;
export const COMPANY = "GBE Logistics";
const MONEY = "#,##0.00;[Red]-#,##0.00";
const HEAD_ROW = 6; // rows 1-4: title block, 5: empty
const GREEN = "FF1F4D3D";

export const TYPE_LABEL = {
  opening: "Opening Balance", recharge: "Recharge", adjustment: "Adjustment", company: "Company Cost",
  advance: "Advance Issued", unclassified: "Unclassified", service: "Service Invoice", settled: "Advance Settled", settledBefore: "Settled Before Tracking",
};
const KIND_LABEL = { company: "Company Cost", settled: "Advance Settled", outstanding: "Advance Open", waiting: "Advance Open (waiting for NID)", unclassified: "Unclassified" };

export function personText(p) {
  if (!p) return "";
  if (p.cardOnly || (!p.nidLast4 && !p.name)) return `Supervisor of ${p.card || "?"}`;
  return p.name || "Not in the driver list";
}
// Full NID for admins, otherwise the last 4 digits only.
export const nidText = (p, isAdmin) => (!p?.nid ? "" : isAdmin ? p.nid : `••••${p.nid.slice(-4)}`);
const hasPerson = (i) => !!i.nid || i.useType === "SUP Use" || i.useType === "DA Use";
const checkText = (ok, diff) => (ok ? "Matches ✓" : `Off by ${Number(diff).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

// Everything the workbook shows, from the same functions as the pages.
export function walletExportModel({ all, statement, entries, checks, summary, range, services = [] }) {
  const { from, to } = range;
  const loadedTo = summary.invoices_loaded_to;
  const acc = accountingView({ all, statement, from, to, loadedTo });
  const ledger = walletLedger({ all, statement, from, to, opening: acc.wallet.opening, advancesStart: acc.advances.start });
  const lastDay = summary.today < to ? summary.today : to;
  const days = dailyStatement(statement, from, to, lastDay);
  const recharges = rechargesView(entries, from, to);
  const cost = costView(acc.list);
  const company = companyCostView(acc.list, acc.ps.days);
  const aging = advancesAging(all, lastDay);
  const settlements = { tracked: settlementsView(acc.tracked, from, to), before: settlementsView(acc.before, from, to) };
  const invoices = acc.list.slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.invoiceNumber).localeCompare(String(b.invoiceNumber)));
  const periodChecks = (checks || []).filter(c => c.checked_on >= from && c.checked_on <= to);
  const ledgerDays = groupLedger(ledger, "day");
  const svc = servicesView(services, from, to);
  return { range, acc, ledger, ledgerDays, ledgerTotals: groupTotals(ledgerDays), days, recharges, cost, company, aging, settlements, invoices, checks: periodChecks, asOf: lastDay, services: svc };
}

// ---------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------
const toDate = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00Z`) : null);
const colLetter = (n) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

// One sheet: title block, header row, typed columns.  cols: { header, key, width, type: money|date|text|int }.
function newSheet(wb, name, title, meta, cols) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: HEAD_ROW, rightToLeft: false }] });
  ws.getCell("A1").value = COMPANY; ws.getCell("A1").font = { bold: true, size: 14, color: { argb: GREEN } };
  ws.getCell("A2").value = title; ws.getCell("A2").font = { bold: true, size: 12 };
  ws.getCell("A3").value = `Period: ${meta.from} to ${meta.to}`;
  ws.getCell("A4").value = `Exported: ${meta.at}${meta.by ? ` by ${meta.by}` : ""}`;
  for (const a of ["A3", "A4"]) ws.getCell(a).font = { color: { argb: "FF555555" } };
  cols.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.width || (c.type === "money" ? 15 : c.type === "date" ? 12 : 16);
    const h = ws.getCell(HEAD_ROW, i + 1);
    h.value = c.header;
    h.font = { bold: true, color: { argb: "FFFFFFFF" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    h.alignment = { vertical: "middle", horizontal: c.type === "money" || c.type === "int" ? "right" : "left", wrapText: true };
  });
  ws.getRow(HEAD_ROW).height = 30;
  const sheet = {
    ws, cols, row: HEAD_ROW,
    col: (key) => colLetter(cols.findIndex(c => c.key === key) + 1),
    add(values, style = {}) {
      sheet.row += 1;
      const r = ws.getRow(sheet.row);
      cols.forEach((c, i) => {
        let v = values[c.key];
        if (v === undefined || v === null || v === "") return;
        const cell = r.getCell(i + 1);
        if (c.type === "date" && typeof v === "string") v = toDate(v);
        cell.value = v;
        if (c.type === "money") cell.numFmt = MONEY;
        else if (c.type === "date") cell.numFmt = "yyyy-mm-dd";
        else if (c.type === "int") cell.numFmt = "#,##0";
        else if (c.type === "text") cell.numFmt = "@";
      });
      if (style.bold) r.font = { bold: true };
      if (style.fill) r.eachCell({ includeEmpty: true }, (cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: style.fill } }; });
      return sheet.row;
    },
    filter(lastRow) { ws.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: Math.max(lastRow, HEAD_ROW), column: cols.length } }; },
  };
  return sheet;
}
// =SUM over a column's data rows, with its value cached for viewers that do not recalculate.
const sum = (sheet, key, r1, r2, result) => (r2 < r1 ? 0 : { formula: `SUM(${sheet.col(key)}${r1}:${sheet.col(key)}${r2})`, result });
const subtotal = (sheet, key, r1, r2, result) => (r2 < r1 ? 0 : { formula: `SUBTOTAL(9,${sheet.col(key)}${r1}:${sheet.col(key)}${r2})`, result });
const TOTAL_FILL = "FFE8F1EC";

export function buildWalletWorkbook(ExcelJS, model, { by = "", at = "", isAdmin = false } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = COMPANY; wb.created = new Date();
  const meta = { from: model.range.from, to: model.range.to, by, at };
  const { acc, ledger } = model;

  // 1 Summary --------------------------------------------------------------
  {
    const s = newSheet(wb, "Summary", "PetroApp Wallet — Accounting Summary", meta,
      [{ header: "Item", key: "item", width: 46 }, { header: "Amount (SAR)", key: "amount", type: "money", width: 18 }, { header: "Note", key: "note", width: 60 }]);
    const ws = s.ws;
    const section = (text) => { s.row += 1; const r = s.add({ item: text }, { bold: true, fill: TOTAL_FILL }); return r; };
    const line = (item, amount, note) => s.add({ item, amount, note });
    const B = (r) => `B${r}`;
    const check = (ok, diff, formula) => {
      const r = s.add({ item: "Check" });
      const c = ws.getCell(r, 2);
      c.value = { formula, result: checkText(ok, diff) };
      c.font = { bold: true, color: { argb: ok ? "FF1E7B45" : "FFC0392B" } };
      c.alignment = { horizontal: "right" };
      ws.getCell(r, 1).font = { bold: true };
      return r;
    };
    const w = acc.wallet; const sp = acc.spent; const ad = acc.advances;
    section("1. Wallet: Opening Balance + Recharges − Total Spent = Closing Balance");
    const rO = line("Opening Balance", w.opening);
    const rR = line("Recharges", w.recharges, w.adjustments ? `Includes adjustments of ${w.adjustments.toFixed(2)}` : "");
    const rS = line("Total Spent", w.spent, `Fuel ${money2(w.fuel).toFixed(2)} (${acc.ps.invoices} invoices) + Services ${w.services.toFixed(3)} (${acc.ps.serviceCount} service invoices)`);
    const rC = line("Closing Balance (calculated)", { formula: `${B(rO)}+${B(rR)}-${B(rS)}`, result: w.calc });
    const rW = line("Closing Balance (wallet statement)", w.closing, acc.ps.partial ? "Invoices are loaded only up to an earlier date" : "");
    check(w.ok, w.calc - w.closing, `IF(ROUND(${B(rC)}-${B(rW)},2)=0,"Matches ✓","Off by "&TEXT(${B(rC)}-${B(rW)},"#,##0.00"))`);

    section("2. Spent: Total Spent = Fuel (Company Cost + Advances Issued) + Services");
    const rT = line("Total Spent", { formula: B(rS), result: sp.total });
    line("  Fuel", sp.fuel, "Fuel invoices");
    line("  Services (oil change)", sp.services, "PetroApp service invoices, company cost");
    const rCo = line("Company Cost", sp.company, "Fuel, Status Not Required only");
    const rAi = line("Advances Issued", sp.issued, "Being Processed, Added, waiting for NID, SUP Use");
    const rSv = line("Services (company cost)", sp.services, `${sp.serviceCount} service invoices`);
    line("Unclassified", sp.unclassified, sp.unclassified ? "Status not recognised: neither company cost nor advance" : "");
    const rSum = line("Company Cost + Advances Issued + Services", { formula: `${B(rCo)}+${B(rAi)}+${B(rSv)}`, result: sp.sum });
    check(sp.ok, sp.total - sp.sum, `IF(ROUND(${B(rT)}-${B(rSum)},2)=0,"Matches ✓","Off by "&TEXT(${B(rT)}-${B(rSum)},"#,##0.00"))`);

    section("3. Advances: At Start + Issued − Settled = At End");
    const rSt = line("Advances at Start", ad.start, "Advances Receivable at the end of the day before the period");
    const rIs = line("Advances Issued", { formula: B(rAi), result: ad.issued });
    const rSe = line("Advances Settled", ad.settled, `${ad.settledCount} invoices, settlement date recorded`);
    const rBe = line("Settled Before Tracking Started (own group)", ad.settledBefore,
      ad.beforeCount ? `${ad.beforeCount} invoices settled before the status history started; date estimated, not in Advances Settled` : "");
    const rEc = line("Advances at End (calculated)", { formula: `${B(rSt)}+${B(rIs)}-${B(rSe)}-${B(rBe)}`, result: ad.calc });
    const rEn = line("Advances at End (open invoices)", ad.end);
    check(ad.ok, ad.calc - ad.end, `IF(ROUND(${B(rEc)}-${B(rEn)},2)=0,"Matches ✓","Off by "&TEXT(${B(rEc)}-${B(rEn)},"#,##0.00"))`);

    section("Key figures");
    const co = model.company;
    const num = (item, v, note) => { const r = s.add({ item, note }); const c = ws.getCell(r, 2); c.value = v; c.numFmt = "#,##0"; return r; };
    num("Invoices in the period", acc.ps.invoices);
    num("Days in the period (to the last loaded invoice)", acc.ps.days);
    line("Company Cost per Day", co.perDay ?? "");
    line("Total Spent per Day", acc.ps.days ? Math.round((acc.ps.spent / acc.ps.days) * 100) / 100 : "");
    num("Active Drivers", co.drivers, "People with an NID who fuelled in the period");
    line("Company Cost per Active Driver", co.perDriver ?? "");
    line("Open Advances at Period End", model.aging.total.open, `${model.aging.total.people} people, as of ${model.asOf}`);
  }

  // 2 Ledger --------------------------------------------------------------
  {
    const s = newSheet(wb, "Ledger", "Ledger — every movement", meta, [
      { header: "Date", key: "date", type: "date" }, { header: "Type", key: "type", width: 18 }, { header: "Reference / Invoice No.", key: "ref", width: 22, type: "text" },
      { header: "Deduction Code", key: "code", width: 20, type: "text" }, { header: "Branch", key: "branch", width: 14 }, { header: "Person", key: "person", width: 26 },
      { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Debit", key: "debit", type: "money" }, { header: "Credit", key: "credit", type: "money" },
      { header: "Running Balance", key: "balance", type: "money", width: 17 }, { header: "Advances Balance", key: "advances", type: "money", width: 17 },
    ]);
    const first = s.row + 1;
    for (const r of ledger.rows) {
      const i = r.inv;
      s.add({ date: r.date, type: TYPE_LABEL[r.type], ref: r.ref, code: r.code || "", branch: i?.branch || r.plate || "", person: i && hasPerson(i) ? personText(i) : "",
        nid: i ? nidText(i, isAdmin) : "", debit: r.debit, credit: r.credit, balance: r.balance, advances: r.advances }, r.type === "opening" ? { bold: true } : {});
    }
    const last = s.row;
    s.filter(last);
    const D = s.col("debit"); const C = s.col("credit"); const T = s.col("type");
    const rng = (c) => `${c}${first}:${c}${last}`;
    s.add({ type: "Total (wallet)", debit: { formula: `SUMIFS(${rng(D)},${rng(T)},"<>Advance Settled",${rng(T)},"<>Settled Before Tracking")`, result: ledger.debit },
      credit: { formula: `SUMIFS(${rng(C)},${rng(T)},"<>Advance Settled",${rng(T)},"<>Settled Before Tracking")`, result: ledger.credit } }, { bold: true, fill: TOTAL_FILL });
    s.add({ type: "Advances Settled", credit: { formula: `SUMIFS(${rng(C)},${rng(T)},"Advance Settled")`, result: ledger.settled } }, { bold: true });
    s.add({ type: "Settled Before Tracking", credit: { formula: `SUMIFS(${rng(C)},${rng(T)},"Settled Before Tracking")`, result: ledger.settledBefore } }, { bold: true });
    s.row += 1;
    s.add({ type: "Debit and Credit are the wallet's; on Advance Settled and Settled Before Tracking rows Credit is Advances Receivable (the wallet does not move)." });
  }

  // 2b Ledger summary: one row per day, balances as running formulas ----------
  {
    const s = newSheet(wb, "Ledger Summary", "Ledger Summary — by day", meta, [
      { header: "Date", key: "date", type: "date" }, { header: "Invoices", key: "invoices", type: "int", width: 10 },
      { header: "Recharges", key: "recharges", type: "money" }, { header: "Company Cost", key: "company", type: "money" },
      { header: "Advances Issued", key: "issued", type: "money", width: 16 }, { header: "Services", key: "services", type: "money" },
      { header: "Unclassified", key: "unclassified", type: "money" },
      { header: "Advances Settled", key: "settled", type: "money", width: 16 }, { header: "Settled Before Tracking", key: "settledBefore", type: "money", width: 18 },
      { header: "Wallet Balance", key: "balance", type: "money", width: 16 }, { header: "Advances Balance", key: "advBalance", type: "money", width: 17 },
    ]);
    const L = (k) => s.col(k);
    const rOpen = s.add({ date: model.range.from, balance: acc.wallet.opening, advBalance: acc.advances.start }, { bold: true });
    s.ws.getCell(rOpen, 2).value = "Opening";
    const first = s.row + 1;
    for (const g of model.ledgerDays) {
      const r = s.row + 1; const p = r - 1;
      s.add({ date: g.key, invoices: g.invoices, recharges: g.recharges, company: g.company, issued: g.issued, services: g.services, unclassified: g.unclassified, settled: g.settled, settledBefore: g.settledBefore,
        balance: { formula: `${L("balance")}${p}+${L("recharges")}${r}-${L("company")}${r}-${L("issued")}${r}-${L("services")}${r}-${L("unclassified")}${r}`, result: g.balance },
        advBalance: { formula: `${L("advBalance")}${p}+${L("issued")}${r}-${L("settled")}${r}-${L("settledBefore")}${r}`, result: g.advBalance } });
    }
    const last = s.row;
    s.filter(last);
    const t = model.ledgerTotals;
    s.add({ invoices: sum(s, "invoices", first, last, t.invoices), recharges: sum(s, "recharges", first, last, t.recharges), company: sum(s, "company", first, last, t.company),
      issued: sum(s, "issued", first, last, t.issued), services: sum(s, "services", first, last, t.services), unclassified: sum(s, "unclassified", first, last, t.unclassified), settled: sum(s, "settled", first, last, t.settled),
      settledBefore: sum(s, "settledBefore", first, last, t.settledBefore),
      balance: { formula: `${L("balance")}${last}`, result: ledger.closing }, advBalance: { formula: `${L("advBalance")}${last}`, result: ledger.advancesEnd } }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(s.row, 1).value = "Total";
    s.row += 1;
    s.add({ date: "" });
    s.ws.getCell(s.row, 1).value = "Per-invoice detail is on the Ledger sheet. Settled advances lower the Advances Balance only; the wallet does not move.";
  }

  // 3 Daily statement -----------------------------------------------------
  {
    const s = newSheet(wb, "Daily Statement", "Daily Statement", meta, [
      { header: "Date", key: "date", type: "date" }, { header: "Opening Balance", key: "opening", type: "money", width: 17 }, { header: "Recharges", key: "recharges", type: "money" },
      { header: "Fuel", key: "fuel", type: "money" }, { header: "Services", key: "services", type: "money" },
      { header: "Total Spent", key: "spent", type: "money" }, { header: "Invoices", key: "invoices", type: "int", width: 10 }, { header: "Closing Balance", key: "closing", type: "money", width: 17 },
    ]);
    const first = s.row + 1;
    for (const d of model.days) s.add({ date: d.date, opening: d.opening, recharges: money2(d.recharges + d.adjustments), fuel: d.fuel, services: d.services, spent: d.spent, invoices: d.invoices, closing: d.closing });
    const last = s.row;
    s.filter(last);
    s.add({ date: "", opening: model.days[0]?.opening ?? 0, recharges: sum(s, "recharges", first, last, sumOf(model.days, d => d.recharges + d.adjustments)),
      fuel: sum(s, "fuel", first, last, sumOf(model.days, d => d.fuel)), services: sum(s, "services", first, last, sumOf(model.days, d => d.services)),
      spent: sum(s, "spent", first, last, sumOf(model.days, d => d.spent)), invoices: sum(s, "invoices", first, last, model.days.reduce((n, d) => n + d.invoices, 0)),
      closing: model.days[model.days.length - 1]?.closing ?? 0 }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(s.row, 1).value = "Total";
  }

  // 4 Recharges -----------------------------------------------------------
  {
    const rv = model.recharges;
    const s = newSheet(wb, "Recharges", "Recharges", meta, [
      { header: "Date", key: "date", type: "date" }, { header: "Request No.", key: "request", width: 16, type: "text" }, { header: "Reference", key: "reference", width: 22, type: "text" },
      { header: "Method", key: "method", width: 14 }, { header: "Amount", key: "amount", type: "money" }, { header: "Added By", key: "by", width: 28 },
    ]);
    if (rv.opening) s.add({ request: "Opening Balance", date: rv.opening.date, amount: rv.opening.amount }, { bold: true });
    const first = s.row + 1;
    for (const m of rv.months) {
      const r1 = s.row + 1;
      for (const e of m.rows) s.add({ date: e.entry_date, request: e.request_number || "", reference: e.payment_reference || "", method: e.method || "", amount: e.amount, by: e.created_by_email || "" });
      s.add({ request: `Subtotal ${m.month}`, amount: subtotal(s, "amount", r1, s.row, m.total) }, { bold: true, fill: TOTAL_FILL });
    }
    const last = s.row;
    s.filter(last);
    s.add({ request: "Grand Total", amount: subtotal(s, "amount", first, last, rv.total) }, { bold: true, fill: TOTAL_FILL });
  }

  // 5 Cost by project -----------------------------------------------------
  {
    const c = model.cost;
    const s = newSheet(wb, "Cost by Project", "Cost by Project (and other branches)", meta, [
      { header: "Group", key: "group", width: 10 }, { header: "Branch", key: "branch", width: 18 }, { header: "Invoices", key: "count", type: "int", width: 10 },
      { header: "Total Spent", key: "total", type: "money" }, { header: "Company Cost", key: "company", type: "money" }, { header: "Advances Issued", key: "advances", type: "money" },
      { header: "Unclassified", key: "unclassified", type: "money" },
    ]);
    const first = s.row + 1;
    for (const p of c.projects) s.add({ group: "Project", branch: p.branch, count: p.count, total: p.total, company: p.company, advances: p.advances, unclassified: p.unclassified });
    for (const p of c.other.branches) s.add({ group: "Other", branch: p.branch || "(empty)", count: p.count, total: p.total, company: p.company, advances: p.advances, unclassified: p.unclassified });
    const last = s.row;
    s.filter(last);
    const t = { total: c.projectTotals.total + c.other.total, company: c.projectTotals.company + c.other.company, advances: c.projectTotals.advances + c.other.advances, unclassified: c.projectTotals.unclassified + c.other.unclassified };
    s.add({ group: "Total", count: sum(s, "count", first, last, c.projectTotals.count + c.other.count), total: sum(s, "total", first, last, money2(t.total)),
      company: sum(s, "company", first, last, money2(t.company)), advances: sum(s, "advances", first, last, money2(t.advances)), unclassified: sum(s, "unclassified", first, last, money2(t.unclassified)) }, { bold: true, fill: TOTAL_FILL });
  }

  // 6 Cost by card --------------------------------------------------------
  {
    const c = model.cost;
    const s = newSheet(wb, "Cost by Card", "Cost by Card", meta, [
      { header: "Card", key: "card", width: 14 }, { header: "Invoices", key: "count", type: "int", width: 10 }, { header: "Total Spent", key: "total", type: "money" },
      { header: "SUP Use", key: "sup", type: "money" }, { header: "DA Use", key: "da", type: "money" }, { header: "Other Use", key: "otherUse", type: "money" },
      { header: "Company Cost", key: "company", type: "money" }, { header: "Advances Open", key: "open", type: "money" }, { header: "Advances Settled", key: "settled", type: "money" },
    ]);
    const first = s.row + 1;
    for (const k of c.cards) s.add({ card: k.card, count: k.count, total: k.total, sup: k.sup, da: k.da, otherUse: k.otherUse, company: k.company, open: k.open, settled: k.settled });
    const last = s.row;
    s.filter(last);
    const ct = c.cardTotals;
    s.add({ card: "Total", count: sum(s, "count", first, last, ct.count), total: sum(s, "total", first, last, ct.total), sup: sum(s, "sup", first, last, ct.sup),
      da: sum(s, "da", first, last, ct.da), otherUse: sum(s, "otherUse", first, last, ct.otherUse), company: sum(s, "company", first, last, ct.company),
      open: sum(s, "open", first, last, ct.open), settled: sum(s, "settled", first, last, ct.settled) }, { bold: true, fill: TOTAL_FILL });
  }

  // 7 Advances per person, aged -------------------------------------------
  {
    const ag = model.aging;
    const s = newSheet(wb, "Advances Aging", `Advances per Person — Aging as of ${ag.asOf}`, meta, [
      { header: "Person", key: "person", width: 28 }, { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Card", key: "card", width: 14 },
      { header: "Invoices", key: "count", type: "int", width: 10 }, { header: "Open", key: "open", type: "money" },
      { header: "0–15 days", key: "d0", type: "money" }, { header: "16–30 days", key: "d16", type: "money" }, { header: "31–60 days", key: "d31", type: "money" }, { header: "60+ days", key: "d61", type: "money" },
      { header: "Oldest (days)", key: "oldest", type: "int", width: 11 }, { header: "Last Settlement", key: "lastSettled", type: "date", width: 15 }, { header: "Estimated", key: "estimated", width: 10 },
    ]);
    const first = s.row + 1;
    for (const p of ag.people) s.add({ person: personText(p), nid: nidText(p, isAdmin), card: p.card, count: p.count, open: p.open, d0: p.d0, d16: p.d16, d31: p.d31, d61: p.d61,
      oldest: p.oldestDays, lastSettled: p.lastSettled?.date || "", estimated: p.lastSettled?.estimated ? "Yes" : "" });
    const last = s.row;
    s.filter(last);
    const row = { person: "Total", count: sum(s, "count", first, last, ag.total.count), open: sum(s, "open", first, last, ag.total.open) };
    for (const [k] of AGING) row[k] = sum(s, k, first, last, ag.total[k]);
    s.add(row, { bold: true, fill: TOTAL_FILL });
  }

  // 8 Settlements ---------------------------------------------------------
  {
    const st = model.settlements;
    const s = newSheet(wb, "Settlements", "Settlements by Deduction Code", meta, [
      { header: "Deduction Code", key: "code", width: 24, type: "text" }, { header: "Settlement Date", key: "date", type: "date", width: 15 }, { header: "Estimated", key: "estimated", width: 10 },
      { header: "People", key: "people", type: "int", width: 9 }, { header: "Invoices", key: "count", type: "int", width: 10 }, { header: "Total", key: "total", type: "money" },
    ]);
    const group = (title, v) => {
      s.add({ code: title }, { bold: true });
      const r1 = s.row + 1;
      for (const r of v.rows) s.add({ code: r.code || "(no code)", date: r.date, estimated: r.estimated ? "Yes" : "", people: r.people, count: r.count, total: r.total });
      return s.add({ code: "Subtotal", total: subtotal(s, "total", r1, s.row, v.total) }, { bold: true, fill: TOTAL_FILL });
    };
    const rTracked = group("Advances Settled in the period", st.tracked);
    s.row += 1;
    group("Settled before tracking started (date estimated, not in period totals)", st.before);
    s.filter(s.row);
    s.row += 1;
    const F = s.col("total");
    s.add({ code: "Advances Settled (period total)", total: { formula: `${F}${rTracked}`, result: st.tracked.total } }, { bold: true });
  }

  // 9 Invoices ------------------------------------------------------------
  {
    const s = newSheet(wb, "Invoices", "Invoices in the period", meta, [
      { header: "Date", key: "date", type: "date" }, { header: "Invoice No.", key: "inv", width: 16, type: "text" }, { header: "Branch", key: "branch", width: 14 },
      { header: "Branch Group", key: "cls", width: 12 }, { header: "Card", key: "card", width: 14 }, { header: "Use Type", key: "useType", width: 14 },
      { header: "Person", key: "person", width: 26 }, { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Status", key: "status", width: 16 },
      { header: "Classification", key: "kind", width: 26 }, { header: "Deduction Code", key: "code", width: 20, type: "text" }, { header: "Settlement Date", key: "settledOn", type: "date", width: 15 },
      { header: "Date Estimated", key: "estimated", width: 10 }, { header: "Fuel Type", key: "fuel", width: 12 }, { header: "User", key: "user", width: 18 }, { header: "Cost", key: "cost", type: "money" },
    ]);
    const first = s.row + 1;
    for (const i of model.invoices) s.add({ date: i.date, inv: i.invoiceNumber || "", branch: i.branch || "", cls: { project: "Project", card: "Card", other: "Other" }[i.cls], card: i.card || "",
      useType: i.useType || "", person: hasPerson(i) ? personText(i) : "", nid: nidText(i, isAdmin), status: i.status || "", kind: KIND_LABEL[i.kind], code: i.code || "",
      settledOn: i.settledOn || "", estimated: i.estimated ? "Yes" : "", fuel: i.fuelType || "", user: i.userName || "", cost: i.noCost ? null : i.cost });
    const last = s.row;
    s.filter(last);
    s.add({ date: "", cost: sum(s, "cost", first, last, sumOf(model.invoices)) }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(s.row, 1).value = `Total · ${model.invoices.length} invoices`;
  }

  // 9b Service invoices (068): one row per line ---------------------------
  {
    const sv = model.services;
    const s = newSheet(wb, "Service Invoices", "PetroApp Service Invoices (oil change and other services)", meta, [
      { header: "Date", key: "date", type: "date" }, { header: "Receipt No.", key: "receipt", width: 13, type: "text" }, { header: "Vehicle", key: "plate", width: 13, type: "text" },
      { header: "Odometer", key: "odometer", type: "int", width: 11 }, { header: "Service", key: "type", width: 12 }, { header: "Provider", key: "provider", width: 24 },
      { header: "City", key: "city", width: 10 }, { header: "Project", key: "project", width: 10 }, { header: "Card", key: "card", width: 12 },
      { header: "Line", key: "line", width: 32 }, { header: "Qty", key: "qty", width: 7 },
      { header: "Before VAT", key: "before", type: "money" }, { header: "VAT", key: "vat", type: "money" }, { header: "Total", key: "total", type: "money" },
    ]);
    const first = s.row + 1;
    for (const x of sv.list.slice().reverse()) for (const l of x.lines) {
      s.add({ date: x.date, receipt: x.receipt, plate: x.plate, odometer: x.odometer, type: x.type === "oil_change" ? "Oil change" : "Other", provider: x.providerName || "",
        city: x.city || "", project: x.project, card: x.card || "", line: l.description, qty: l.quantity, before: l.before_vat, vat: l.vat, total: l.total });
    }
    const last = s.row;
    s.filter(last);
    s.add({ before: sum(s, "before", first, last, sv.subtotal), vat: sum(s, "vat", first, last, sv.vat), total: sum(s, "total", first, last, sv.total) }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(s.row, 1).value = `Total · ${sv.count} service invoices`;
    if (!sv.count) s.add({ provider: "No service invoices in this period." });
    s.row += 1;
    for (const [title, rows] of [["By project", sv.projects], ["By card", sv.cards]]) {
      s.add({ provider: title }, { bold: true });
      for (const r of rows) s.add({ provider: r.key || "(no card)", qty: r.count, total: r.total });
    }
    for (const c of ["before", "vat", "total"]) s.ws.getColumn(s.cols.findIndex(k => k.key === c) + 1).numFmt = "#,##0.000;[Red]-#,##0.000";
  }

  // 10 Reconciliation checks ----------------------------------------------
  {
    const s = newSheet(wb, "Reconciliation", "Reconciliation Checks (balance in PetroApp against the wallet)", meta, [
      { header: "Checked On", key: "date", type: "date", width: 13 }, { header: "PetroApp Balance", key: "app", type: "money", width: 17 }, { header: "Wallet Balance", key: "ours", type: "money", width: 17 },
      { header: "Difference", key: "diff", type: "money" }, { header: "Invoices Loaded To", key: "loaded", type: "date", width: 17 }, { header: "Note", key: "note", width: 36 }, { header: "By", key: "by", width: 28 },
    ]);
    for (const c of model.checks) s.add({ date: c.checked_on, app: Number(c.app_balance), ours: Number(c.system_balance), diff: Number(c.difference), loaded: c.invoices_loaded_to || "", note: c.note || "", by: c.created_by_email || "" });
    s.filter(s.row);
    if (!model.checks.length) s.add({ note: "No reconciliation checks in this period." });
  }

  // 11 Edit history (069): only when the model carries it
  if (model.editHistory) addEditHistorySheet(wb, model.editHistory, meta);
  return wb;
}
const money2 = (n) => Math.round(n * 100) / 100 || 0;

// Build and save in the browser.
export async function downloadWalletWorkbook(model, opts) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = buildWalletWorkbook(ExcelJS, model, opts);
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = exportFileName(model.range.from, model.range.to);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
