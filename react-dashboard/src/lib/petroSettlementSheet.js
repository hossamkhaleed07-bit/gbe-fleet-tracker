// The half-month settlement sheet (071): which advances a settlement takes, the workbook payroll
// fills (one deduction code per person), and reading the filled workbook back into a plan of
// what an import would save.  English only.  Pure functions, tested in petroSettlementSheet.test.js.
//
//   Drivers (DA Use, FDP use) are settled every half-month: 1-15 and 16-end.
//   Supervisors (SUP Use) once, in the month-end settlement, for the whole month.
//   An invoice is taken when it is PetroApp, "Being Processed", has no deduction code yet,
//   and its use type is an advance (DA Use, FDP use, SUP Use).
//   December 2026 onward only (November keeps its estimated dates; the database refuses it too).
import { branchClass, branchLabel, codeKey } from "./petroWalletData";
import { cellText } from "./petroWallet";

export const FIRST_MONTH = "2026-12";
export const CODE_FORMAT = /^GBE-FD-LON-[0-9]+$/;
const ADVANCE_USES = new Set(["DA Use", "FDP use", "SUP Use"]);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const s = (v) => String(v ?? "").trim();
const k3 = (v) => Math.round(Number(v || 0) * 1000);   // thousandths, as everywhere in the wallet
const fromK3 = (n) => n / 1000 || 0;

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------
const monthEnd = (ym) => { const d = new Date(`${ym}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1, 0); return d.toISOString().slice(0, 10); };
const nextMonth = (ym) => { const d = new Date(`${ym}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

// kind: first_half (drivers 1-15) | month_end (drivers 16-end + supervisors 1-end)
export function makePeriod(kind, month) {
  const end = monthEnd(month); const last = end.slice(8, 10);
  return kind === "first_half"
    ? { kind, month, key: `first_half:${month}`, from: `${month}-01`, to: `${month}-15`, supFrom: null, supTo: null,
      label: `1–15 ${monthName(month)}` }
    : { kind, month, key: `month_end:${month}`, from: `${month}-16`, to: end, supFrom: `${month}-01`, supTo: end,
      label: `16–${last} ${monthName(month)} + supervisors 1–${last}` };
}

// Every settlement from December 2026 up to the one today is in, newest first; closed: its
// last day is before today.
export function settlementPeriods(today) {
  const out = [];
  for (let m = FIRST_MONTH; `${m}-01` <= today; m = nextMonth(m)) {
    for (const kind of ["first_half", "month_end"]) {
      const p = makePeriod(kind, m);
      if (p.from <= today) out.push({ ...p, closed: p.to < today });
    }
  }
  if (!out.length) out.push({ ...makePeriod("first_half", FIRST_MONTH), closed: false });
  return out.reverse();
}
// The latest closed half-month; before any is closed, the first one.
export const defaultPeriod = (periods) => periods.find(p => p.closed) || periods[periods.length - 1];

// Warnings for a period: not closed yet; invoices loaded only up to a day before its end.
export function periodWarnings(period, today, loadedTo) {
  const out = [];
  if (period.to >= today) out.push({ key: "notClosed", to: period.to });
  if (!loadedTo || loadedTo < period.to) out.push({ key: "loadedTo", loadedTo: loadedTo || null, from: loadedTo ? addDay(loadedTo) : period.from, to: period.to });
  return out;
}
const addDay = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

// ---------------------------------------------------------------------------
// What a settlement takes
// ---------------------------------------------------------------------------
export const isSettleable = (r) => (r.data_source == null || s(r.data_source) === "PetroApp")
  && s(r.status) === "Being Processed" && !s(r.deduction_code) && ADVANCE_USES.has(s(r.use_type));

// The sheet an invoice goes on: SUP, FDP, the project branch for DA Use on a project (LMS ...),
// DA for DA Use on supervisor cards (and on Supervisor / Management / empty branches).
const SHEET_BAD = /[[\]:*?/\\]/g;
export function groupOf(r) {
  const u = s(r.use_type);
  if (u === "SUP Use") return "SUP";
  if (u === "FDP use") return "FDP";
  if (branchClass(r.branch) === "project") return branchLabel(r.branch).replace(SHEET_BAD, "-").slice(0, 20) || "DA";
  return "DA";
}
const groupRank = (g) => (g === "DA" ? 0 : g === "FDP" ? 1 : g === "SUP" ? 3 : 2);
export const inSettlement = (r, p) => (s(r.use_type) === "SUP Use"
  ? p.kind === "month_end" && r.entry_date >= p.supFrom && r.entry_date <= p.supTo
  : r.entry_date >= p.from && r.entry_date <= p.to);
const byDate = (a, b) => String(a.entry_date).localeCompare(String(b.entry_date)) || s(a.invoice_number).localeCompare(s(b.invoice_number));

function peopleOf(rows) {
  const m = new Map();
  for (const r of rows) {
    const nid = s(r.nid);
    if (!m.has(nid)) m.set(nid, { nid, name: s(r.da_name) && s(r.da_name) !== "N/A" ? s(r.da_name) : "", count: 0, k: 0 });
    const p = m.get(nid); p.count += 1; p.k += k3(r.cost);
    if (!p.name && s(r.da_name) && s(r.da_name) !== "N/A") p.name = s(r.da_name);
  }
  return [...m.values()].map(p => ({ nid: p.nid, name: p.name || "Not in the driver list", count: p.count, total: fromK3(p.k) }))
    .sort((a, b) => a.nid.localeCompare(b.nid));
}
const summaryOf = (rows) => ({ invoices: rows.length, total: fromK3(rows.reduce((n, r) => n + k3(r.cost), 0)) });

// rows: PetroApp invoices as loaded (snake_case).  Returns
//   { groups: [{ name, rows, people, invoices, total }], missingNid, older, totals }
//   missingNid: advances of the settlement without an NID (on no group, never imported);
//   older:      advances still open from before the settlement (listed only).
export function settlementSelection(rows, period) {
  const open = (rows || []).filter(isSettleable);
  const taken = open.filter(r => inSettlement(r, period));
  const withNid = taken.filter(r => s(r.nid));
  const byGroup = new Map();
  for (const r of withNid) { const g = groupOf(r); if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(r); }
  const groups = [...byGroup].sort(([a], [b]) => groupRank(a) - groupRank(b) || a.localeCompare(b))
    .map(([name, list]) => { const sorted = [...list].sort(byDate); return { name, rows: sorted, people: peopleOf(sorted), ...summaryOf(sorted) }; });
  const monthStart = `${period.month}-01`;
  const older = open.filter(r => !inSettlement(r, period) && r.entry_date < (s(r.use_type) === "SUP Use" ? monthStart : period.from)).sort(byDate);
  const drivers = groups.filter(g => g.name !== "SUP").flatMap(g => g.rows);
  const sup = groups.filter(g => g.name === "SUP").flatMap(g => g.rows);
  return {
    groups, missingNid: taken.filter(r => !s(r.nid)).sort(byDate), older,
    totals: {
      people: new Set(withNid.map(r => s(r.nid))).size, ...summaryOf(withNid),
      drivers: { people: new Set(drivers.map(r => s(r.nid))).size, ...summaryOf(drivers) },
      supervisors: { people: new Set(sup.map(r => s(r.nid))).size, ...summaryOf(sup) },
    },
  };
}

// A fingerprint of the rows of a settlement (invoice, cost, NID, sheet), to tell whether the
// data rows of a filled workbook were edited.  SHA-256, first 16 hex characters.
export async function settlementFingerprint(items) {
  const text = items.map(x => `${x.id}|${(k3(x.cost) / 1000).toFixed(3)}|${s(x.nid)}|${x.group}`).sort().join("\n");
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}
export const selectionItems = (sel) => sel.groups.flatMap(g => g.rows.map(r => ({ id: r.id, cost: r.cost, nid: r.nid, group: g.name })));

// ---------------------------------------------------------------------------
// The workbook (layout of the November sheet, December onward)
// ---------------------------------------------------------------------------
const BLUE = "FF0000FF";
const YELLOW = "FFFFFF00";
const NUM = "#,##0.00";
const DATA_COLS = [
  ["Data Source", 11.4], ["Invoice Number", 14.3], ["Internal number", 20], ["Type of fuel", 11.1], ["Cost", 9], ["Amount", 9], ["VAT", 8],
  ["User Name", 45], ["Date", 11], ["Card Type", 11], ["Status", 14.5], ["Use type", 9], ["Branch", 12], ["NID", 11.5], ["DA Name", 40],
  ["Deduction code", 18], ["Record ID", 38],
];
export const dataSheetName = (g) => `Data For ${g}`;
export const summarySheetName = (g) => `Summary For ${g}`;
const q = (name) => `'${name.replace(/'/g, "''")}'`;
const toDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`) : null);
const blueHeader = (ws, cols) => {
  cols.forEach(([h, w], i) => {
    ws.getColumn(i + 1).width = w;
    const c = ws.getCell(1, i + 1);
    c.value = h; c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BLUE } };
  });
};

// One "Data For X"-like sheet.  codeFormula(rowNumber) -> formula for Deduction code, or null.
function dataSheet(wb, name, rows, codeFormula) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  blueHeader(ws, DATA_COLS);
  ws.getColumn(17).hidden = true;
  rows.forEach((r, i) => {
    const n = i + 2;
    const v = ["PetroApp", s(r.invoice_number), s(r.internal_number), s(r.fuel_type), Number(r.cost) || 0, r.amount == null ? null : Number(r.amount),
      r.vat == null ? null : Number(r.vat), s(r.user_name), toDate(r.entry_date), s(r.card_type), s(r.status), s(r.use_type), s(r.branch), s(r.nid), s(r.da_name)];
    v.forEach((x, c) => { ws.getCell(n, c + 1).value = x === "" ? null : x; });
    for (const c of [2, 3, 14]) ws.getCell(n, c).numFmt = "@";
    for (const c of [5, 6, 7]) ws.getCell(n, c).numFmt = NUM;
    ws.getCell(n, 9).numFmt = "yyyy-mm-dd";
    if (codeFormula) ws.getCell(n, 16).value = { formula: codeFormula(n), result: "" };
    ws.getCell(n, 17).value = r.id;
  });
  const last = rows.length + 1; const t = last + 1;
  ws.getCell(t, 1).value = "Total";
  ws.getCell(t, 2).value = { formula: `COUNTA(B2:B${Math.max(last, 2)})`, result: rows.length };
  for (const c of [5, 6, 7]) {
    const L = String.fromCharCode(64 + c);
    ws.getCell(t, c).value = { formula: `SUM(${L}2:${L}${Math.max(last, 2)})`, result: fromK3(rows.reduce((n, r) => n + k3(c === 5 ? r.cost : c === 6 ? r.amount : r.vat), 0)) };
    ws.getCell(t, c).numFmt = NUM;
  }
  for (let c = 1; c <= 16; c++) ws.getCell(t, c).font = { bold: true };
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: last, column: 16 } };
  return { ws, last };
}

// meta: { period, exportId, fingerprint, at, by, loadedTo }
export function buildSettlementSheet(ExcelJS, sel, meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics"; wb.calcProperties.fullCalcOnLoad = true;
  const p = meta.period;
  const info = wb.addWorksheet("Info");

  for (const g of sel.groups) {
    const dName = dataSheetName(g.name); const sName = summarySheetName(g.name);
    const { last } = dataSheet(wb, dName, g.rows,
      (n) => `IFERROR(INDEX(${q(sName)}!$E:$E,MATCH(N${n},${q(sName)}!$A:$A,0))&"","")`);
    const ws = wb.addWorksheet(sName, { views: [{ state: "frozen", ySplit: 1 }] });
    [["NID", 12], ["DA Name", 40], ["Number of usage", 15.2], ["Sum of Cost", 12], ["Related Code", 20]].forEach(([h, w], i) => {
      ws.getColumn(i + 1).width = w; ws.getCell(1, i + 1).value = h; ws.getCell(1, i + 1).font = { bold: true };
    });
    ws.getCell(1, 5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: YELLOW } };
    const range = (L) => `${q(dName)}!$${L}$2:$${L}$${Math.max(last, 2)}`;
    g.people.forEach((person, i) => {
      const n = i + 2;
      ws.getCell(n, 1).value = person.nid; ws.getCell(n, 1).numFmt = "@";
      ws.getCell(n, 2).value = person.name;
      ws.getCell(n, 3).value = { formula: `COUNTIF(${range("N")},A${n})`, result: person.count };
      ws.getCell(n, 4).value = { formula: `SUMIF(${range("N")},A${n},${range("E")})`, result: person.total };
      ws.getCell(n, 4).numFmt = NUM;
      ws.getCell(n, 5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: YELLOW } };
      ws.getCell(n, 5).numFmt = "@";
    });
    const t = g.people.length + 2; const lastP = Math.max(t - 1, 2);
    ws.getCell(t, 1).value = "Grand Total";
    ws.getCell(t, 3).value = { formula: `SUM(C2:C${lastP})`, result: g.invoices };
    ws.getCell(t, 4).value = { formula: `SUM(D2:D${lastP})`, result: g.total }; ws.getCell(t, 4).numFmt = NUM;
    for (let c = 1; c <= 5; c++) ws.getCell(t, c).font = { bold: true };
    ws.getCell(t + 2, 1).value = "Fill Related Code (GBE-FD-LON-<number>) for each person: one code per person. Leave it empty to leave the person out of this settlement.";
    ws.getCell(t + 2, 1).font = { italic: true, color: { argb: "FF555555" } };
  }
  dataSheet(wb, "Missing NID", sel.missingNid, null);
  dataSheet(wb, "Older open advances", sel.older, null);

  // Info: first sheet; the import reads the labels in column A.
  info.getColumn(1).width = 28; info.getColumn(2).width = 62; info.getColumn(3).width = 12; info.getColumn(4).width = 14;
  const put = (r, a, b, bold) => { info.getCell(r, 1).value = a; info.getCell(r, 2).value = b; info.getCell(r, 1).font = { bold: true }; if (bold) info.getCell(r, 2).font = { bold: true }; };
  info.getCell(1, 1).value = "GBE Logistics · PetroApp advances settlement"; info.getCell(1, 1).font = { bold: true, size: 14 };
  const loadedNote = meta.loadedTo && meta.loadedTo >= p.to ? meta.loadedTo : `${meta.loadedTo || "—"} (WARNING: invoices after this day are not in this sheet)`;
  const lines = [
    ["Settlement", p.label, true], ["Settlement type", p.kind], ["Drivers from", p.from], ["Drivers to", p.to],
    ["Supervisors from", p.supFrom || "— (supervisors are settled at month end)"], ["Supervisors to", p.supTo || "—"],
    ["Invoices loaded up to", loadedNote], ["Exported at", meta.at], ["Exported by", meta.by || ""],
    ["Export ID", meta.exportId], ["Fingerprint", meta.fingerprint],
  ];
  lines.forEach(([a, b, bold], i) => put(i + 3, a, b, bold));
  let r = lines.length + 4;
  ["Sheet", "People", "Invoices", "Amount"].forEach((h, i) => { const c = info.getCell(r, i + 1); c.value = h; c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BLUE } }; });
  const firstG = r + 1;
  for (const g of sel.groups) {
    r += 1;
    const d = q(dataSheetName(g.name)); const sm = q(summarySheetName(g.name)); const lastD = g.rows.length + 1; const lastS = g.people.length + 1;
    info.getCell(r, 1).value = g.name;
    info.getCell(r, 2).value = { formula: `COUNTA(${sm}!A2:A${Math.max(lastS, 2)})`, result: g.people.length };
    info.getCell(r, 3).value = { formula: `COUNTA(${d}!B2:B${Math.max(lastD, 2)})`, result: g.invoices };
    info.getCell(r, 4).value = { formula: `SUM(${d}!E2:E${Math.max(lastD, 2)})`, result: g.total }; info.getCell(r, 4).numFmt = NUM;
  }
  r += 1;
  info.getCell(r, 1).value = "Total";
  info.getCell(r, 3).value = { formula: `SUM(C${firstG}:C${Math.max(r - 1, firstG)})`, result: sel.totals.invoices };
  info.getCell(r, 4).value = { formula: `SUM(D${firstG}:D${Math.max(r - 1, firstG)})`, result: sel.totals.total }; info.getCell(r, 4).numFmt = NUM;
  for (let c = 1; c <= 4; c++) info.getCell(r, c).font = { bold: true };
  r += 2;
  put(r, "Missing NID", `${sel.missingNid.length} invoices (sheet "Missing NID": add the NID on the Invoices page; not in this settlement)`);
  put(r + 1, "Older open advances", `${sel.older.length} invoices from before this settlement, still Being Processed (listed only)`);
  r += 3;
  for (const line of [
    "How to fill: on each \"Summary For ...\" sheet, write one deduction code per person in Related Code (yellow), e.g. GBE-FD-LON-7500.",
    "A person on two sheets gets the same code on both. A person left without a code is skipped. Do not edit or move the data rows.",
    "Then import the file in the app (PetroApp Wallet > Settlements > Import codes) with the settlement date.",
  ]) { info.getCell(r, 1).value = line; info.getCell(r, 1).font = { italic: true, color: { argb: "FF555555" } }; r += 1; }
  return wb;
}

export const settlementSheetFileName = (p) => `GBE_PetroApp_Settlement_${p.kind === "first_half" ? "1-15" : `16-${p.to.slice(8, 10)}+SUP`}_${p.month}.xlsx`;

// ---------------------------------------------------------------------------
// Reading a filled workbook
// ---------------------------------------------------------------------------
const valueOf = (v) => (v && typeof v === "object" && !(v instanceof Date) ? ("result" in v ? valueOf(v.result) : cellText(v)) : v);
const textOf = (v) => { const x = valueOf(v); return x instanceof Date ? x.toISOString().slice(0, 10) : s(cellText(x)); };
const dateOf = (v) => { const x = valueOf(v); if (x instanceof Date) return x.toISOString().slice(0, 10); const t = s(x); return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : t; };
function headerMap(ws) {
  const m = {};
  ws.getRow(1).eachCell((c, i) => { const h = textOf(c.value).toLowerCase(); if (h) m[h] = i; });
  return m;
}

// -> { error } or { info: { kind, from, to, exportId, fingerprint }, period, groups: [{ name, rows, codes }] }
//    rows: [{ id, invoiceNumber, cost, nid, name, date, useType, group }]; codes: NID -> code as typed
export async function readSettlementSheet(ExcelJS, buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { return { error: "notWorkbook" }; }
  const infoWs = wb.getWorksheet("Info");
  if (!infoWs) return { error: "notSettlement" };
  const raw = {};
  infoWs.eachRow((row) => { const k = textOf(row.getCell(1).value); if (k && !(k in raw)) raw[k] = textOf(row.getCell(2).value); });
  const info = { kind: raw["Settlement type"], from: raw["Drivers from"], to: raw["Drivers to"], exportId: raw["Export ID"] || "", fingerprint: raw["Fingerprint"] || "" };
  if (!["first_half", "month_end"].includes(info.kind) || !/^\d{4}-\d{2}-\d{2}$/.test(info.from || "")) return { error: "notSettlement" };
  const period = makePeriod(info.kind, info.from.slice(0, 7));
  if (period.from !== info.from || period.to !== info.to) return { error: "notSettlement" };

  const groups = [];
  for (const ws of wb.worksheets) {
    const m = ws.name.match(/^Data For (.+)$/i);
    if (!m) continue;
    const name = m[1];
    const h = headerMap(ws);
    if (!h["record id"] || !h["nid"] || !h["cost"]) return { error: "columnsMissing", sheet: ws.name };
    const rows = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const id = textOf(row.getCell(h["record id"]).value);
      if (!id) return;
      rows.push({ id, invoiceNumber: textOf(row.getCell(h["invoice number"] || 2).value), cost: Number(valueOf(row.getCell(h["cost"]).value)) || 0,
        nid: textOf(row.getCell(h["nid"]).value), name: textOf(row.getCell(h["da name"] || 15).value), date: dateOf(row.getCell(h["date"] || 9).value),
        useType: textOf(row.getCell(h["use type"] || 12).value), group: name });
    });
    const sws = wb.worksheets.find(w => w.name.toLowerCase() === summarySheetName(name).toLowerCase());
    const codes = new Map();
    if (sws) {
      const sh = headerMap(sws);
      const nidCol = sh["nid"] || 1; const codeCol = sh["related code"] || 5;
      sws.eachRow((row, n) => {
        if (n === 1) return;
        const nid = textOf(row.getCell(nidCol).value); const code = textOf(row.getCell(codeCol).value);
        if (nid && code) codes.set(nid, code);
      });
    }
    groups.push({ name, rows, codes, hasSummary: !!sws });
  }
  if (!groups.length && !wb.getWorksheet("Missing NID")) return { error: "notSettlement" };
  return { info, period, groups };
}

// ---------------------------------------------------------------------------
// The plan of an import
// ---------------------------------------------------------------------------
// file: readSettlementSheet's result; live: every PetroApp invoice now (snake_case rows);
// usedCodes: code keys already used (on any invoice or in the settlement dates);
// fingerprintOk: the file's data rows hash to the Info fingerprint.
//   {
//     error, period, people: [{ nid, name, groups, code, fileCount, fileTotal, saveCount, saveTotal, status }],
//     changed: [{ id, invoiceNumber, nid, name, group, reason }], notInFile: [rows], rows: [to send],
//     blocked, totals: { codes, invoices, total, skipped }
//   }
//   person status: ok | noCode | badFormat | codeTwice (the code is on another person too) |
//                  twoCodes (two codes for one person) | used | nothingLeft (every invoice changed)
//   invoice reason: missing | status | coded | cost | nid | outside | duplicate
export function planSettlementImport(file, live, usedCodes, fingerprintOk = true) {
  const period = file.period;
  const out = { error: null, period, people: [], changed: [], notInFile: [], rows: [], blocked: false, fingerprintOk,
    totals: { codes: 0, invoices: 0, total: 0, skipped: 0 } };
  if (period.from < `${FIRST_MONTH}-01`) return { ...out, error: "beforeDecember", blocked: true };
  const byId = new Map((live || []).map(r => [String(r.id), r]));

  // every invoice of the file: still as exported?
  const seen = new Set();
  const good = [];
  for (const g of file.groups) {
    for (const r of g.rows) {
      const cur = byId.get(r.id);
      let reason = null;
      if (seen.has(r.id)) reason = "duplicate";
      else if (!cur) reason = "missing";
      else if (s(cur.status) !== "Being Processed") reason = "status";
      else if (s(cur.deduction_code)) reason = "coded";
      else if (k3(cur.cost) !== k3(r.cost)) reason = "cost";
      else if (s(cur.nid) !== r.nid) reason = "nid";
      else if (!isSettleable(cur) || !inSettlement(cur, period)) reason = "outside";
      seen.add(r.id);
      if (reason) out.changed.push({ id: r.id, invoiceNumber: r.invoiceNumber, nid: r.nid, name: r.name, group: g.name, reason, now: cur ? { status: s(cur.status), cost: cur.cost, nid: s(cur.nid), code: s(cur.deduction_code) } : null });
      else good.push({ ...r, code: s(g.codes.get(r.nid)) });
    }
  }
  // advances of the settlement that are not in the file (loaded after the export ...)
  out.notInFile = (live || []).filter(r => isSettleable(r) && s(r.nid) && inSettlement(r, period) && !seen.has(String(r.id))).sort(byDate);

  // per person
  const people = new Map();
  for (const g of file.groups) for (const r of g.rows) {
    if (!people.has(r.nid)) people.set(r.nid, { nid: r.nid, name: r.name, groups: new Set(), codes: new Set(), fileCount: 0, fileK: 0, ok: [] });
    const p = people.get(r.nid);
    p.groups.add(g.name); p.fileCount += 1; p.fileK += k3(r.cost);
    const code = s(g.codes.get(r.nid));
    if (code) p.codes.add(code.toUpperCase());
  }
  for (const r of good) people.get(r.nid).ok.push(r);
  const codeOwners = new Map();
  for (const p of people.values()) for (const c of p.codes) { if (!codeOwners.has(c)) codeOwners.set(c, new Set()); codeOwners.get(c).add(p.nid); }

  for (const p of people.values()) {
    const codes = [...p.codes];
    const code = codes[0] || "";
    const send = p.ok.filter(r => r.code);
    let status = "ok";
    if (!codes.length) status = "noCode";
    else if (codes.length > 1) status = "twoCodes";
    else if (!CODE_FORMAT.test(code)) status = "badFormat";
    else if (codeOwners.get(code).size > 1) status = "codeTwice";
    else if (usedCodes.has(codeKey(code))) status = "used";
    else if (!send.length) status = "nothingLeft";
    const row = { nid: p.nid, name: p.name, groups: [...p.groups], code: codes.join(" / "), fileCount: p.fileCount, fileTotal: fromK3(p.fileK),
      saveCount: status === "ok" ? send.length : 0, saveTotal: status === "ok" ? fromK3(send.reduce((n, r) => n + k3(r.cost), 0)) : 0, status };
    out.people.push(row);
    if (status === "ok") for (const r of send) out.rows.push({ invoice_id: r.id, code, nid: r.nid, cost: r.cost, group: r.group });
  }
  out.people.sort((a, b) => (a.status === "ok") - (b.status === "ok") || a.name.localeCompare(b.name));
  out.blocked = out.people.some(p => ["twoCodes", "badFormat", "codeTwice", "used"].includes(p.status));
  out.totals = { codes: out.people.filter(p => p.status === "ok").length, invoices: out.rows.length,
    total: fromK3(out.rows.reduce((n, r) => n + k3(r.cost), 0)), skipped: out.people.filter(p => p.status === "noCode" || p.status === "nothingLeft").length };
  return out;
}

// What the import function receives.
export const importPayload = (plan, file, settledOn, fileName) => ({
  kind: plan.period.kind, period_from: plan.period.from, period_to: plan.period.to, settled_on: settledOn,
  file_name: fileName || null, export_id: file.info.exportId || null, export_hash: file.info.fingerprint || null, rows: plan.rows,
});
