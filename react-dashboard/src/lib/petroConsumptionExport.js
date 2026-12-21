// PetroApp Wallet consumption workbook: what the Consumption page shows, short (decided 21 Dec).
//   1 Summary     window, rate basis, balance, consumption, per day, days the balance lasts,
//                 budget days, estimated budget, recharge needed, checks; a small table by project.
//   2 By project  project rows, Projects total, Not mapped yet, Wallet total
//   3 By card     GBE-CRD-n rows, Cards total, Not on a card, Wallet total
//   4 Budget      per project and per card: consumption in the basis, rate per day, days, budget
// Consumption amounts are numbers (the page's sums, kept to the invoices' 3 decimals so totals
// add up exactly; shown to 2); everything else is a formula over them, with the page's value
// cached.  Every sheet's total is checked on the Summary.  English, left to right (#25).
import { OK, f, newSheet } from "./petroWalletExport";

export const consumptionFileName = (from, to) => `GBE_PetroApp_Consumption_${from}_to_${to}.xlsx`;
export const EMPTY_BRANCH = "(empty branch)";
export const SERVICES_NO_PROJECT = "(services without project)";
export const NOT_MAPPED = "Not mapped yet";
export const NOT_ON_CARD = "Not on a card";
export const MONEY2 = "#,##0.00;[Red]-#,##0.00";
export const SHEETS = ["Summary", "By project", "By card", "Budget"];
const GREEN_FILL = "FFE8F1EC";
const ORANGE = "FFB45309";
const BLUE = "FF1F4FB4";

const WINDOW_LABEL = { "7d": "Last 7 days", "30d": "Last 30 days", "this-month": "This month", "last-month": "Last month", custom: "Custom" };
export const BASIS_LABEL = { "7d": "Last 7 days", "30d": "Last 30 days" };
const r3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
const toD = (s) => new Date(`${s}T00:00:00Z`);
// a date as Excel stores it (days since 30 Dec 1899): the cached result of a date formula
const serial = (s) => (toD(s).getTime() - Date.UTC(1899, 11, 30)) / 86400000;
const unmappedLabel = (r) => (r.kind === "service" ? SERVICES_NO_PROJECT : r.name || EMPTY_BRANCH);
const check2 = (a, b) => `IF(ROUND(${a}-${b},2)=0,"${OK}","Off by "&TEXT(${a}-${b},"#,##0.000"))`;
const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
const amount = (r) => r3(r.fuel) + r3(r.services);

// The Summary's rows, in order ("_" = an empty row).  The other sheets point at them, so their
// row numbers are fixed before anything is written.
const SUMMARY = [
  "window", "from", "to", "days", "_",
  "basis", "bfrom", "bto", "bdays", "_",
  "balance", "loaded", "today", "_",
  "total", "avg", "notMapped", "rate", "lasts", "runsOut", "_",
  "bdaysN", "budget", "nlDays", "notLoaded", "recharge", "_",
  "chkProject", "chkCard", "chkBudgetP", "chkBudgetC", "_",
];

