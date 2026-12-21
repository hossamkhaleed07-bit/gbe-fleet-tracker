// PetroApp Wallet: the full workbook for one period (English only, left to right).
//   walletExportModel()  -> every sheet's rows and values (pure; the pages show the same numbers)
//   buildWalletWorkbook() -> an exceljs Workbook
//   downloadWalletWorkbook() -> builds it in the browser and saves it
//
// Invoices, Service Invoices, Ledger, Settlements, Advances Aging and Reconciliation are the DATA
// sheets.  Every other number is a formula (SUMIFS / COUNTIFS / running prev + in − out) that
// points to them, with the model's value cached as its result, so a viewer that does not
// recalculate shows the same numbers.  Only true inputs are typed numbers: the period's opening
// balance, advances at start, the wallet statement's closing and PetroApp's balances; they are
// blue and carry a comment saying where they come from.  Money: 3 decimals, like PetroApp.

import { addEditHistorySheet } from "./petroWalletEditHistory";
import {
  AGING, accountingView, addDays, advancesAging, branchClass, branchLabel, costTable, dailyStatement, rechargesView, servicesView, sumOf, walletLedger,
} from "./petroWalletData";
import { projectOf, projectText } from "./invoiceProject";

export const exportFileName = (from, to) => `GBE_PetroApp_Wallet_${from}_to_${to}.xlsx`;
export const COMPANY = "GBE Logistics";
export const MONEY = "#,##0.000;[Red]-#,##0.000";
const HEAD_ROW = 6; // rows 1-4: title block, 5: empty
const GREEN = "FF1F4D3D";
const BLUE = "FF1F4FB4";
const TOTAL_FILL = "FFE8F1EC";
const INPUT_FILL = "FFFFF4C2"; // empty yellow: a value to type in
export const OK = "OK ✓";

// Ledger types, as the sheets' SUMIFS look for them.
export const LEDGER_TYPE = {
  recharge: "Recharge", adjustment: "Adjustment", company: "Company cost", advance: "Advance issued", unclassified: "Unclassified", service: "Service invoice",
};
const FUEL_TYPES = ["company", "advance", "unclassified"];
// Order within a day: recharges, adjustments, fuel invoices, service invoices.
const DAY_ORDER = { recharge: 0, adjustment: 1, company: 2, advance: 2, unclassified: 2, service: 3 };
// Invoices: who pays (Classification) and, for advances, where it stands.
const CLASS_LABEL = { company: "Company Cost", settled: "Advance", outstanding: "Advance", waiting: "Advance", unclassified: "Unclassified" };
const ADVANCE_STATE = { settled: "Settled", outstanding: "Open", waiting: "Open (waiting for NID)" };
const GROUP_LABEL = { project: "Project", card: "Card", other: "Other" };
// An invoice the shared project rule (invoiceProject.js) can't place: no LH Use, no mapping, not a project branch.
export const NOT_PLACED = "Not mapped yet";

export function personText(p) {
  if (!p) return "";
  if (p.cardOnly || (!p.nidLast4 && !p.name)) return `Supervisor of ${p.card || "?"}`;
  return p.name || "Not in the driver list";
}
// Full NID for admins, otherwise the last 4 digits only.
export const nidText = (p, isAdmin) => (!p?.nid ? "" : isAdmin ? p.nid : `••••${p.nid.slice(-4)}`);
const hasPerson = (i) => !!i.nid || i.useType === "SUP Use" || i.useType === "DA Use";

// thousandths, so sums do not drift
const k = (n) => Math.round(Number(n || 0) * 1000);
const m3 = (n) => n / 1000 || 0;
const text3 = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
// What an IF(ROUND(a-b,3)=0,"OK ✓","Off by "&TEXT(a-b,"#,##0.000")) shows.
export const checkResult = (a, b) => (k(a) === k(b) ? OK : `Off by ${text3(m3(k(a) - k(b)))}`);

// The wallet's own rows only (no settlements), in the day order above, with the running balance.
function walletRows(ledger, opening, services, statement) {
  const entryOrder = new Map((statement || []).map((r, i) => [`e${r.entry_id}`, i])); // recharges, adjustments: as the statement keeps them
  const svc = new Map((services || []).map(s => [s.id, s]));
  const rows = ledger.rows.filter(r => LEDGER_TYPE[r.type])
    .map((r, n) => ({ ...r, n }))
    .sort((a, b) => a.date.localeCompare(b.date) || DAY_ORDER[a.type] - DAY_ORDER[b.type] || (entryOrder.get(a.key) ?? a.n) - (entryOrder.get(b.key) ?? b.n) || a.n - b.n);
  let bal = k(opening);
  return rows.map(r => {
    const inn = k(r.debit); const out = k(r.credit);
    bal += inn - out;
    const s = r.type === "service" ? svc.get(String(r.key).slice(1)) : null;
    return { ...r, in: m3(inn), out: m3(out), balance: m3(bal), project: s?.project ?? null };
  });
}

// Everything the workbook shows, from the same functions as the pages.
export function walletExportModel({ all, statement, entries, checks, summary, range, services = [] }) {
  const { from, to } = range;
  const loadedTo = summary.invoices_loaded_to;
  const acc = accountingView({ all, statement, from, to, loadedTo });
  const ledger = walletLedger({ all, statement, from, to, opening: acc.wallet.opening, advancesStart: acc.advances.start });
  const lastDay = summary.today < to ? summary.today : to;
  const svc = servicesView(services, from, to);
  const rows = walletRows(ledger, acc.wallet.opening, svc.list, statement);
  const days = dailyStatement(statement, from, to, lastDay);
  const recharges = rechargesView(entries, from, to);
  const cost = costTable(acc.list, svc.list);
  const aging = advancesAging(all, lastDay);
  const bySettled = (a, b) => a.settledOn.localeCompare(b.settledOn) || String(a.invoiceNumber).localeCompare(String(b.invoiceNumber));
  const settlements = { tracked: acc.tracked.slice().sort(bySettled), before: acc.before.slice().sort(bySettled) };
  const invoices = acc.list.slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.invoiceNumber).localeCompare(String(b.invoiceNumber)));
  const periodChecks = (checks || []).filter(c => c.checked_on >= from && c.checked_on <= to)
    .sort((a, b) => a.checked_on.localeCompare(b.checked_on) || String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)));
  return { range, acc, ledger, rows, closing: rows.length ? rows[rows.length - 1].balance : acc.wallet.opening, days, recharges, cost, aging, settlements, invoices,
    checks: periodChecks, asOf: lastDay, services: svc };
}

