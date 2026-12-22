// PetroApp Wallet: Consumption & Budget report (Excel), a management report that looks like the
// page (decided 21 Dec).  Built from the page's budget model, so every number is the page's.
//   1 Summary   one A4 landscape page: header (rate basis, budget days, export), five KPI tiles
//               (balance, per day, days it lasts, budget, recharge needed), one table by project
//               (consumption, per day, budget, share; fuel + services), a services line, notes.
//   2 By card   Card | Project | Consumption | Per day | Budget | Share; total = Summary.
//   3 Daily     Date | one column per project | Total; total = Summary.
// Consumption amounts are numbers (the page's sums, kept to 3 decimals so totals add up exactly,
// shown to 2); per day, budget, shares, tiles and totals are formulas, with the page's value
// cached.  Sheets 2–3 point at the Summary and check their total against it.  Projects come from
// the shared rule (invoiceProject.js).  English, left to right, like the other exports (#25).
import { SUPERVISOR_GROUP, branchClass, projectsOf, projectText } from "./invoiceProject";
import { addDays } from "./petroWalletData";

export const consumptionFileName = (from, to) => `GBE_PetroApp_Consumption_Budget_${from}_to_${to}.xlsx`;
export const SHEETS = ["Summary", "By card", "Daily"];
export const NOT_MAPPED = "Not mapped yet";
export const NOT_ON_CARD = "Not on a card";
export const MONEY2 = "#,##0.00;[Red]-#,##0.00";
export const BASIS_LABEL = { "7d": "Last 7 days", "30d": "Last 30 days" };
export const SAME = "= Summary ✓";

