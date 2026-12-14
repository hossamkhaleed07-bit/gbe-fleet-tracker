// Settlements per deduction code (070): what setting a date for a code or a range would do
// (the same rules the database checks), and the "PetroApp-settlements" workbook of the
// Settlements page (English): one row per code, every invoice on a second sheet, and a check
// that the two agree.
import { codeKey, sumOf } from "./petroWalletData";
import { nidText } from "./petroWalletExport";

const RANGE = /^(.*[^0-9])?([0-9]+)$/;

// What petroapp_wallet_set_settlement_date would do with these inputs, from the invoices on
// the page.  current: code key -> { date } (currentSettlementDates).
//   { error, rows: [{ code, key, count, total, last, current, status }], missing, needsReason, blocked }
//   status: new | change | same | before (the date is before the code's latest invoice)
export function planSettlementDates(all, current, fromCode, toCode, date) {
  const from = codeKey(fromCode); const to = codeKey(toCode);
  const out = { error: null, rows: [], missing: [], needsReason: false, blocked: false };
  if (!from) return out;
  let match = (k) => k === from; let lo = null; let hi = null; let prefix = "";
  if (to && to !== from) {
    const a = from.match(RANGE); const b = to.match(RANGE);
    if (!a || !b || (b[1] !== undefined && b[1] !== (a[1] || ""))) return { ...out, error: "PETRO_WALLET_CODE_RANGE_PREFIX" };
    prefix = a[1] || "";
    if (a[2].length > 15 || b[2].length > 15) return { ...out, error: "PETRO_WALLET_CODE_RANGE_TOO_BIG" };
    lo = Number(a[2]); hi = Number(b[2]);
    if (lo > hi) return { ...out, error: "PETRO_WALLET_CODE_RANGE_ORDER" };
    if (hi - lo >= 1000) return { ...out, error: "PETRO_WALLET_CODE_RANGE_TOO_BIG" };
    match = (k) => k.startsWith(prefix) && /^[0-9]{1,15}$/.test(k.slice(prefix.length)) && Number(k.slice(prefix.length)) >= lo && Number(k.slice(prefix.length)) <= hi;
  }
  const codes = new Map();
  for (const i of all || []) {
    if (i.kind !== "settled" || !i.code) continue;
    const k = codeKey(i.code);
    if (!match(k)) continue;
    if (!codes.has(k)) codes.set(k, { code: i.code.trim(), key: k, list: [] });
    codes.get(k).list.push(i);
  }
  const num = (k) => (lo == null ? 0 : Number(k.slice(prefix.length)));
  out.rows = [...codes.values()].sort((a, b) => num(a.key) - num(b.key) || a.key.localeCompare(b.key)).map(({ code, key, list }) => {
    const last = list.reduce((m, i) => (i.date > m ? i.date : m), list[0].date);
    const cur = current?.get(key)?.date || null;
    const status = date && date < last ? "before" : cur && cur === date ? "same" : cur ? "change" : "new";
    return { code, key, count: list.length, total: sumOf(list), last, current: cur, status };
  });
  if (lo != null) {
    const found = new Set(out.rows.map(r => num(r.key)));
    for (let n = lo; n <= hi; n++) if (!found.has(n)) out.missing.push(`${prefix}${n}`);
  }
  out.needsReason = out.rows.some(r => r.status === "change");
  out.blocked = out.rows.some(r => r.status === "before");
  if (!out.rows.length) out.error = "PETRO_WALLET_SETTLEMENT_NO_CODES";
  return out;
}