// ---------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------
const toDate = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00Z`) : null);
const colLetter = (n) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const quote = (name) => (/^[A-Za-z]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
export const f = (formula, result) => ({ formula, result });

// One sheet: title block, header row, typed columns.  cols: { header, key, width, type: money|date|text|int|pct }.
export function newSheet(wb, name, title, meta, cols) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: HEAD_ROW, rightToLeft: false }] });
  ws.getCell("A1").value = COMPANY; ws.getCell("A1").font = { bold: true, size: 14, color: { argb: GREEN } };
  ws.getCell("A2").value = title; ws.getCell("A2").font = { bold: true, size: 12 };
  ws.getCell("A3").value = `Period: ${meta.from} to ${meta.to}`;
  ws.getCell("A4").value = `Exported: ${meta.at}${meta.by ? ` by ${meta.by}` : ""}`;
  for (const a of ["A3", "A4"]) ws.getCell(a).font = { color: { argb: "FF555555" } };
  const sheet = {
    ws, name, ref: quote(name), cols, row: HEAD_ROW,
    col: (key) => { const i = cols.findIndex(c => c.key === key); if (i < 0) throw new Error(`${name}: no column ${key}`); return colLetter(i + 1); },
    // 'Sheet'!$X$r1:$X$r2
    range: (key, r1, r2) => `${sheet.ref}!$${sheet.col(key)}$${r1}:$${sheet.col(key)}$${r2}`,
    at: (key, r) => `${sheet.ref}!${sheet.col(key)}${r}`,
    head(list = cols) {
      list.forEach((c, i) => {
        const column = ws.getColumn(i + 1);
        column.width = c.width || (c.type === "money" ? 15 : c.type === "date" ? 12 : 16);
        const h = ws.getCell(HEAD_ROW, i + 1);
        h.value = c.header;
        h.font = { bold: true, color: { argb: "FFFFFFFF" } };
        h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
        h.alignment = { vertical: "middle", horizontal: c.type === "money" || c.type === "int" || c.type === "pct" ? "right" : "left", wrapText: true };
      });
      ws.getRow(HEAD_ROW).height = 30;
    },
    add(values, style = {}) {
      sheet.row += 1;
      const r = ws.getRow(sheet.row);
      cols.forEach((c, i) => {
        let v = values[c.key];
        if (v === undefined || v === null || v === "") return;
        const cell = r.getCell(i + 1);
        if (c.type === "date" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) v = toDate(v);
        cell.value = v;
        if (typeof v === "string" && c.type !== "text") return; // a label in a number column
        if (c.type === "money") cell.numFmt = MONEY;
        else if (c.type === "date") cell.numFmt = "yyyy-mm-dd";
        else if (c.type === "int") cell.numFmt = "#,##0";
        else if (c.type === "pct") cell.numFmt = "0.0%";
        else if (c.type === "text") cell.numFmt = "@";
      });
      if (style.bold) r.font = { bold: true };
      if (style.fill) cols.forEach((c, i) => { r.getCell(i + 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: style.fill } }; });
      return sheet.row;
    },
    // a typed input: blue, with a comment saying where it comes from
    input(key, r, note) {
      const cell = ws.getCell(`${sheet.col(key)}${r}`);
      cell.font = { ...(cell.font || {}), color: { argb: BLUE } };
      cell.note = note;
    },
    check(key, r, formula, result) {
      const cell = ws.getCell(`${sheet.col(key)}${r}`);
      cell.value = f(formula, result);
      cell.font = { bold: true, color: { argb: result === OK ? "FF1E7B45" : "FFC0392B" } };
      cell.alignment = { horizontal: "right" };
    },
    note(text, key = cols[0].key) { const r = sheet.add({ [key]: text }); ws.getCell(r, 1).font = { italic: true, color: { argb: "FF555555" } }; return r; },
    filter(lastRow) { ws.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: Math.max(lastRow, HEAD_ROW), column: cols.length } }; },
  };
  sheet.head();
  return sheet;
}
// IF(ROUND(a-b,3)=0,"OK ✓","Off by …")
export const checkFormula = (a, b) => `IF(ROUND(${a}-${b},3)=0,"${OK}","Off by "&TEXT(${a}-${b},"#,##0.000"))`;

export function buildWalletWorkbook(ExcelJS, model, { by = "", at = "", isAdmin = false } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = COMPANY; wb.created = new Date();
  const meta = { from: model.range.from, to: model.range.to, by, at };
  const { acc, cost } = model;
  const from = meta.from;
  const lastDayShown = model.days.length ? model.days[model.days.length - 1].date : model.asOf;
  const hasUnclassified = k(cost.total.unclassified) !== 0 || model.rows.some(r => r.type === "unclassified");

  // The sheets, in the order they open.  Data sheets are filled first, so the formula sheets
  // know their ranges.
  const S = {};
  S.summary = newSheet(wb, "Summary", "Summary — every amount is a formula into the sheets after it", meta, [
    { header: "Item", key: "item", width: 50 }, { header: "Amount (SAR)", key: "amount", type: "money", width: 18 }, { header: "Source / note", key: "note", width: 70 },
  ]);
  S.ledger = newSheet(wb, "Ledger", "Wallet ledger — only movements that change the PetroApp balance (settlements are on Settlements)", meta, [
    { header: "Date", key: "date", type: "date" }, { header: "Type", key: "type", width: 16 }, { header: "Reference", key: "ref", width: 24, type: "text" },
    { header: "Branch", key: "branch", width: 14 }, { header: "Group", key: "group", width: 9 }, { header: "Person", key: "person", width: 28 },
    { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Use Type", key: "useType", width: 15 },
    { header: "In (+)", key: "in", type: "money" }, { header: "Out (−)", key: "out", type: "money" }, { header: "Balance", key: "balance", type: "money", width: 16 },
  ]);
  S.ledgerSummary = newSheet(wb, "Ledger Summary", "Ledger Summary — by day, every column a SUMIFS on the Ledger", meta, [
    { header: "Date", key: "date", type: "date" }, { header: "Invoices", key: "invoices", type: "int", width: 10 },
    { header: "Recharges", key: "recharges", type: "money" }, { header: "Adjustments (net)", key: "adjustments", type: "money", width: 16 },
    { header: "Company cost", key: "company", type: "money" }, { header: "Advances issued", key: "issued", type: "money", width: 16 },
    { header: "Unclassified", key: "unclassified", type: "money" }, { header: "Services", key: "services", type: "money" },
    { header: "Wallet balance", key: "balance", type: "money", width: 16 },
  ]);
  S.daily = newSheet(wb, "Daily Statement", "Daily Statement — the wallet day by day, against PetroApp's closing balance", meta, [
    { header: "Date", key: "date", type: "date" }, { header: "Opening", key: "opening", type: "money", width: 16 },
    { header: "Recharges", key: "recharges", type: "money" }, { header: "Adjustments", key: "adjustments", type: "money" },
    { header: "Fuel", key: "fuel", type: "money" }, { header: "Services", key: "services", type: "money" }, { header: "Total spent", key: "spent", type: "money" },
    { header: "Invoices", key: "invoices", type: "int", width: 10 }, { header: "Closing", key: "closing", type: "money", width: 16 },
    { header: "PetroApp closing", key: "app", type: "money", width: 16 }, { header: "Difference", key: "diff", type: "money" }, { header: "Status", key: "status", width: 17 },
  ]);
  S.recharges = newSheet(wb, "Recharges", "Recharges and adjustments in the period", meta, [
    { header: "Date", key: "date", type: "date" }, { header: "Type", key: "type", width: 14 }, { header: "Request No.", key: "request", width: 16, type: "text" },
    { header: "Reference", key: "reference", width: 22, type: "text" }, { header: "Method / Reason", key: "method", width: 44 },
    { header: "Amount", key: "amount", type: "money" }, { header: "Added By", key: "by", width: 28 },
  ]);
  const useCols = cost.useTypes.map((u, n) => ({ header: u || "(no use type)", key: `u${n}`, type: "money", width: 14, useType: u }));
  S.cost = newSheet(wb, "Cost by Project and Card", "Projects, cards and other branches on one page — who pays, by use type, and services", meta, [
    { header: "Group", key: "group", width: 9 }, { header: "Branch", key: "branch", width: 16 }, { header: "Invoices", key: "count", type: "int", width: 10 },
    { header: "Fuel total", key: "total", type: "money" }, { header: "Company cost", key: "company", type: "money" }, { header: "Advances issued", key: "advances", type: "money", width: 16 },
    ...(hasUnclassified ? [{ header: "Unclassified", key: "unclassified", type: "money" }] : []),
    ...useCols,
    { header: "Services", key: "services", type: "money" }, { header: "Cost to company", key: "ctc", type: "money", width: 16 }, { header: "Share of cost", key: "share", type: "pct", width: 11 },
    { header: "Project", key: "project", width: 22 },
  ]);
  S.advances = newSheet(wb, "Advances", "Advances receivable — start + issued − settled = end (apart from the wallet)", meta, [
    { header: "Item", key: "item", width: 52 }, { header: "Amount (SAR)", key: "amount", type: "money", width: 18 }, { header: "Source / note", key: "note", width: 70 },
  ]);
  S.aging = newSheet(wb, "Advances Aging", `Advances per person — aging as of ${model.aging.asOf}`, meta, [
    { header: "Person", key: "person", width: 28 }, { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Card", key: "card", width: 14 },
    { header: "Invoices", key: "count", type: "int", width: 10 }, { header: "Open", key: "open", type: "money" },
    { header: "0–15 days", key: "d0", type: "money" }, { header: "16–30 days", key: "d16", type: "money" }, { header: "31–60 days", key: "d31", type: "money" }, { header: "60+ days", key: "d61", type: "money" },
    { header: "Oldest (days)", key: "oldest", type: "int", width: 11 }, { header: "Last Settlement", key: "lastSettled", type: "date", width: 15 }, { header: "Estimated", key: "estimated", width: 10 },
  ]);
  S.settlements = newSheet(wb, "Settlements", "Settlements — one row per settled invoice (they do not move the wallet)", meta, [
    { header: "Settlement Date", key: "date", type: "date", width: 15 }, { header: "Estimated", key: "estimated", width: 10 }, { header: "Invoice No.", key: "inv", width: 16, type: "text" },
    { header: "Deduction Code", key: "code", width: 22, type: "text" }, { header: "Card", key: "card", width: 14 }, { header: "Person", key: "person", width: 28 },
    { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Amount", key: "amount", type: "money" },
  ]);
  S.invoices = newSheet(wb, "Invoices", "Fuel invoices in the period (data, one row per invoice)", meta, [
    { header: "Date", key: "date", type: "date" }, { header: "Invoice No.", key: "inv", width: 16, type: "text" }, { header: "Branch", key: "branch", width: 14 },
    { header: "Group", key: "group", width: 9 }, { header: "Card Type", key: "cardType", width: 14 }, { header: "Use Type", key: "useType", width: 15 },
    { header: "Person", key: "person", width: 28 }, { header: "NID", key: "nid", width: 13, type: "text" }, { header: "Status", key: "status", width: 16 },
    { header: "Classification", key: "cls", width: 14 }, { header: "Advance", key: "adv", width: 20 }, { header: "Deduction Code", key: "code", width: 20, type: "text" },
    { header: "Settlement Date", key: "settledOn", type: "date", width: 15 }, { header: "Date Estimated", key: "estimated", width: 10 },
    { header: "Fuel Type", key: "fuel", width: 10 }, { header: "User", key: "user", width: 18 }, { header: "Cost", key: "cost", type: "money" },
    { header: "Project", key: "project", width: 14 },
  ]);
  S.services = newSheet(wb, "Service Invoices", "PetroApp service invoices (oil change and other services) — one row per receipt line", meta, [
    { header: "Date", key: "date", type: "date" }, { header: "Receipt No.", key: "receipt", width: 13, type: "text" }, { header: "Vehicle", key: "plate", width: 13, type: "text" },
    { header: "Odometer", key: "odometer", type: "int", width: 11 }, { header: "Service", key: "type", width: 12 }, { header: "Provider", key: "provider", width: 24 },
    { header: "City", key: "city", width: 10 }, { header: "Project", key: "project", width: 12 }, { header: "Card", key: "card", width: 12 },
    { header: "Line", key: "line", width: 34 }, { header: "Qty", key: "qty", width: 7 },
    { header: "Before VAT", key: "before", type: "money" }, { header: "VAT", key: "vat", type: "money" }, { header: "Total", key: "total", type: "money" },
  ]);
  S.recon = newSheet(wb, "Reconciliation", "Reconciliation checks — PetroApp's balance against the wallet", meta, [
    { header: "Checked On", key: "date", type: "date", width: 13 }, { header: "PetroApp Balance", key: "app", type: "money", width: 17 },
    { header: "Wallet Balance (when checked)", key: "ours", type: "money", width: 17 }, { header: "Difference", key: "diff", type: "money" },
    { header: "Invoices Loaded To", key: "loaded", type: "date", width: 17 }, { header: "Note", key: "note", width: 36 }, { header: "By", key: "by", width: 28 },
  ]);

  // ---- data: Invoices ----------------------------------------------------
  const INV = {};
  {
    const s = S.invoices;
    INV.first = s.row + 1;
    for (const i of model.invoices) s.add({ date: i.date, inv: i.invoiceNumber || "", branch: i.branch || "", project: projectOf(i) || NOT_PLACED, group: GROUP_LABEL[i.cls], cardType: i.cardType || "",
      useType: i.useType || "", person: hasPerson(i) ? personText(i) : "", nid: nidText(i, isAdmin), status: i.status || "", cls: CLASS_LABEL[i.kind],
      adv: ADVANCE_STATE[i.kind] || "", code: i.code || "", settledOn: i.settledOn || "", estimated: i.settledOn ? (i.estimated ? "Yes" : "No") : "",
      fuel: i.fuelType || "", user: i.userName || "", cost: i.noCost ? null : i.cost });
    if (!model.invoices.length) s.add({ person: "No fuel invoices in this period." });
    INV.last = s.row;
    s.filter(INV.last);
    INV.total = s.add({ inv: f(`COUNT(${s.col("date")}${INV.first}:${s.col("date")}${INV.last})`, model.invoices.length),
      cost: f(`SUM(${s.col("cost")}${INV.first}:${s.col("cost")}${INV.last})`, sumOf(model.invoices)) }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(INV.total, 1).value = "Total";
    INV.r = (key) => s.range(key, INV.first, INV.last);
    INV.costTotal = s.at("cost", INV.total);
    INV.count = s.at("inv", INV.total);
  }

  // ---- data: Service Invoices --------------------------------------------
  const SVC = {};
  {
    const s = S.services; const sv = model.services;
    SVC.first = s.row + 1;
    const list = sv.list.slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.receipt).localeCompare(String(b.receipt)));
    for (const x of list) for (const l of x.lines) {
      const r = s.row + 1;
      s.add({ date: x.date, receipt: x.receipt, plate: x.plate, odometer: x.odometer, type: x.type === "oil_change" ? "Oil change" : "Other", provider: x.providerName || "",
        city: x.city || "", project: branchLabel(x.project), card: x.card || "", line: l.description, qty: l.quantity, before: l.before_vat, vat: l.vat,
        total: f(`${s.col("before")}${r}+${s.col("vat")}${r}`, m3(k(l.before_vat) + k(l.vat))) });
    }
    if (!sv.count) s.add({ line: "No service invoices in this period." });
    SVC.last = s.row;
    s.filter(SVC.last);
    SVC.total = s.add({ line: `Total · ${sv.count} service invoice${sv.count === 1 ? "" : "s"}`, before: f(`SUM(${s.col("before")}${SVC.first}:${s.col("before")}${SVC.last})`, sv.subtotal),
      vat: f(`SUM(${s.col("vat")}${SVC.first}:${s.col("vat")}${SVC.last})`, sv.vat), total: f(`SUM(${s.col("total")}${SVC.first}:${s.col("total")}${SVC.last})`, sv.total) }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(SVC.total, 1).value = "Total";
    SVC.r = (key) => s.range(key, SVC.first, SVC.last);
    SVC.totalCell = s.at("total", SVC.total);
  }

  // ---- data: Ledger (wallet only) ----------------------------------------
  const LED = {};
  {
    const s = S.ledger; const B = s.col("balance"); const I = s.col("in"); const J = s.col("out");
    LED.open = s.add({ date: from, type: "Opening balance", balance: acc.wallet.opening }, { bold: true });
    s.input("balance", LED.open, `Wallet balance at the end of ${addDays(from, -1)}, from the dashboard's wallet statement (petroapp_wallet_statement). Input.`);
    LED.first = s.row + 1;
    for (const r of model.rows) {
      const i = r.inv; const row = s.row + 1;
      const branch = i ? i.branch || "" : r.type === "service" ? branchLabel(r.project || "") : "";
      s.add({ date: r.date, type: LEDGER_TYPE[r.type], ref: r.ref || "", branch, group: i ? GROUP_LABEL[i.cls] : r.type === "service" && branch ? GROUP_LABEL[branchClass(branch)] : "",
        person: i && hasPerson(i) ? personText(i) : "", nid: i ? nidText(i, isAdmin) : "", useType: i?.useType || "",
        in: r.in || null, out: r.out || null, balance: f(`${B}${row - 1}+${I}${row}-${J}${row}`, r.balance) });
    }
    if (!model.rows.length) { const row = s.row + 1; s.add({ ref: "No movements in this period.", balance: f(`${B}${row - 1}+${I}${row}-${J}${row}`, acc.wallet.opening) }); }
    LED.last = s.row;
    s.filter(LED.last);
    const inT = sumOf(model.rows, (r) => r.in); const outT = sumOf(model.rows, (r) => r.out);
    LED.total = s.add({ type: "Total", in: f(`SUM(${I}${LED.first}:${I}${LED.last})`, inT), out: f(`SUM(${J}${LED.first}:${J}${LED.last})`, outT),
      balance: f(`${B}${LED.open}+${I}${s.row + 1}-${J}${s.row + 1}`, model.closing) }, { bold: true, fill: TOTAL_FILL });
    const rc = s.add({ type: "Check: last running balance = opening + In − Out" });
    s.check("balance", rc, checkFormula(`${B}${LED.last}`, `${B}${LED.total}`), checkResult(model.closing, m3(k(acc.wallet.opening) + k(inT) - k(outT))));
    s.row += 1;
    s.note("Settled advances are not here: they lower what people owe (Advances, Settlements), the wallet does not move.");
    LED.r = (key) => s.range(key, LED.first, LED.last);
    LED.openCell = s.at("balance", LED.open);
    LED.closeCell = s.at("balance", LED.last);
    // SUMIFS on the ledger: In or Out of one type, optionally on one date (a cell)
    LED.sum = (col, type, dateCell) => `SUMIFS(${LED.r(col)},${LED.r("type")},"${LEDGER_TYPE[type]}"${dateCell ? `,${LED.r("date")},${dateCell}` : ""})`;
  }
  const rowsOf = (type, date) => model.rows.filter(r => r.type === type && (!date || r.date === date));
  const ledIn = (type, date) => sumOf(rowsOf(type, date), (r) => r.in);
  const ledOut = (type, date) => sumOf(rowsOf(type, date), (r) => r.out);
  const ledNet = (type, date) => m3(k(ledIn(type, date)) - k(ledOut(type, date)));

  // ---- data: Settlements -------------------------------------------------
  const SET = {};
  {
    const s = S.settlements; const A = s.col("amount");
    const group = (title, list, none) => {
      s.add({ date: title }, { bold: true });
      const r1 = s.row + 1;
      for (const i of list) s.add({ date: i.settledOn, estimated: i.estimated ? "Yes" : "No", inv: i.invoiceNumber || "", code: i.code || "", card: i.card || "",
        person: hasPerson(i) ? personText(i) : "", nid: nidText(i, isAdmin), amount: i.cost });
      if (!list.length) s.add({ person: none });
      return s.add({ person: "Subtotal", amount: f(`SUBTOTAL(9,${A}${r1}:${A}${s.row})`, sumOf(list)) }, { bold: true, fill: TOTAL_FILL });
    };
    const first = s.row + 1;
    SET.tracked = group("Settled in the period (exact date)", model.settlements.tracked, "No invoice was settled in the period.");
    s.row += 1;
    SET.before = group("Settled before tracking started (estimated date)", model.settlements.before, "None.");
    s.filter(s.row);
    s.row += 1;
    s.add({ person: "Total settled", amount: f(`SUBTOTAL(9,${A}${first}:${A}${SET.before})`, m3(k(sumOf(model.settlements.tracked)) + k(sumOf(model.settlements.before)))) }, { bold: true, fill: TOTAL_FILL });
    s.row += 1;
    s.note("Settled before tracking started: old advances, settled before the status history existed. Their date is estimated from the invoice's last edit; it is not activity in this period.");
    SET.trackedCell = s.at("amount", SET.tracked);
    SET.beforeCell = s.at("amount", SET.before);
  }

  // ---- data: Advances Aging ----------------------------------------------
  const AG = {};
  {
    const s = S.aging; const ag = model.aging;
    const first = s.row + 1;
    for (const p of ag.people) s.add({ person: personText(p), nid: nidText(p, isAdmin), card: p.card, count: p.count, open: p.open, d0: p.d0, d16: p.d16, d31: p.d31, d61: p.d61,
      oldest: p.oldestDays, lastSettled: p.lastSettled?.date || "", estimated: p.lastSettled?.estimated ? "Yes" : "" });
    if (!ag.people.length) s.add({ person: "Nobody owes anything." });
    const last = s.row;
    s.filter(last);
    const sumCol = (key, v) => f(`SUM(${s.col(key)}${first}:${s.col(key)}${last})`, v);
    const row = { person: "Total", count: sumCol("count", ag.total.count), open: sumCol("open", ag.total.open) };
    for (const [key] of AGING) row[key] = sumCol(key, ag.total[key]);
    AG.total = s.add(row, { bold: true, fill: TOTAL_FILL });
    AG.openCell = s.at("open", AG.total);
  }

  // ---- data: Reconciliation ----------------------------------------------
  const REC = { byDate: new Map(), latest: null };
  {
    const s = S.recon;
    for (const c of model.checks) {
      const r = s.row + 1;
      s.add({ date: c.checked_on, app: Number(c.app_balance), ours: Number(c.system_balance), diff: f(`${s.col("app")}${r}-${s.col("ours")}${r}`, m3(k(c.app_balance) - k(c.system_balance))),
        loaded: c.invoices_loaded_to || "", note: c.note || "", by: c.created_by_email || "" });
      s.input("app", r, "PetroApp's balance, typed from the PetroApp app when the check was saved. Input.");
      REC.byDate.set(c.checked_on, { row: r, app: Number(c.app_balance) });
      REC.latest = { row: r, date: c.checked_on, app: Number(c.app_balance) };
    }
    if (!model.checks.length) s.add({ note: "No reconciliation checks in this period." });
    s.filter(s.row);
    REC.app = (r) => s.at("app", r);
  }

  // ---- Cost by Project and Card ------------------------------------------
  const COST = {};
  {
    const s = S.cost; const t = cost.total;
    const crit = (r, row) => (r.branch ? `$${s.col("branch")}${row}` : `"="`);
    const typeCrit = (c) => (c.useType ? `${s.col(c.key)}$${HEAD_ROW}` : `"="`);
    const first = s.row + 1;
    for (const r of cost.rows) {
      const row = s.row + 1; const c = crit(r, row);
      const v = {
        group: GROUP_LABEL[r.group], branch: r.branch || "(empty)", project: projectText(r.projects, NOT_PLACED),
        count: f(`COUNTIFS(${INV.r("branch")},${c})`, r.count),
        total: f(`SUMIFS(${INV.r("cost")},${INV.r("branch")},${c})`, r.total),
        company: f(`SUMIFS(${INV.r("cost")},${INV.r("branch")},${c},${INV.r("cls")},"Company Cost")`, r.company),
        advances: f(`SUMIFS(${INV.r("cost")},${INV.r("branch")},${c},${INV.r("cls")},"Advance")`, r.advances),
        services: f(`SUMIFS(${SVC.r("total")},${SVC.r("project")},${c})`, r.services),
        ctc: f(`${s.col("company")}${row}+${s.col("services")}${row}`, r.costToCompany),
      };
      if (hasUnclassified) v.unclassified = f(`SUMIFS(${INV.r("cost")},${INV.r("branch")},${c},${INV.r("cls")},"Unclassified")`, r.unclassified);
      for (const uc of useCols) v[uc.key] = f(`SUMIFS(${INV.r("cost")},${INV.r("branch")},${c},${INV.r("useType")},${typeCrit(uc)})`, r.uses[uc.useType]);
      s.add(v);
    }
    if (!cost.rows.length) s.add({ branch: "No invoices in this period." });
    const last = s.row;
    s.filter(last);
    const moneyKeys = ["total", "company", "advances", ...(hasUnclassified ? ["unclassified"] : []), ...useCols.map(c => c.key), "services", "ctc"];
    const valueOf = (g, key) => (key.startsWith("u") && key !== "unclassified" ? g.uses[useCols.find(c => c.key === key).useType]
      : { total: g.total, company: g.company, advances: g.advances, unclassified: g.unclassified, services: g.services, ctc: g.costToCompany }[key]);
    COST.total = last + 1 + cost.groups.length + 1; // after the group subtotals and a blank row
    const shareOf = (row, v) => f(`IF(${s.col("ctc")}$${COST.total}=0,0,${s.col("ctc")}${row}/${s.col("ctc")}$${COST.total})`, v);
    // shares of the data rows point at the total row, written below
    for (let row = first; row <= last && cost.rows.length; row++) { const c = s.ws.getCell(`${s.col("share")}${row}`); c.value = shareOf(row, cost.rows[row - first].share); c.numFmt = "0.0%"; }
    for (const g of cost.groups) {
      const row = s.row + 1;
      const v = { group: GROUP_LABEL[g.group], branch: `Subtotal ${GROUP_LABEL[g.group].toLowerCase()}s`,
        count: f(`SUMIFS(${s.col("count")}$${first}:${s.col("count")}$${last},$${s.col("group")}$${first}:$${s.col("group")}$${last},$${s.col("group")}${row})`, g.count), share: shareOf(row, g.share) };
      for (const key of moneyKeys) v[key] = f(`SUMIFS(${s.col(key)}$${first}:${s.col(key)}$${last},$${s.col("group")}$${first}:$${s.col("group")}$${last},$${s.col("group")}${row})`, valueOf(g, key));
      s.add(v, { bold: true });
    }
    s.row += 1;
    const tv = { group: "Total", count: f(`SUM(${s.col("count")}${first}:${s.col("count")}${last})`, t.count), share: f(`IF(${s.col("ctc")}${COST.total}=0,0,1)`, t.costToCompany ? 1 : 0) };
    for (const key of moneyKeys) tv[key] = f(`SUM(${s.col(key)}${first}:${s.col(key)}${last})`, valueOf(t, key));
    const rt = s.add(tv, { bold: true, fill: TOTAL_FILL });
    if (rt !== COST.total) throw new Error("Cost sheet: total row moved");
    s.row += 1;
    const T = (key) => `${s.col(key)}${COST.total}`;
    const chk = (label, a, b, va, vb) => { const r = s.add({ branch: label }); s.check("total", r, checkFormula(a, b), checkResult(va, vb)); };
    chk("Check: fuel total = Invoices total", T("total"), INV.costTotal, t.total, sumOf(model.invoices));
    chk(`Check: company cost + advances${hasUnclassified ? " + unclassified" : ""} = fuel total`,
      `(${T("company")}+${T("advances")}${hasUnclassified ? `+${T("unclassified")}` : ""})`, T("total"), m3(k(t.company) + k(t.advances) + k(t.unclassified)), t.total);
    if (useCols.length) chk("Check: sum of the use types = fuel total (no invoice left out)", `SUM(${s.col(useCols[0].key)}${COST.total}:${s.col(useCols[useCols.length - 1].key)}${COST.total})`, T("total"),
      m3(cost.useTypes.reduce((n, u) => n + k(t.uses[u]), 0)), t.total);
    chk("Check: services = Service Invoices total", T("services"), SVC.totalCell, t.services, model.services.total);
    s.row += 1;
    s.note("Cost to company = company cost (fuel, Status Not Required) + services. Advances are owed by people and are not a cost.", "branch");
    COST.cell = (key) => s.at(key, COST.total);
  }

  // ---- Advances ----------------------------------------------------------
  const ADV = {};
  {
    const s = S.advances; const ad = acc.advances; const B = s.col("amount");
    ADV.start = s.add({ item: `Advances at start (end of ${addDays(from, -1)})`, amount: ad.start, note: "Every advance fuelled by then and not settled by then, from the dashboard. Input." });
    s.input("amount", ADV.start, `Open advances at the end of ${addDays(from, -1)}, from the dashboard (invoices). Input.`);
    ADV.issued = s.add({ item: "+ Advances issued in the period", amount: f(`SUMIFS(${INV.r("cost")},${INV.r("cls")},"Advance")`, ad.issued), note: "Invoices, Classification = Advance" });
    ADV.settled = s.add({ item: "− Settled in the period (exact date)", amount: f(`${SET.trackedCell}`, ad.settled), note: `Settlements, ${ad.settledCount} invoices` });
    ADV.before = s.add({ item: "− Settled before tracking started (estimated date)", amount: f(`${SET.beforeCell}`, ad.settledBefore),
      note: ad.beforeCount ? `Settlements, ${ad.beforeCount} old invoices: settled before the status history existed, not activity in this period` : "Settlements" });
    ADV.calc = s.add({ item: "Advances at end (calculated)", amount: f(`${B}${ADV.start}+${B}${ADV.issued}-${B}${ADV.settled}-${B}${ADV.before}`, ad.calc) }, { bold: true });
    ADV.aging = s.add({ item: `Advances at end (Advances Aging, ${model.aging.asOf})`, amount: f(AG.openCell, model.aging.total.open), note: "Open invoices per person" });
    ADV.check = s.add({ item: "Check" });
    s.check("amount", ADV.check, checkFormula(`${B}${ADV.calc}`, `${B}${ADV.aging}`), checkResult(ad.calc, model.aging.total.open));
    ADV.cell = (r) => s.at("amount", r);
  }

  // ---- Ledger Summary (by day) -------------------------------------------
  {
    const s = S.ledgerSummary; const L = (key) => s.col(key);
    const open = s.add({ date: from, invoices: "Opening", balance: f(LED.openCell, acc.wallet.opening) }, { bold: true });
    const days = [...new Set(model.rows.map(r => r.date))];
    const first = s.row + 1;
    let bal = k(acc.wallet.opening);
    for (const d of days) {
      const row = s.row + 1; const A = `$A${row}`;
      const v = { recharges: ledIn("recharge", d), adjustments: ledNet("adjustment", d), company: ledOut("company", d), issued: ledOut("advance", d), unclassified: ledOut("unclassified", d), services: ledOut("service", d) };
      bal += k(v.recharges) + k(v.adjustments) - k(v.company) - k(v.issued) - k(v.unclassified) - k(v.services);
      s.add({ date: d, invoices: f(`COUNTIFS(${INV.r("date")},${A})`, model.invoices.filter(i => i.date === d).length),
        recharges: f(LED.sum("in", "recharge", A), v.recharges),
        adjustments: f(`${LED.sum("in", "adjustment", A)}-${LED.sum("out", "adjustment", A)}`, v.adjustments),
        company: f(LED.sum("out", "company", A), v.company), issued: f(LED.sum("out", "advance", A), v.issued),
        unclassified: f(LED.sum("out", "unclassified", A), v.unclassified), services: f(LED.sum("out", "service", A), v.services),
        balance: f(`${L("balance")}${row - 1}+${L("recharges")}${row}+${L("adjustments")}${row}-${L("company")}${row}-${L("issued")}${row}-${L("unclassified")}${row}-${L("services")}${row}`, m3(bal)) });
    }
    if (!days.length) { const row = s.row + 1; s.add({ invoices: "No movements.", balance: f(`${L("balance")}${row - 1}`, acc.wallet.opening) }); }
    const last = s.row;
    s.filter(last);
    const sumCol = (key, v) => f(`SUM(${L(key)}${first}:${L(key)}${last})`, v);
    const tot = s.add({ date: "Total", invoices: sumCol("invoices", model.invoices.filter(i => days.includes(i.date)).length),
      recharges: sumCol("recharges", ledIn("recharge")), adjustments: sumCol("adjustments", ledNet("adjustment")), company: sumCol("company", ledOut("company")),
      issued: sumCol("issued", ledOut("advance")), unclassified: sumCol("unclassified", ledOut("unclassified")), services: sumCol("services", ledOut("service")),
      balance: f(`${L("balance")}${last}`, model.closing) }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(tot, 1).value = "Total";
    const rc = s.add({ invoices: "Check: last balance = Ledger closing" });
    s.check("balance", rc, checkFormula(`${L("balance")}${last}`, LED.closeCell), checkResult(model.closing, model.closing));
    void open;
  }

  // ---- Daily Statement ---------------------------------------------------
  const DAY = { byDate: new Map() };
  {
    const s = S.daily; const C = (key) => s.col(key);
    const first = s.row + 1;
    let prevClose = acc.wallet.opening; let prevDiff = 0;
    for (const d of model.days) {
      const row = s.row + 1; const A = `$A${row}`;
      const v = { recharges: ledIn("recharge", d.date), adjustments: ledNet("adjustment", d.date),
        fuel: m3(FUEL_TYPES.reduce((n, t) => n + k(ledOut(t, d.date)), 0)), services: ledOut("service", d.date) };
      const spent = m3(k(v.fuel) + k(v.services));
      const closing = m3(k(prevClose) + k(v.recharges) + k(v.adjustments) - k(spent));
      const chk = REC.byDate.get(d.date);
      const diff = chk ? m3(k(closing) - k(chk.app)) : null;
      s.add({ date: d.date, opening: f(row === first ? LED.openCell : `${C("closing")}${row - 1}`, prevClose),
        recharges: f(LED.sum("in", "recharge", A), v.recharges),
        adjustments: f(`${LED.sum("in", "adjustment", A)}-${LED.sum("out", "adjustment", A)}`, v.adjustments),
        fuel: f(FUEL_TYPES.map(t => LED.sum("out", t, A)).join("+"), v.fuel), services: f(LED.sum("out", "service", A), v.services),
        spent: f(`${C("fuel")}${row}+${C("services")}${row}`, spent), invoices: f(`COUNTIFS(${INV.r("date")},${A})`, model.invoices.filter(i => i.date === d.date).length),
        closing: f(`${C("opening")}${row}+${C("recharges")}${row}+${C("adjustments")}${row}-${C("spent")}${row}`, closing),
        app: chk ? f(REC.app(chk.row), chk.app) : null,
        diff: f(`IF(${C("app")}${row}="","",${C("closing")}${row}-${C("app")}${row})`, diff ?? ""),
        status: f(`IF(${C("diff")}${row}="","",IF(ABS(${C("diff")}${row}-N(${C("diff")}${row - 1}))<0.01,"${OK}","CHECK THIS DAY"))`,
          diff == null ? "" : Math.abs(k(diff) - k(prevDiff)) < 10 ? OK : "CHECK THIS DAY") });
      const appCell = s.ws.getCell(`${C("app")}${row}`);
      if (chk) s.input("app", row, `PetroApp's balance on ${d.date}, from Reconciliation. Input.`);
      else appCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: INPUT_FILL } };
      appCell.numFmt = MONEY;
      DAY.byDate.set(d.date, row);
      prevClose = closing; prevDiff = diff ?? 0;
    }
    if (!model.days.length) s.add({ status: "No days in this period." });
    const last = s.row;
    s.filter(last);
    const sumCol = (key, v) => f(`SUM(${C(key)}${first}:${C(key)}${last})`, v);
    const days = model.days.map(d => d.date);
    const tot = s.add({ recharges: sumCol("recharges", sumOf(days, (d) => ledIn("recharge", d))), adjustments: sumCol("adjustments", sumOf(days, (d) => ledNet("adjustment", d))),
      fuel: sumCol("fuel", sumOf(days, (d) => FUEL_TYPES.reduce((n, t) => n + k(ledOut(t, d)), 0) / 1000)), services: sumCol("services", sumOf(days, (d) => ledOut("service", d))),
      spent: sumCol("spent", sumOf(days, (d) => (FUEL_TYPES.reduce((n, t) => n + k(ledOut(t, d)), 0) + k(ledOut("service", d))) / 1000)),
      invoices: sumCol("invoices", model.invoices.filter(i => days.includes(i.date)).length),
      closing: f(`${C("closing")}${last}`, prevClose) }, { bold: true, fill: TOTAL_FILL });
    s.ws.getCell(tot, 1).value = "Total";
    const rc = s.add({ opening: "Check: last closing = Ledger closing" });
    s.check("closing", rc, checkFormula(`${C("closing")}${last}`, LED.closeCell), checkResult(prevClose, model.closing));
    s.row += 1;
    s.note("PetroApp closing: from Reconciliation when a check was saved that day; otherwise type it from PetroApp › Ledger into the yellow cell. Status says CHECK THIS DAY when the difference changes from the day before: that is the day to look at.");
    DAY.closeCell = (row) => s.at("closing", row);
  }

  // ---- Recharges ---------------------------------------------------------
  {
    const s = S.recharges; const rv = model.recharges; const A = s.col("amount");
    s.add({ type: "Opening", method: `Wallet balance at the end of ${addDays(from, -1)} (Ledger)`, amount: f(LED.openCell, acc.wallet.opening) }, { bold: true });
    s.row += 1;
    const first = s.row + 1;
    s.add({ type: "Recharges" }, { bold: true });
    const r1 = s.row + 1;
    for (const e of rv.list) s.add({ date: e.entry_date, type: "Recharge", request: e.request_number || "", reference: e.payment_reference || "", method: e.method || "", amount: e.amount, by: e.created_by_email || "" });
    if (!rv.list.length) s.add({ reference: "No recharges in this period." });
    s.add({ method: "Subtotal recharges", amount: f(`SUBTOTAL(9,${A}${r1}:${A}${s.row})`, rv.total) }, { bold: true, fill: TOTAL_FILL });
    s.add({ type: "Adjustments" }, { bold: true });
    const a1 = s.row + 1;
    const adjs = rv.adjustments.slice().sort((a, b) => a.entry_date.localeCompare(b.entry_date) || String(a.created_at).localeCompare(String(b.created_at)));
    for (const e of adjs) s.add({ date: e.entry_date, type: "Adjustment", method: e.note || "", amount: e.amount, by: e.created_by_email || "" });
    if (!adjs.length) s.add({ reference: "No adjustments in this period." });
    s.add({ method: "Subtotal adjustments (net)", amount: f(`SUBTOTAL(9,${A}${a1}:${A}${s.row})`, rv.adjustmentsTotal) }, { bold: true, fill: TOTAL_FILL });
    const last = s.row;
    s.filter(last);
    s.row += 1;
    const rt = s.add({ method: "Recharges + adjustments in the period", amount: f(`SUBTOTAL(9,${A}${first}:${A}${last})`, m3(k(rv.total) + k(rv.adjustmentsTotal))) }, { bold: true, fill: TOTAL_FILL });
    const rc = s.add({ method: "Check: = Ledger recharges + adjustments" });
    s.check("amount", rc, checkFormula(`${A}${rt}`, `(${LED.sum("in", "recharge")}+${LED.sum("in", "adjustment")}-${LED.sum("out", "adjustment")})`),
      checkResult(m3(k(rv.total) + k(rv.adjustmentsTotal)), m3(k(ledIn("recharge")) + k(ledNet("adjustment")))));
  }

  // ---- Summary -----------------------------------------------------------
  {
    const s = S.summary; const B = (r) => `B${r}`; const ws = s.ws;
    const section = (text) => { s.row += 1; return s.add({ item: text }, { bold: true, fill: TOTAL_FILL }); };
    const line = (item, amount, note, style) => s.add({ item, amount, note }, style);
    const check = (formula, result) => { const r = s.add({ item: "Check" }); s.check("amount", r, formula, result); ws.getCell(r, 1).font = { bold: true }; return r; };
    const w = acc.wallet; const t = cost.total; const ad = acc.advances;
    const rech = ledIn("recharge"); const adj = ledNet("adjustment");
    const comp = ledOut("company"); const adv = ledOut("advance"); const uncl = ledOut("unclassified"); const svc = ledOut("service");

    section("1. Wallet: opening + recharges + adjustments − spent = closing");
    const rO = line(`Opening balance (end of ${addDays(from, -1)})`, f(LED.openCell, w.opening), "Ledger, first row");
    const rR = line("+ Recharges", f(LED.sum("in", "recharge"), rech), "Ledger, Type = Recharge");
    const rA = line("+ Adjustments (net)", f(`${LED.sum("in", "adjustment")}-${LED.sum("out", "adjustment")}`, adj),
      model.recharges.adjustments.length ? model.recharges.adjustments.map(e => `${e.amount > 0 ? "+" : ""}${text3(e.amount)} ${e.note || ""}`.trim()).join("; ") : "None");
    const rC = line("− Fuel: company cost", f(LED.sum("out", "company"), comp), "Ledger, Type = Company cost");
    const rI = line("− Fuel: advances issued", f(LED.sum("out", "advance"), adv), "Ledger, Type = Advance issued");
    const rU = line("− Fuel: unclassified", f(LED.sum("out", "unclassified"), uncl), "Status not recognised: neither company cost nor advance");
    const rS = line("− Services", f(LED.sum("out", "service"), svc), "Ledger, Type = Service invoice");
    const calc = m3(k(w.opening) + k(rech) + k(adj) - k(comp) - k(adv) - k(uncl) - k(svc));
    const rCalc = line(`Closing balance ${model.range.to} (calculated)`, f(`${B(rO)}+${B(rR)}+${B(rA)}-${B(rC)}-${B(rI)}-${B(rU)}-${B(rS)}`, calc), "", { bold: true });
    const rL = line("Closing balance (Ledger, last row)", f(LED.closeCell, model.closing), "Ledger");
    const rW = line("Closing balance (wallet statement)", w.closing, acc.ps.partial ? "Invoices are loaded only up to an earlier date" : "Dashboard");
    s.input("amount", rW, `The dashboard's wallet statement (petroapp_wallet_statement) at the end of ${model.range.to}. Input.`);
    check(`IF(AND(ROUND(${B(rCalc)}-${B(rL)},3)=0,ROUND(${B(rCalc)}-${B(rW)},3)=0),"${OK}","Off by "&TEXT(${B(rCalc)}-${B(rW)},"#,##0.000"))`,
      k(calc) === k(model.closing) && k(calc) === k(w.closing) ? OK : `Off by ${text3(m3(k(calc) - k(w.closing)))}`);

    section("2. Spent: fuel + services = company cost + advances + services");
    const rT = line("Total spent (Ledger)", f(`${B(rC)}+${B(rI)}+${B(rU)}+${B(rS)}`, m3(k(comp) + k(adv) + k(uncl) + k(svc))), "Fuel + services, from the Ledger");
    line("  Fuel (Invoices total)", f(INV.costTotal, sumOf(model.invoices)), `Invoices, ${model.invoices.length} invoices`);
    line("  Services (Service Invoices total)", f(SVC.totalCell, model.services.total), `Service Invoices, ${model.services.count} receipts`);
    const rCo = line("Company cost (fuel)", f(COST.cell("company"), t.company), "Cost by Project and Card: Status Not Required");
    const rAi = line("Advances issued", f(COST.cell("advances"), t.advances), "Cost by Project and Card: owed by people, not a cost");
    const rUn = hasUnclassified ? line("Unclassified", f(COST.cell("unclassified"), t.unclassified), "Cost by Project and Card") : null;
    const rSv = line("Services", f(COST.cell("services"), t.services), "Cost by Project and Card: service invoices by project");
    const sumParts = m3(k(t.company) + k(t.advances) + k(t.unclassified) + k(t.services));
    const rSum = line("Company cost + advances + services", f(`${B(rCo)}+${B(rAi)}${rUn ? `+${B(rUn)}` : ""}+${B(rSv)}`, sumParts));
    check(checkFormula(B(rT), B(rSum)), checkResult(m3(k(comp) + k(adv) + k(uncl) + k(svc)), sumParts));
    line("Cost to company (company cost + services)", f(COST.cell("ctc"), t.costToCompany), "Cost by Project and Card", { bold: true });

    section("3. Advances: start + issued − settled = end");
    const rSt = line(`Advances at start (end of ${addDays(from, -1)})`, f(ADV.cell(ADV.start), ad.start), "Advances");
    const rIs = line("+ Issued", f(ADV.cell(ADV.issued), ad.issued), "Invoices, Classification = Advance");
    const rSe = line("− Settled in the period", f(ADV.cell(ADV.settled), ad.settled), `Settlements, ${ad.settledCount} invoices`);
    const rBe = line("− Settled before tracking started", f(ADV.cell(ADV.before), ad.settledBefore), ad.beforeCount ? `Settlements, ${ad.beforeCount} old invoices (estimated date)` : "Settlements");
    const rEc = line("Advances at end (calculated)", f(`${B(rSt)}+${B(rIs)}-${B(rSe)}-${B(rBe)}`, ad.calc), "", { bold: true });
    const rEn = line("Advances at end (Advances Aging)", f(ADV.cell(ADV.aging), model.aging.total.open), `${model.aging.total.people} people, as of ${model.aging.asOf}`);
    check(checkFormula(B(rEc), B(rEn)), checkResult(ad.calc, model.aging.total.open));

    section("4. PetroApp: the wallet against PetroApp's own balance");
    const lt = REC.latest;
    if (!lt) line("No PetroApp balance in this period", "", "Save a reconciliation check (PetroApp balance) to compare");
    else {
      const dayRow = DAY.byDate.get(lt.date);
      const ours = dayRow ? DAY.closeCell(dayRow) : LED.closeCell;
      const oursV = dayRow ? m3(model.rows.filter(r => r.date <= lt.date).reduce((n, r) => n + k(r.in) - k(r.out), k(w.opening))) : model.closing;
      const rP = line(`PetroApp balance (${lt.date}, latest check)`, f(REC.app(lt.row), lt.app), "Reconciliation");
      const rD = line(`Wallet balance ${lt.date}`, f(ours, oursV), dayRow ? "Daily Statement, closing that day" : "Ledger closing");
      const diff = m3(k(oursV) - k(lt.app));
      const rDf = line("Difference", f(`${B(rD)}-${B(rP)}`, diff), "Less than 0.01 is rounding");
      check(`IF(ABS(${B(rDf)})<0.01,"${OK}","Off by "&TEXT(${B(rDf)},"#,##0.000"))`, Math.abs(k(diff)) < 10 ? OK : `Off by ${text3(diff)}`);
    }

    section("Key figures");
    const num = (item, v, note) => { const r = s.add({ item, note }); const c = ws.getCell(r, 2); c.value = v; c.numFmt = "#,##0"; return r; };
    num("Fuel invoices in the period", f(INV.count, model.invoices.length), "Invoices");
    num("Days in the period (to the last loaded invoice)", acc.ps.days);
    line("Open advances now", f(AG.openCell, model.aging.total.open), `${model.aging.total.people} people, as of ${model.aging.asOf}`);
    s.row += 1;
    s.note(`Blue = typed input with a comment saying where it comes from. Every other amount is a formula into the sheets after this one. Days shown up to ${lastDayShown}.`);
  }

  // 11 Edit history (069): only when the model carries it
  if (model.editHistory) addEditHistorySheet(wb, model.editHistory, meta);
  return wb;
}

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