// the page's colours (wallet.css)
const C = {
  green: "FF1F4D3D", white: "FFFFFFFF", ink: "FF1F2937", muted: "FF6B7280", line: "FFD9DEE3", totalFill: "FFE8F1EC",
  blueBg: "FFE9EDFC", blueInk: "FF3854C9", okBg: "FFE3F7EA", okInk: "FF15803D", badBg: "FFFDE3E3", badInk: "FFDC2626",
  orangeInk: "FFB45309",
};
const fill = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const r3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDay = (s) => (s ? `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : "—");
const fmtRange = (a, b) => `${fmtDay(a)} – ${fmtDay(b)}`;
const money = (n) => Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f = (formula, result) => ({ formula, result });
const toD = (s) => new Date(`${s}T00:00:00Z`);
const basisText = (k) => BASIS_LABEL[k] || k;

function sheet(wb, name, widths, freezeRows) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: freezeRows, showGridLines: false, zoomScale: 100 }],
    pageSetup: {
      paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: name === "Summary" ? 1 : 0,
      horizontalCentered: true, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      ...(name === "Summary" ? {} : { printTitlesRow: "4:4" }),   // the header row on every printed page
    },
  });
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.headerFooter = { oddFooter: "&L&8GBE Logistics — PetroApp Wallet&R&8Page &P of &N" };
  return ws;
}
const col = (n) => String.fromCharCode(64 + n);
// the dark green title bar across the sheet
function titleBar(ws, text, cols) {
  ws.mergeCells(1, 1, 1, cols);
  const c = ws.getCell(1, 1);
  c.value = text; c.font = { bold: true, size: 15, color: { argb: C.white } }; c.fill = fill(C.green);
  c.alignment = { vertical: "middle", indent: 1 };
  ws.getRow(1).height = 32;
}
// a table header row (dark green, white)
function headRow(ws, row, heads, left = 1) {
  heads.forEach((h, i) => {
    const c = ws.getCell(row, i + 1);
    c.value = h; c.font = { bold: true, size: 10, color: { argb: C.white } }; c.fill = fill(C.green);
    c.alignment = { vertical: "middle", horizontal: i < left ? "left" : "right", wrapText: true, indent: i === 0 ? 1 : 0 };
  });
  ws.getRow(row).height = 30;
}
function bodyCell(c, { num = false, pct = false, bold = false, color = C.ink, indent = 0 } = {}) {
  c.font = { size: 10, bold, color: { argb: color } };
  c.alignment = { vertical: "middle", horizontal: num || pct ? "right" : "left", indent };
  if (num) c.numFmt = MONEY2;
  if (pct) c.numFmt = "0.0%";
  c.border = { bottom: { style: "hair", color: { argb: C.line } } };
}
function totalRow(ws, row, n) {
  for (let i = 1; i <= n; i++) {
    const c = ws.getCell(row, i);
    c.font = { ...(c.font || {}), size: 10, bold: true, color: { argb: C.ink } }; c.fill = fill(C.totalFill);
    c.border = { top: { style: "thin", color: { argb: C.green } }, bottom: { style: "thin", color: { argb: C.green } } };
  }
  ws.getRow(row).height = 22;
}
function note(ws, row, text, n, { color = C.muted, size = 9 } = {}) {
  ws.mergeCells(row, 1, row, n);
  const c = ws.getCell(row, 1);
  c.value = text; c.font = { size, color: { argb: color } }; c.alignment = { wrapText: true, vertical: "top", indent: 1 };
}
function sumCells(ws, row, list) {
  for (const [n, v, fmt] of list) { const c = ws.getCell(row, n); c.value = v; c.numFmt = fmt; c.alignment = { horizontal: "right", vertical: "middle" }; }
}

// one amount per day of from..to for a set of model rows (their invoices + services)
function perDay(rows, days) {
  const by = new Map();
  for (const r of rows) {
    for (const i of r.invoices || []) by.set(i.date, (by.get(i.date) || 0) + Math.round(Number(i.cost || 0) * 1000));
    for (const s of r.serviceList || []) by.set(s.date, (by.get(s.date) || 0) + Math.round(Number(s.total || 0) * 1000));
  }
  return days.map(d => (by.get(d) || 0) / 1000);
}

// input: the Consumption page's { budget (budgetModel), balance, loadedTo, today }; opts: { by, at }
export function buildConsumptionWorkbook(ExcelJS, { budget: b, balance, loadedTo, today }, { by = "", at = "" } = {}) {
  const m = b.model; const fc = b.basis;
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics"; wb.created = new Date();
  const N = 5;
  const ws = sheet(wb, "Summary", [30, 21, 21, 23, 21], 4);
  const S = "Summary";

  // ---- header
  titleBar(ws, "GBE — PetroApp Wallet: Consumption & Budget", N);
  const pair = (row, l1, v1, l2, v2) => {
    const a = ws.getCell(row, 1); a.value = l1; a.font = { size: 9, color: { argb: C.muted } }; a.alignment = { indent: 1, vertical: "middle" };
    ws.mergeCells(row, 2, row, 3);
    const b2 = ws.getCell(row, 2); b2.value = v1; b2.font = { size: 10, bold: true, color: { argb: C.ink } }; b2.alignment = { vertical: "middle" };
    const d = ws.getCell(row, 4); d.value = l2; d.font = { size: 9, color: { argb: C.muted } }; d.alignment = { horizontal: "right", vertical: "middle" };
    const e = ws.getCell(row, 5); e.value = v2; e.font = { size: 10, bold: true, color: { argb: C.ink } }; e.alignment = { horizontal: "right", vertical: "middle" }; e.numFmt = "0";
    ws.getRow(row).height = 18;
  };
  pair(2, "Rate basis", `${basisText(fc.key)} · ${fmtRange(fc.from, fc.to)}`, "Basis days", fc.days);
  pair(3, "Budget", b.days ? fmtRange(b.from, b.to) : "—", "Budget days", b.days);
  pair(4, "Exported", `${at || fmtDay(today)}${by ? ` · by ${by}` : ""}`, "Not loaded yet (days)", b.notLoadedDays);
  const BASIS_DAYS = `${S}!$E$2`; const BUDGET_DAYS = `${S}!$E$3`;

  // ---- the table's rows first: the tiles point at its total
  const T0 = 10; // section title; T0+1 = header
  const rows = m.byProject.rows.map(r => ({ name: r.name, total: r3(r.fuel) + r3(r.services) }));
  if (m.supervisor.count) rows.push({ name: SUPERVISOR_GROUP, total: r3(m.supervisor.fuel) + r3(m.supervisor.services), group: true });
  if (m.notMapped.total) rows.push({ name: NOT_MAPPED, total: r3(m.notMapped.fuel) + r3(m.notMapped.services), out: true });
  const first = T0 + 2; const last = first + rows.length - 1; const TOT = last + 1;
  const grand = rows.reduce((n, r) => n + r.total, 0);
  const rate = fc.days ? grand / fc.days : 0;

  // ---- KPI tiles (rows 6–8), like the page's
  const tile = (n, label, value, fmt, sub, tone = "blue") => {
    const bg = tone === "ok" ? C.okBg : tone === "bad" ? C.badBg : C.blueBg;
    const ink = tone === "ok" ? C.okInk : tone === "bad" ? C.badInk : C.blueInk;
    const edge = { style: "medium", color: { argb: C.white } };
    [[6, label, { size: 9, color: { argb: ink } }], [7, value, { size: 18, bold: true, color: { argb: tone === "blue" ? C.ink : ink } }], [8, sub, { size: 9, color: { argb: C.muted } }]]
      .forEach(([r, v, font]) => {
        const c = ws.getCell(r, n);
        c.value = v; c.font = font; c.fill = fill(bg);
        c.alignment = { vertical: r === 7 ? "middle" : r === 6 ? "bottom" : "top", indent: 1, wrapText: r !== 7 };
        c.border = { left: edge, right: edge, ...(r === 6 ? { top: edge } : {}), ...(r === 8 ? { bottom: edge } : {}) };
        if (r === 7 && fmt) c.numFmt = fmt;
      });
  };
  const bal = Number(balance) || 0;
  const lastsDays = rate > 0 && bal > 0 ? Math.floor(bal / rate) : 0;
  const budget = rate * b.days; const notLoaded = rate * b.notLoadedDays;
  const recharge = Math.max(0, budget + notLoaded - bal);
  tile(1, "Current balance (SAR)", bal, MONEY2, `Invoices loaded up to ${fmtDay(loadedTo)}`);
  tile(2, "Average per day (SAR)", f(`IF(${BASIS_DAYS}>0,$B$${TOT}/${BASIS_DAYS},0)`, rate), MONEY2, `${basisText(fc.key)} ÷ ${fc.days} days`);
  tile(3, "Days the balance lasts", f("IF(AND($B$7>0,$A$7>0),ROUND($A$7/$B$7-0.5,0),0)", lastsDays), "#,##0",
    b.runsOut ? `Runs out ${fmtDay(b.runsOut)}` : "No consumption in the basis");
  tile(4, `Budget, ${b.days} days (SAR)`, f(`$D$${TOT}`, budget), MONEY2, `Per day × ${b.days} days`);
  tile(5, "Recharge needed (SAR)", f("IF($D$7+$B$7*$E$4-$A$7>0,$D$7+$B$7*$E$4-$A$7,0)", recharge), MONEY2,
    recharge === 0 ? "Covered by the balance" : `Budget${b.notLoadedDays ? " + not loaded yet" : ""} − balance`, recharge === 0 ? "ok" : "bad");
  ws.getRow(5).height = 8; ws.getRow(6).height = 22; ws.getRow(7).height = 34; ws.getRow(8).height = 30; ws.getRow(9).height = 10;

  // ---- table by project
  const title = ws.getCell(T0, 1);
  title.value = `Consumption and budget by project — ${basisText(fc.key).toLowerCase()}, fuel + services`;
  title.font = { bold: true, size: 11, color: { argb: C.green } };
  ws.getRow(T0).height = 22;
  headRow(ws, T0 + 1, ["Project", "Consumption (SAR)", "Per day (SAR)", `Budget, ${b.days} days (SAR)`, "Share"]);
  rows.forEach((r, k) => {
    const row = first + k; const color = r.out ? C.orangeInk : C.ink; const pd = fc.days ? r.total / fc.days : 0;
    const a = ws.getCell(row, 1); a.value = r.name; bodyCell(a, { bold: !r.out, color, indent: 1 }); if (r.group) a.font = { ...a.font, italic: true };
    const bC = ws.getCell(row, 2); bC.value = r.total; bodyCell(bC, { num: true, color });
    const c = ws.getCell(row, 3); c.value = f(`IF(${BASIS_DAYS}>0,B${row}/${BASIS_DAYS},0)`, pd); bodyCell(c, { num: true, color });
    const d = ws.getCell(row, 4); d.value = f(`C${row}*${BUDGET_DAYS}`, pd * b.days); bodyCell(d, { num: true, color });
    const e = ws.getCell(row, 5); e.value = f(`IF($B$${TOT}<>0,B${row}/$B$${TOT},0)`, grand ? r.total / grand : 0); bodyCell(e, { pct: true, color });
    ws.getRow(row).height = 20;
  });
  const sum = (L, v) => f(rows.length ? `SUM(${L}${first}:${L}${last})` : "0", v);
  ws.getCell(TOT, 1).value = "Total"; ws.getCell(TOT, 1).alignment = { indent: 1, vertical: "middle" };
  sumCells(ws, TOT, [[2, sum("B", grand), MONEY2], [3, sum("C", rate), MONEY2], [4, sum("D", budget), MONEY2],
    [5, f(`IF($B$${TOT}<>0,B${TOT}/$B$${TOT},0)`, grand ? 1 : 0), "0.0%"]]);
  totalRow(ws, TOT, N);

  let r = TOT + 1;
  if (m.services > 0) { note(ws, r, `Includes services (oil changes and other services, by their own project): ${money(m.services)} SAR.`, N); r += 1; }
  r += 1;
  const notes = [
    `Rate = consumption in the ${basisText(fc.key).toLowerCase()} (${fmtRange(fc.from, fc.to)}) ÷ ${fc.days} days, fuel and services; voided service invoices are excluded.`,
    m.notMapped.total ? `${money(m.notMapped.total)} SAR is not mapped to a project yet (PetroApp Wallet › Consumption › Map them).` : "Every invoice is in a project or on a supervisor card.",
    b.notLoadedDays ? `Invoices are loaded up to ${fmtDay(loadedTo)}: the ${b.notLoadedDays} days since are estimated at the same rate (${money(notLoaded)} SAR) and included in Recharge needed.` : "",
    m.supervisor.count ? `"${SUPERVISOR_GROUP}" are the supervisors' own cards, not a project; one row per card is in By card (there with its LH Use).` : "",
    "LH Use = ADM, on a supervisor card too. The same project rule as every wallet page.",
  ].filter(Boolean).join(" ");
  note(ws, r, notes, N); ws.getRow(r).height = 56;
  const SUM_TOTAL = `${S}!$B$${TOT}`; const SUM_BUDGET = `${S}!$D$${TOT}`;
  const check = (sh, row, n, cond) => {
    const c = sh.getCell(row, n);
    c.value = f(`IF(${cond},"${SAME}","Differs from the Summary")`, SAME);
    c.font = { size: 9, color: { argb: C.okInk } }; c.alignment = { horizontal: "right" };
  };

  // ---- 2 By card
  {
    const cw = sheet(wb, "By card", [22, 26, 20, 18, 22, 11], 4);
    titleBar(cw, "Consumption and budget by card", 6);
    note(cw, 2, `${basisText(fc.key)} · ${fmtRange(fc.from, fc.to)} · budget ${b.days} days · fuel + services`, 6);
    headRow(cw, 4, ["Card", "Project", "Consumption (SAR)", "Per day (SAR)", `Budget, ${b.days} days (SAR)`, "Share"], 2);
    const list = m.byCard.rows.map(x => ({ name: x.name, project: projectText(projectsOf(x.invoices, x.serviceList), NOT_MAPPED), total: r3(x.fuel) + r3(x.services) }));
    list.sort((a, z) => z.total - a.total || a.name.localeCompare(z.name, "en", { numeric: true }));
    const offTotal = r3(m.offCard.fuel) + r3(m.offCard.services);
    if (offTotal || m.offCard.count || m.offCard.serviceCount) {
      // where those invoices go: the same projects as the Summary (shared rule)
      const all = [...m.byProject.rows, ...m.notMapped.list];
      const inv = all.flatMap(x => x.invoices || []).filter(i => branchClass(i.branch) !== "card");
      const svc = all.flatMap(x => x.serviceList || []).filter(x => !(x.card && branchClass(x.card) === "card"));
      list.push({ name: NOT_ON_CARD, project: projectText(projectsOf(inv, svc), NOT_MAPPED), total: offTotal, out: true });
    }
    const f1 = 5; const l1 = f1 + list.length - 1; const t1 = l1 + 1;
    list.forEach((x, k) => {
      const row = f1 + k; const color = x.out ? C.orangeInk : C.ink; const pd = fc.days ? x.total / fc.days : 0;
      const a = cw.getCell(row, 1); a.value = x.name; bodyCell(a, { bold: !x.out, color, indent: 1 });
      const p = cw.getCell(row, 2); p.value = x.project; bodyCell(p, { color: !x.out && x.project.includes(NOT_MAPPED) ? C.orangeInk : C.ink }); p.alignment = { wrapText: true, vertical: "middle" };
      const c = cw.getCell(row, 3); c.value = x.total; bodyCell(c, { num: true, color });
      const d = cw.getCell(row, 4); d.value = f(`IF(${BASIS_DAYS}>0,C${row}/${BASIS_DAYS},0)`, pd); bodyCell(d, { num: true, color });
      const e = cw.getCell(row, 5); e.value = f(`D${row}*${BUDGET_DAYS}`, pd * b.days); bodyCell(e, { num: true, color });
      const s = cw.getCell(row, 6); s.value = f(`IF(${SUM_TOTAL}<>0,C${row}/${SUM_TOTAL},0)`, grand ? x.total / grand : 0); bodyCell(s, { pct: true, color });
      cw.getRow(row).height = x.out ? 34 : 20;
    });
    const tot = list.reduce((n, x) => n + x.total, 0); const pd = fc.days ? tot / fc.days : 0;
    const sm = (L, v) => f(list.length ? `SUM(${L}${f1}:${L}${l1})` : "0", v);
    cw.getCell(t1, 1).value = "Total"; cw.getCell(t1, 1).alignment = { indent: 1, vertical: "middle" };
    sumCells(cw, t1, [[3, sm("C", tot), MONEY2], [4, sm("D", pd), MONEY2], [5, sm("E", pd * b.days), MONEY2],
      [6, f(`IF(${SUM_TOTAL}<>0,C${t1}/${SUM_TOTAL},0)`, grand ? tot / grand : 0), "0.0%"]]);
    totalRow(cw, t1, 6);
    check(cw, t1 + 1, 5, `AND(ROUND(C${t1}-${SUM_TOTAL},2)=0,ROUND(E${t1}-${SUM_BUDGET},2)=0)`);
    note(cw, t1 + 3, `"${NOT_ON_CARD}" = invoices whose Branch is not a GBE-CRD card (project branches, Supervisor, empty) and services without a card. "${SUPERVISOR_GROUP}" = a supervisor's own card, not a project.`, 6);
    cw.getRow(t1 + 3).height = 30;
  }

  // ---- 3 Daily
  {
    const cols = m.byProject.rows.map(x => ({ name: x.name, rows: [x] }));
    if (m.supervisor.count) cols.push({ name: SUPERVISOR_GROUP, rows: m.supervisor.cards });
    if (m.notMapped.total) cols.push({ name: NOT_MAPPED, rows: m.notMapped.list, out: true });
    const n = cols.length + 2;
    const days = []; for (let d = fc.from; d <= fc.to; d = addDays(d, 1)) days.push(d);
    const vals = cols.map(x => perDay(x.rows, days));
    const dw = sheet(wb, "Daily", [18, ...cols.map(x => (x.name.length > 14 ? 17 : 14)), 16], 4);
    titleBar(dw, "Consumption per day, by project (SAR)", n);
    note(dw, 2, `${basisText(fc.key)} · ${fmtRange(fc.from, fc.to)} · fuel + services`, n);
    headRow(dw, 4, ["Date", ...cols.map(x => x.name), "Total"]);
    const f1 = 5; const l1 = f1 + days.length - 1; const t1 = l1 + 1;
    days.forEach((d, j) => {
      const row = f1 + j;
      const a = dw.getCell(row, 1); a.value = toD(d); bodyCell(a, { indent: 1 }); a.numFmt = "ddd d mmm yyyy";
      const dayTotal = vals.reduce((s, v) => s + Math.round(v[j] * 1000), 0) / 1000;
      cols.forEach((x, k) => { const c = dw.getCell(row, k + 2); c.value = vals[k][j]; bodyCell(c, { num: true, color: x.out ? C.orangeInk : C.ink }); });
      const t = dw.getCell(row, n); t.value = f(cols.map((_, k) => `${col(k + 2)}${row}`).join("+") || "0", dayTotal); bodyCell(t, { num: true, bold: true });
    });
    dw.getCell(t1, 1).value = "Total"; dw.getCell(t1, 1).alignment = { indent: 1, vertical: "middle" };
    sumCells(dw, t1, Array.from({ length: n - 1 }, (_, i) => {
      const k = i + 2; const L = col(k);
      const v = k === n ? grand : vals[k - 2].reduce((s, x) => s + Math.round(x * 1000), 0) / 1000;
      return [k, f(days.length ? `SUM(${L}${f1}:${L}${l1})` : "0", v), MONEY2];
    }));
    totalRow(dw, t1, n);
    check(dw, t1 + 1, n, `ROUND(${col(n)}${t1}-${SUM_TOTAL},2)=0`);
  }
  return wb;
}

export async function downloadConsumptionWorkbook(input, opts) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = buildConsumptionWorkbook(ExcelJS, input, opts);
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = consumptionFileName(input.budget.basis.from, input.budget.basis.to);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