// ---------------------------------------------------------------------------
// The workbook
// ---------------------------------------------------------------------------
const GREEN = "FF1F4D3D";   // same as petroWalletExport.js
const MONEY = "#,##0.00;[Red]-#,##0.00";
const HEAD_ROW = 6;
const TOTAL_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8F0EC" } };
const NO_CODE = "(no code)";
const toDate = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00Z`) : null);

export const settlementsFileName = (from, to) => `GBE_PetroApp_Settlements_${from}_to_${to}.xlsx`;

// "Ahmed A.", "Supervisor of GBE-CRD-23", "Not in the driver list" (+ N more people).
function personText(r) {
  const p = r.person || {};
  const who = p.cardOnly || (!p.nidLast4 && !p.name) ? `Supervisor of ${p.card || "?"}` : p.name || "Not in the driver list";
  return r.people > 1 ? `${who} (+${r.people - 1} more)` : who;
}

function titleBlock(ws, title, meta) {
  ws.getCell("A1").value = "GBE Logistics"; ws.getCell("A1").font = { bold: true, size: 14, color: { argb: GREEN } };
  ws.getCell("A2").value = title; ws.getCell("A2").font = { bold: true, size: 12 };
  ws.getCell("A3").value = `Period: ${meta.from} to ${meta.to}`;
  ws.getCell("A4").value = `Exported: ${meta.at}${meta.by ? ` by ${meta.by}` : ""}`;
  for (const a of ["A3", "A4"]) ws.getCell(a).font = { color: { argb: "FF555555" } };
}
function header(ws, cols) {
  cols.forEach((c, i) => {
    ws.getColumn(i + 1).width = c.width;
    const h = ws.getCell(HEAD_ROW, i + 1);
    h.value = c.header;
    h.font = { bold: true, color: { argb: "FFFFFFFF" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    h.alignment = { vertical: "middle", wrapText: true };
  });
  ws.getRow(HEAD_ROW).height = 30;
}
const L = (n) => String.fromCharCode(64 + n);   // 1 -> A (fewer than 27 columns)

// model: { tracked, before } as settlementsView returns them, each row with .invoices (the
// invoices behind it); meta: { from, to, by, at, isAdmin }.
export function buildSettlementsWorkbook(ExcelJS, model, meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics"; wb.calcProperties.fullCalcOnLoad = true;
  const rows = [...model.tracked.rows, ...model.before.rows];
  const invoices = rows.flatMap(r => [...r.invoices].sort((a, b) => a.date.localeCompare(b.date) || String(a.invoiceNumber || "").localeCompare(String(b.invoiceNumber || ""))).map(i => ({ r, i })));

  // Sheet 2 first (sheet 1 refers to its rows)
  const s2Cols = [
    { header: "Deduction Code", key: "code", width: 22 }, { header: "Invoice No.", key: "inv", width: 18 },
    { header: "Invoice Date", key: "date", width: 13 }, { header: "Use Type", key: "use", width: 14 }, { header: "Amount", key: "amount", width: 14 },
  ];
  const first2 = HEAD_ROW + 1; const last2 = HEAD_ROW + Math.max(invoices.length, 1);
  const inv = (col) => `Invoices!$${col}$${first2}:$${col}$${last2}`;

  // Sheet 1
  const ws = wb.addWorksheet("Settlements", { views: [{ state: "frozen", ySplit: HEAD_ROW }] });
  titleBlock(ws, "Settlements by Deduction Code", meta);
  const cols = [
    { header: "Deduction Code", width: 22 }, { header: "Person", width: 30 }, { header: "NID", width: 13 }, { header: "Card", width: 14 },
    { header: "Invoices", width: 10 }, { header: "First Invoice Date", width: 13 }, { header: "Last Invoice Date", width: 13 },
    { header: "Settlement Date", width: 13 }, { header: "Estimated", width: 10 }, { header: "Amount", width: 14 },
    { header: "Invoices (sheet Invoices)", width: 12 }, { header: "Amount (sheet Invoices)", width: 14 }, { header: "Check", width: 10 },
  ];
  header(ws, cols);
  let r = HEAD_ROW;
  for (const row of rows) {
    r += 1;
    const code = row.code || NO_CODE;
    const values = [code, personText(row), nidText(row.person, meta.isAdmin), row.cards.join(", ") || row.person?.card || "", row.count,
      toDate(row.first), toDate(row.last), toDate(row.date), row.estimated ? "Yes" : "No", row.total];
    values.forEach((v, c) => { ws.getCell(r, c + 1).value = v; });
    ws.getCell(r, 1).numFmt = "@"; ws.getCell(r, 3).numFmt = "@";
    for (const c of [6, 7, 8]) ws.getCell(r, c).numFmt = "yyyy-mm-dd";
    ws.getCell(r, 10).numFmt = MONEY;
    ws.getCell(r, 11).value = { formula: `COUNTIF(${inv("A")},A${r})`, result: row.invoices.length };
    ws.getCell(r, 12).value = { formula: `SUMIF(${inv("A")},A${r},${inv("E")})`, result: sumOf(row.invoices) };
    ws.getCell(r, 12).numFmt = MONEY;
    ws.getCell(r, 13).value = { formula: `IF(AND(K${r}=E${r},ROUND(L${r}-J${r},2)=0),"OK","CHECK")`, result: row.invoices.length === row.count && sumOf(row.invoices) === row.total ? "OK" : "CHECK" };
  }
  const first = HEAD_ROW + 1; const last = Math.max(r, first);
  const rng = (c) => `${L(c)}${first}:${L(c)}${last}`;
  const totals = (label, opts, cells) => {
    r += 1;
    ws.getCell(r, 1).value = label;
    for (const [c, v] of Object.entries(cells)) { ws.getCell(r, Number(c)).value = v; if (Number(c) >= 10 && Number(c) <= 12 && Number(c) !== 11) ws.getCell(r, Number(c)).numFmt = MONEY; }
    for (let c = 1; c <= cols.length; c++) { ws.getCell(r, c).font = { bold: true }; if (opts.fill) ws.getCell(r, c).fill = TOTAL_FILL; }
  };
  const all = sumOf(rows, (x) => x.total); const count = rows.reduce((n, x) => n + x.count, 0);
  const sumInv = sumOf(invoices, (x) => x.i.cost);
  totals("Total", { fill: true }, {
    2: { formula: `COUNTA(${rng(1)})&" codes"`, result: `${rows.length} codes` },
    5: { formula: `SUM(${rng(5)})`, result: count }, 10: { formula: `SUM(${rng(10)})`, result: all },
    11: { formula: `SUM(${rng(11)})`, result: invoices.length }, 12: { formula: `SUM(${rng(12)})`, result: sumInv },
    13: { formula: `IF(AND(COUNTIF(${rng(13)},"CHECK")=0,ROUND(SUM(${inv("E")})-J${r + 1},2)=0),"OK","CHECK")`, result: invoices.length === count && sumInv === all ? "OK" : "CHECK" },
  });
  const tracked = model.tracked.total; const before = model.before.total;
  totals("Settled in the period (Estimated = No)", {}, {
    5: { formula: `SUMIFS(${rng(5)},${rng(9)},"No")`, result: model.tracked.count }, 10: { formula: `SUMIFS(${rng(10)},${rng(9)},"No")`, result: tracked } });
  totals("Settled before tracking, date estimated (Estimated = Yes; not in the period's settlements)", {}, {
    5: { formula: `SUMIFS(${rng(5)},${rng(9)},"Yes")`, result: model.before.count }, 10: { formula: `SUMIFS(${rng(10)},${rng(9)},"Yes")`, result: before } });
  if (rows.length) ws.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: last, column: cols.length } };
  else ws.getCell(first, 1).value = "No settlements in this period.";
  r += 2;
  ws.getCell(r, 1).value = "Estimated: no real settlement date has been set for the code yet; the date shown is the end of the half-month (15th or month-end) of its latest invoice. "
    + "Check: the invoices and amount of each code on the Invoices sheet equal this sheet.";
  ws.getCell(r, 1).font = { italic: true, color: { argb: "FF555555" } };

  // Sheet 2
  const w2 = wb.addWorksheet("Invoices", { views: [{ state: "frozen", ySplit: HEAD_ROW }] });
  titleBlock(w2, "Every invoice under each deduction code", meta);
  header(w2, s2Cols);
  let r2 = HEAD_ROW;
  for (const { r: row, i } of invoices) {
    r2 += 1;
    w2.getCell(r2, 1).value = row.code || NO_CODE; w2.getCell(r2, 1).numFmt = "@";
    w2.getCell(r2, 2).value = i.invoiceNumber || ""; w2.getCell(r2, 2).numFmt = "@";
    w2.getCell(r2, 3).value = toDate(i.date); w2.getCell(r2, 3).numFmt = "yyyy-mm-dd";
    w2.getCell(r2, 4).value = i.useType || "";
    w2.getCell(r2, 5).value = i.noCost ? null : i.cost; w2.getCell(r2, 5).numFmt = MONEY;
  }
  r2 += 1;
  w2.getCell(r2, 1).value = "Total";
  w2.getCell(r2, 2).value = { formula: `COUNTA(B${first2}:B${last2})&" invoices"`, result: `${invoices.length} invoices` };
  w2.getCell(r2, 5).value = { formula: `SUM(E${first2}:E${last2})`, result: sumInv }; w2.getCell(r2, 5).numFmt = MONEY;
  for (let c = 1; c <= 5; c++) { w2.getCell(r2, c).font = { bold: true }; w2.getCell(r2, c).fill = TOTAL_FILL; }
  if (invoices.length) w2.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: HEAD_ROW + invoices.length, column: 5 } };
  return wb;
}

export async function downloadSettlementsWorkbook(model, meta) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = buildSettlementsWorkbook(ExcelJS, model, meta);
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = settlementsFileName(meta.from, meta.to);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