export function buildConsumptionWorkbook(ExcelJS, { model, budget: b, balance, loadedTo, today }, { by = "", at = "" } = {}) {
  const w = model.window;
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics"; wb.created = new Date();
  const meta = { from: w.from, to: w.to, by, at };

  const S = newSheet(wb, "Summary", "Consumption and estimated budget — click a value to see its formula", meta, [
    { key: "item", header: "Item", width: 42 }, { key: "value", header: "Value", width: 18 },
    { key: "c", header: "How it's calculated", width: 16 }, { key: "d", header: "", width: 16 }, { key: "e", header: "", width: 34 },
  ]);
  const P = newSheet(wb, "By project", "Consumption by project (window)", meta, rateCols("Project"));
  const C = newSheet(wb, "By card", "Consumption by card, GBE-CRD-n only (window)", meta, rateCols("Card"));
  const B = newSheet(wb, "Budget", "Estimated budget: rate per day × days", meta, [
    { key: "name", header: "Project / card", width: 30 }, { key: "basis", header: "Consumption in the basis", width: 16 },
    { key: "rate", header: "Rate per day", width: 14 }, { key: "days", header: "Days", width: 8 }, { key: "budget", header: "Budget", width: 16 },
  ]);
  for (const sh of [P, C, B]) moneyHeads(sh);

  const rowOf = Object.fromEntries(SUMMARY.map((k, i) => [k, 7 + i]).filter(([k]) => k !== "_"));
  const V = (k) => `${S.ref}!$B$${rowOf[k]}`;
  const winTotal = amount(model);

  // ---- By project / By card
  const rateSheet = (sh, rows, out, outLabel, totalLabel) => {
    const line = (name, r, style) => {
      const at2 = sh.row + 1;
      const tot = amount(r);
      add(sh, {
        name, count: r.count + r.serviceCount, fuel: r3(r.fuel), services: r3(r.services),
        total: f(`${sh.col("fuel")}${at2}+${sh.col("services")}${at2}`, tot),
        avg: f(`IF(${V("days")}>0,${sh.col("total")}${at2}/${V("days")},0)`, w.days ? tot / w.days : 0),
        share: f(`IF(${V("total")}<>0,${sh.col("total")}${at2}/${V("total")},0)`, winTotal ? tot / winTotal : 0),
      }, style);
      return at2;
    };
    const first = sh.row + 1;
    for (const r of rows) line(r.name, r);
    const last = sh.row;
    const sumRow = (label, fromRow, toRow, style) => {
      const at2 = sh.row + 1;
      const pick = (k) => rows.concat(fromRow === "wallet" ? [out] : []);
      const cached = (k) => pick(k).reduce((x, r) => x + (k === "count" ? r.count + r.serviceCount : r3(r[k])), 0);
      const sumF = (k) => (fromRow === "wallet" ? `${sh.col(k)}${toRow.t}+${sh.col(k)}${toRow.o}` : last >= first ? `SUM(${sh.col(k)}${first}:${sh.col(k)}${last})` : "0");
      const tot = cached("fuel") + cached("services");
      add(sh, {
        name: label, count: f(sumF("count"), cached("count")), fuel: f(sumF("fuel"), cached("fuel")), services: f(sumF("services"), cached("services")),
        total: f(sumF("total"), tot), avg: f(`IF(${V("days")}>0,${sh.col("total")}${at2}/${V("days")},0)`, w.days ? tot / w.days : 0),
        share: f(`IF(${V("total")}<>0,${sh.col("total")}${at2}/${V("total")},0)`, winTotal ? tot / winTotal : 0),
      }, style);
      return at2;
    };
    const t = sumRow(totalLabel, null, null, { bold: true });
    const o = line(outLabel, out);
    sh.ws.getRow(o).font = { color: { argb: ORANGE } };
    const wRow = sumRow("Wallet total", "wallet", { t, o }, { bold: true, fill: GREEN_FILL });
    return { first, last, wallet: `${sh.ref}!$${sh.col("total")}$${wRow}`, out: `${sh.ref}!$${sh.col("total")}$${o}` };
  };
  const pRef = rateSheet(P, model.byProject.rows, model.notMapped, NOT_MAPPED, "Projects total");
  if (model.notMapped.list.length) {
    P.add({});
    P.note(`${NOT_MAPPED} — map these to a project (PetroApp Wallet → Consumption → Map them):`);
    for (const r of model.notMapped.list) add(P, { name: unmappedLabel(r), count: r.count + r.serviceCount, total: r3(r.total) });
  }
  const cRef = rateSheet(C, model.byCard.rows, model.offCard, NOT_ON_CARD, "Cards total");
  if (model.offCard.names.length || model.offCard.serviceCount) {
    C.add({});
    const parts = model.offCard.names.map(x => x || EMPTY_BRANCH).concat(model.offCard.serviceCount ? ["services without a card"] : []);
    C.note(`${NOT_ON_CARD}: ${parts.join(", ")} — counted in By project.`);
  }

  // ---- Budget
  const bdays = V("bdays"); const nDays = V("bdaysN");
  const perDay = (x) => (b.basis.days ? x / b.basis.days : 0);
  const block = (title, rows, out, outLabel) => {
    const r0 = B.add({ name: title });
    B.ws.getRow(r0).font = { bold: true, color: { argb: BLUE } };
    const first = B.row + 1;
    const line = (name, total) => {
      const at2 = B.row + 1;
      add(B, {
        name, basis: r3(total),
        rate: f(`IF(${bdays}>0,${B.col("basis")}${at2}/${bdays},0)`, perDay(r3(total))),
        days: f(nDays, b.days), budget: f(`${B.col("rate")}${at2}*${B.col("days")}${at2}`, perDay(r3(total)) * b.days),
      });
      return at2;
    };
    for (const r of rows) line(r.name, r.total);
    const o = line(outLabel, out.total);
    B.ws.getRow(o).font = { color: { argb: ORANGE } };
    const tot = [...rows, out].reduce((x, r) => x + r3(r.total), 0);
    const sum = (k) => `SUM(${B.col(k)}${first}:${B.col(k)}${o})`;
    const tRow = add(B, { name: `Total, ${title.toLowerCase()}`, basis: f(sum("basis"), tot), rate: f(sum("rate"), perDay(tot)), days: f(nDays, b.days), budget: f(sum("budget"), perDay(tot) * b.days) },
      { bold: true, fill: GREEN_FILL });
    B.add({});
    return { first, last: o - 1, out: o, basis: `${B.ref}!$${B.col("basis")}$${tRow}`, budget: `${B.ref}!$${B.col("budget")}$${tRow}`, tot };
  };
  const bp = block("Projects", b.projects, b.notMapped, NOT_MAPPED);
  const bc = block("Cards", b.cards, b.offCard, NOT_ON_CARD);

  // ---- Summary (cached values from the same numbers the formulas read)
  const rate = perDay(bp.tot);
  const bal = Number(balance) || 0;
  const lasts = rate > 0 ? Math.max(bal, 0) / rate : 0;
  const budget = rate * b.days;
  const notLoaded = rate * b.notLoadedDays;
  const recharge = Math.max(0, budget + notLoaded - bal);
  const put = (key, item, value, how, fmt, style) => {
    while (S.row + 1 < rowOf[key]) S.add({});
    const r = S.add({ item, c: how });
    const cell = S.ws.getCell(`B${r}`);
    cell.value = value;
    if (fmt) cell.numFmt = fmt;
    cell.alignment = { horizontal: "right" };
    if (style === "input") cell.font = { color: { argb: BLUE } };
    if (style === "bold") S.ws.getRow(r).font = { bold: true };
    S.ws.getCell(`C${r}`).font = { italic: true, color: { argb: "FF555555" } };
    return r;
  };
  put("window", "Window", WINDOW_LABEL[w.key] || w.key, w.cut ? `Starts on the wallet's opening date (asked: ${w.asked})` : "");
  put("from", "Window from", toD(w.from), "", "yyyy-mm-dd", "input");
  put("to", "Window to", toD(w.to), w.partial ? `Invoices are loaded to ${loadedTo}` : "", "yyyy-mm-dd", "input");
  put("days", "Days in the window", f(`${V("to")}-${V("from")}+1`, w.days), "To − from + 1", "#,##0");
  put("basis", "Rate basis", BASIS_LABEL[b.basis.key] || b.basis.key, "Ends on the last day invoices are loaded to");
  put("bfrom", "Basis from", toD(b.basis.from), "", "yyyy-mm-dd", "input");
  put("bto", "Basis to", toD(b.basis.to), "", "yyyy-mm-dd", "input");
  put("bdays", "Days in the basis", f(`${V("bto")}-${V("bfrom")}+1`, b.basis.days), "To − from + 1", "#,##0");
  put("balance", "Current balance", r3(bal), "From the wallet when exported", MONEY2, "input");
  put("loaded", "Invoices loaded to", loadedTo ? toD(loadedTo) : null, "", "yyyy-mm-dd", "input");
  put("today", "Today", toD(today), "", "yyyy-mm-dd", "input");
  put("total", "Total consumption (window)", winTotal, "Fuel + services = the wallet's spent for these days", MONEY2, "bold");
  put("avg", "Average per day (window)", f(`IF(${V("days")}>0,${V("total")}/${V("days")},0)`, w.days ? winTotal / w.days : 0), "Total consumption ÷ days in the window", MONEY2);
  put("notMapped", "Not mapped to a project (window)", f(pRef.out, amount(model.notMapped)), "In no project until mapped (By project sheet)", MONEY2);
  put("rate", "Rate per day (basis)", f(`IF(${V("bdays")}>0,${bp.basis}/${V("bdays")},0)`, rate), "Consumption in the basis (Budget sheet) ÷ days in the basis", MONEY2, "bold");
  put("lasts", "Days the balance lasts", f(`IF(${V("rate")}>0,IF(${V("balance")}>0,${V("balance")},0)/${V("rate")},0)`, lasts), "Balance ÷ rate per day", "#,##0.0");
  if (loadedTo && b.runsOut) {
    put("runsOut", "Balance runs out around", f(`${V("loaded")}+ROUND(${V("lasts")}-0.5,0)`, serial(b.runsOut)), "Invoices loaded to + whole days the balance lasts", "yyyy-mm-dd");
  }
  put("bdaysN", "Budget days", b.days, b.days ? `Default: the rest of the month after today (${b.from} – ${b.to})` : "", "#,##0", "input");
  put("budget", "Estimated budget", f(`${V("rate")}*${V("bdaysN")}`, budget), "Rate per day × budget days", MONEY2, "bold");
  put("nlDays", "Days not loaded yet", f(`IF(${V("today")}-${V("loaded")}>0,${V("today")}-${V("loaded")},0)`, b.notLoadedDays), "Today − invoices loaded to: spent, not in the balance yet", "#,##0");
  put("notLoaded", "Not loaded yet", f(`${V("rate")}*${V("nlDays")}`, notLoaded), "Rate per day × days not loaded yet", MONEY2);
  const raw = `${V("budget")}+${V("notLoaded")}-${V("balance")}`;
  put("recharge", "Recharge needed", f(`IF(${raw}>0,${raw},0)`, recharge), "Budget + not loaded yet − balance; 0 if the balance covers it", MONEY2, "bold");
  const chk = (key, label, a, bRef) => { const r = put(key, label, null, "Must say OK"); S.check("value", r, check2(a, bRef), OK); };
  chk("chkProject", "Check: By project wallet total = total consumption", pRef.wallet, V("total"));
  chk("chkCard", "Check: By card wallet total = total consumption", cRef.wallet, V("total"));
  chk("chkBudgetP", "Check: Budget sheet, projects = estimated budget", bp.budget, V("budget"));
  chk("chkBudgetC", "Check: Budget sheet, cards = estimated budget", bc.budget, V("budget"));

  // small table by project: consumption (window), per day, budget, share
  while (S.row + 1 < rowOf.chkBudgetC + 2) S.add({});
  const hRow = S.add({ item: "By project", value: "Consumption", c: "Per day", d: "Budget", e: "Share" });
  ["A", "B", "C", "D", "E"].forEach(col => {
    const c = S.ws.getCell(`${col}${hRow}`);
    c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E7B45" } };
    c.alignment = { horizontal: col === "A" ? "left" : "right" };
  });
  const pRange = (k) => `${P.ref}!$${P.col(k)}$${pRef.first}:$${P.col(k)}$${Math.max(pRef.last, pRef.first)}`;
  const bRange = (k) => `${B.ref}!$${B.col(k)}$${bp.first}:$${B.col(k)}$${Math.max(bp.last, bp.first)}`;
  const consOf = new Map(model.byProject.rows.map(r => [r.name, amount(r)]));
  const budOf = new Map(b.projects.map(r => [r.name, perDay(r3(r.total)) * b.days]));
  const names = [...new Set([...model.byProject.rows.map(r => r.name), ...b.projects.map(r => r.name)])];
  const sFirst = S.row + 1;
  const set = (col, r, v, fmt) => { const c = S.ws.getCell(`${col}${r}`); c.value = v; c.numFmt = fmt; };
  const smallRow = (name, consF, cons, budF, bud) => {
    const r = S.add({ item: name });
    set("B", r, f(consF, cons), MONEY2);
    set("C", r, f(`IF(${V("days")}>0,B${r}/${V("days")},0)`, w.days ? cons / w.days : 0), MONEY2);
    set("D", r, f(budF, bud), MONEY2);
    set("E", r, f(`IF(${V("total")}<>0,B${r}/${V("total")},0)`, winTotal ? cons / winTotal : 0), "0.0%");
    return r;
  };
  for (const name of names) {
    smallRow(name, `SUMIFS(${pRange("total")},${pRange("name")},${q(name)})`, consOf.get(name) || 0,
      `SUMIFS(${bRange("budget")},${bRange("name")},${q(name)})`, budOf.get(name) || 0);
  }
  const nmBud = perDay(r3(b.notMapped.total)) * b.days;
  const nmRow = smallRow(NOT_MAPPED, pRef.out, amount(model.notMapped), `${B.ref}!$${B.col("budget")}$${bp.out}`, nmBud);
  S.ws.getRow(nmRow).font = { color: { argb: ORANGE } };
  const sLast = S.row;
  const consAll = [...consOf.values()].reduce((x, v) => x + v, 0) + amount(model.notMapped);
  const budAll = names.reduce((x, n) => x + (budOf.get(n) || 0), 0) + nmBud;
  const tAt = S.add({ item: "Total" });
  set("B", tAt, f(`SUM(B${sFirst}:B${sLast})`, consAll), MONEY2);
  set("C", tAt, f(`IF(${V("days")}>0,B${tAt}/${V("days")},0)`, w.days ? consAll / w.days : 0), MONEY2);
  set("D", tAt, f(`SUM(D${sFirst}:D${sLast})`, budAll), MONEY2);
  set("E", tAt, f(`IF(${V("total")}<>0,B${tAt}/${V("total")},0)`, winTotal ? consAll / winTotal : 0), "0.0%");
  S.ws.getRow(tAt).font = { bold: true };
  ["A", "B", "C", "D", "E"].forEach(col => { S.ws.getCell(`${col}${tAt}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN_FILL } }; });
  return wb;
}

function rateCols(nameHeader) {
  return [
    { key: "name", header: nameHeader, type: "text", width: 26 }, { key: "count", header: "Invoices", type: "int", width: 10 },
    { key: "fuel", header: "Fuel", width: 15 }, { key: "services", header: "Services", width: 13 }, { key: "total", header: "Total", width: 16 },
    { key: "avg", header: "Per day", width: 13 }, { key: "share", header: "Share", type: "pct", width: 9 },
  ];
}

const MONEY_KEYS = new Set(["fuel", "services", "total", "avg", "basis", "rate", "budget"]);
// right-align the number headers (newSheet only knows its own 3-decimal money type)
function moneyHeads(sh) {
  sh.cols.forEach((c, i) => {
    if (MONEY_KEYS.has(c.key) || c.key === "days") sh.ws.getCell(6, i + 1).alignment = { horizontal: "right", vertical: "middle", wrapText: true };
  });
}
// add a row; money to 2 decimals
function add(sh, values, style) {
  const r = sh.add(values, style);
  sh.cols.forEach((c, i) => {
    if (values[c.key] == null) return;
    if (MONEY_KEYS.has(c.key)) sh.ws.getCell(r, i + 1).numFmt = MONEY2;
    if (c.key === "days") sh.ws.getCell(r, i + 1).numFmt = "#,##0";
  });
  return r;
}

export async function downloadConsumptionWorkbook(input, opts) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = buildConsumptionWorkbook(ExcelJS, input, opts);
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = consumptionFileName(input.model.window.from, input.model.window.to);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
