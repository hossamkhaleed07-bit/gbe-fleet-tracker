// PetroApp Wallet consumption workbook: exactly what the Consumption page shows for one
// window (English, left to right, like the wallet export #25).
//   Summary, By Card, By Project, Daily: every number a formula (SUMIFS / COUNTIFS on the two
//   data sheets, by date between the Summary's from/to cells), with the page's value cached.
//   Invoices, Services: the data.  They also hold the forecast basis' days when the basis
//   reaches outside the window (marked "In window: No"), so the forecast can be checked too.
import { branchLabel } from "./petroWalletData";
import { MONEY, OK, checkFormula, f, newSheet } from "./petroWalletExport";
import { MONTH_DAYS, NO_CARD, WEEK_DAYS } from "./petroConsumption";

export const consumptionFileName = (from, to) => `GBE_PetroApp_Consumption_${from}_to_${to}.xlsx`;
export const EMPTY_BRANCH = "(empty branch)";
export const NO_CARD_LABEL = "(no card)";
export const NO_PROJECT_LABEL = "No project";
const BLUE = "FF1F4FB4";

const KIND = { company: "Company cost", settled: "Advance (settled)", outstanding: "Advance (open)", waiting: "Advance (waiting for NID)", unclassified: "Unclassified" };
export const BASIS_LABEL = {
  "7d": "Last 7 days", "14d": "Last 14 days (the low-balance alert's rule)", "30d": "Last 30 days", window: "The selected window",
};
const WINDOW_LABEL = { "7d": "Last 7 days", "30d": "Last 30 days", "this-month": "This month", "last-month": "Last month", custom: "Custom" };

// The label each row is matched by (SUMIFS ignores case, like the page's grouping).
export const cardLabel = (i) => i.branch || EMPTY_BRANCH;
export const serviceCardLabel = (s) => (s.card ? branchLabel(s.card) : NO_CARD_LABEL);
export const rowCardLabel = (r) => (r.key === NO_CARD ? NO_CARD_LABEL : r.name || EMPTY_BRANCH);
export const rowProjectLabel = (r) => (r.kind === "none" ? NO_PROJECT_LABEL : r.name);
const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
const r3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;

// The data rows: the window's invoices and services, plus the basis' days outside it.
export function consumptionDataRows({ model, forecast, all, services = [], resolver }) {
  const w = model.window;
  const from = forecast && forecast.from < w.from ? forecast.from : w.from;
  const to = forecast && forecast.to > w.to ? forecast.to : w.to;
  const inWin = (d) => d >= w.from && d <= w.to;
  const invoices = (all || []).filter(i => i.date >= from && i.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.invoiceNumber).localeCompare(String(b.invoiceNumber)))
    .map(i => ({
      date: i.date, invoice: i.invoiceNumber || "", branch: i.branch || "", card: cardLabel(i),
      project: resolver.of(i.branch, i.date) || NO_PROJECT_LABEL, useType: i.useType || "", kind: KIND[i.kind] || i.kind,
      cost: i.cost, inWindow: inWin(i.date) ? "Yes" : "No",
    }));
  const svc = (services || []).filter(s => !s.voided && s.date >= from && s.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.receipt).localeCompare(String(b.receipt)))
    .map(s => ({
      date: s.date, receipt: s.receipt || "", card: serviceCardLabel(s), project: String(s.project || "").trim() || NO_PROJECT_LABEL,
      type: s.type || "", total: s.total, inWindow: inWin(s.date) ? "Yes" : "No",
    }));
  return { invoices, services: svc };
}

export function buildConsumptionWorkbook(ExcelJS, { model, forecast, balance, loadedTo, all, services, resolver }, { by = "", at = "" } = {}) {
  const w = model.window;
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics"; wb.created = new Date();
  const meta = { from: w.from, to: w.to, by, at };
  const data = consumptionDataRows({ model, forecast, all, services, resolver });

  const S = newSheet(wb, "Summary", "Consumption — every amount is a formula into the sheets after it", meta, [
    { key: "item", header: "Item", width: 46 }, { key: "value", header: "Value", width: 18 }, { key: "how", header: "How", width: 70 },
  ]);
  const CARD = newSheet(wb, "By Card", "By card / branch — SUMIFS on Invoices and Services, by date", meta, tableCols("Card / branch"));
  const PROJ = newSheet(wb, "By Project", "By project — fuel through the card/branch → project mapping, services by their own project", meta, tableCols("Project"));
  const DAY = newSheet(wb, "Daily", "Daily consumption, every day of the window", meta, [
    { key: "date", header: "Date", type: "date" }, { key: "fuel", header: "Fuel", type: "money" }, { key: "services", header: "Services", type: "money" },
    { key: "total", header: "Total", type: "money" }, { key: "running", header: "Running total", type: "money" },
  ]);
  const INV = newSheet(wb, "Invoices", "PetroApp fuel invoices (data)", meta, [
    { key: "date", header: "Date", type: "date" }, { key: "invoice", header: "Invoice", type: "text", width: 16 }, { key: "branch", header: "Branch", type: "text" },
    { key: "card", header: "Card / branch (row)", type: "text", width: 18 }, { key: "project", header: "Project", type: "text" },
    { key: "useType", header: "Use type", type: "text" }, { key: "kind", header: "Who pays", type: "text", width: 22 },
    { key: "cost", header: "Cost", type: "money" }, { key: "inWindow", header: "In window", type: "text", width: 10 },
  ]);
  const SVC = newSheet(wb, "Services", "Service invoices, not voided (data)", meta, [
    { key: "date", header: "Date", type: "date" }, { key: "receipt", header: "Receipt", type: "text" }, { key: "card", header: "Card", type: "text" },
    { key: "project", header: "Project", type: "text" }, { key: "type", header: "Service", type: "text" },
    { key: "total", header: "Total", type: "money" }, { key: "inWindow", header: "In window", type: "text", width: 10 },
  ]);

  // the data first: the formulas need its row numbers
  for (const r of data.invoices) INV.add(r);
  for (const r of data.services) SVC.add(r);
  // ranges from the first data row (header + 1) to the last; one empty row when there is no data
  const iEnd = Math.max(INV.row, 7); const sEnd = Math.max(SVC.row, 7);
  INV.filter(INV.row); SVC.filter(SVC.row);
  const IR = (k) => INV.range(k, 7, iEnd); const SR = (k) => SVC.range(k, 7, sEnd);

  // ---- Summary
  const V = (r) => `${S.ref}!$B$${r}`;
  const put = (item, value, how, fmt, style) => {
    const r = S.add({ item, how });
    const cell = S.ws.getCell(`B${r}`);
    cell.value = value;
    if (fmt) cell.numFmt = fmt;
    if (style === "input") { cell.font = { color: { argb: BLUE } }; }
    if (style === "bold") S.ws.getRow(r).font = { bold: true };
    return r;
  };
  const between = (rangeOf, dateKey, fromRef, toRef) => `${rangeOf(dateKey)},">="&${fromRef},${rangeOf(dateKey)},"<="&${toRef}`;
  const toD = (s) => new Date(`${s}T00:00:00Z`);
  // a date as Excel stores it (days since 30 Dec 1899): the cached result of a date formula
  const serial = (s) => (toD(s).getTime() - Date.UTC(1899, 11, 30)) / 86400000;

  put(`Window: ${WINDOW_LABEL[w.key] || w.key}`, null, w.cut ? `Moved to start on the wallet's opening date (asked: ${w.asked}).` : "");
  const rFrom = put("Window from", toD(w.from), "", "yyyy-mm-dd", "input");
  const rTo = put("Window to", toD(w.to), w.partial ? `Invoices are loaded to ${loadedTo}.` : "", "yyyy-mm-dd", "input");
  const rDays = put("Days", f(`${V(rTo)}-${V(rFrom)}+1`, w.days), "Calendar days, zero days included", "#,##0");
  const win = (rangeOf) => between(rangeOf, "date", V(rFrom), V(rTo));
  const rFuel = put("Fuel (PetroApp invoices, every status)", f(`SUMIFS(${IR("cost")},${win(IR)})`, r3(model.fuel)), "SUMIFS on Invoices by date", MONEY);
  const rSvc = put("Services (not voided)", f(`SUMIFS(${SR("total")},${win(SR)})`, r3(model.services)), "SUMIFS on Services by date", MONEY);
  const rTot = put("Total consumption", f(`${V(rFuel)}+${V(rSvc)}`, r3(model.total)), "Fuel + services = the wallet's \"spent\" for these dates", MONEY, "bold");
  const rAvg = put("Average per day", f(`IF(${V(rDays)}>0,${V(rTot)}/${V(rDays)},0)`, model.avg), "Total ÷ days", MONEY);
  put(`Per week (× ${WEEK_DAYS})`, f(`${V(rAvg)}*${WEEK_DAYS}`, model.week), "Average per day × 7", MONEY);
  put(`Per month (× ${MONTH_DAYS})`, f(`${V(rAvg)}*${MONTH_DAYS}`, model.month), "Average per day × 30", MONEY);
  put("Invoice count", f(`COUNTIFS(${win(IR)})`, model.count), "", "#,##0");
  put("Projects from", model.source === "periods" ? "Dated mapping (074), by invoice date" : "Current mapping (066), one project per branch", "");
  S.add({});

  let rFcDays = null;
  if (forecast) {
    const rBal = put("Balance today", r3(balance), "From the wallet summary (typed in)", MONEY, "input");
    S.ws.getCell(`B${rBal}`).note = "The wallet's balance when this file was exported.";
    const rLoaded = put("Invoices loaded to", loadedTo ? toD(loadedTo) : null, "From the wallet summary (typed in)", "yyyy-mm-dd", "input");
    put(`Forecast basis: ${BASIS_LABEL[forecast.key] || forecast.key}`, null, "");
    const rBf = put("Basis from", toD(forecast.from), "", "yyyy-mm-dd", "input");
    const rBt = put("Basis to", toD(forecast.to), "", "yyyy-mm-dd", "input");
    rFcDays = put("Basis days", f(`${V(rBt)}-${V(rBf)}+1`, forecast.days), "", "#,##0");
    const bw = (rangeOf) => between(rangeOf, "date", V(rBf), V(rBt));
    const rBTot = put("Basis total (fuel + services)", f(`SUMIFS(${IR("cost")},${bw(IR)})+SUMIFS(${SR("total")},${bw(SR)})`, r3(forecast.total)), "SUMIFS by date, both data sheets", MONEY);
    const rRate = put("Rate per day", f(`IF(${V(rFcDays)}>0,ROUND(${V(rBTot)}/${V(rFcDays)},2),0)`, forecast.avg ?? 0), "Basis total ÷ basis days, 2 decimals (as the database does)", MONEY, "bold");
    const rLeft = put("Days left", f(`IF(${V(rRate)}>0,ROUND(IF(${V(rBal)}>0,${V(rBal)},0)/${V(rRate)},1),0)`, forecast.daysLeft ?? 0), "Balance ÷ rate, 1 decimal", "#,##0.0", "bold");
    if (loadedTo && forecast.runsOut) {
      put("Runs out around", f(`${V(rLoaded)}+ROUND(${V(rLeft)}-0.5,0)`, serial(forecast.runsOut)), "Invoices loaded to + whole days left", "yyyy-mm-dd");
    }
    S.add({});
  }

  // ---- By Card / By Project
  const fill = (sh, tableData, labelOf, keyCol) => {
    const first = sh.row + 1;
    for (const r of tableData.rows) {
      const name = labelOf(r);
      const at = sh.row + 1;
      const c = (k) => `${sh.col(k)}${at}`;
      sh.add({
        name,
        fuel: f(`SUMIFS(${IR("cost")},${IR(keyCol)},${q(name)},${win(IR)})`, r3(r.fuel)),
        services: f(`SUMIFS(${SR("total")},${SR(keyCol)},${q(name)},${win(SR)})`, r3(r.services)),
        total: f(`${c("fuel")}+${c("services")}`, r3(r.total)),
        avg: f(`IF(${V(rDays)}>0,${c("total")}/${V(rDays)},0)`, r.avg),
        week: f(`${c("avg")}*${WEEK_DAYS}`, r.week),
        month: f(`${c("avg")}*${MONTH_DAYS}`, r.month),
        share: f(`IF(${V(rTot)}<>0,${c("total")}/${V(rTot)},0)`, r.share),
        count: f(`COUNTIFS(${IR(keyCol)},${q(name)},${win(IR)})`, r.count),
      });
    }
    const last = sh.row;
    const t = tableData.totals;
    const sum = (k) => (last >= first ? `SUM(${sh.col(k)}${first}:${sh.col(k)}${last})` : "0");
    const at = sh.row + 1;
    sh.add({
      name: "Total",
      fuel: f(sum("fuel"), r3(t.fuel)), services: f(sum("services"), r3(t.services)), total: f(sum("total"), r3(t.total)),
      avg: f(`IF(${V(rDays)}>0,${sh.col("total")}${at}/${V(rDays)},0)`, t.avg), week: f(`${sh.col("avg")}${at}*${WEEK_DAYS}`, t.week),
      month: f(`${sh.col("avg")}${at}*${MONTH_DAYS}`, t.month), share: f(`IF(${V(rTot)}<>0,${sh.col("total")}${at}/${V(rTot)},0)`, model.total ? 1 : 0),
      count: f(sum("count"), t.count),
    }, { bold: true, fill: "FFE8F1EC" });
    return `${sh.ref}!$${sh.col("total")}$${at}`;
  };
  const cardTotal = fill(CARD, model.byCard, rowCardLabel, "card");
  const projTotal = fill(PROJ, model.byProject, rowProjectLabel, "project");

  // ---- Daily
  const dFirst = DAY.row + 1;
  for (const d of model.daily) {
    const at = DAY.row + 1;
    const dc = `${DAY.col("date")}${at}`;
    DAY.add({
      date: d.date,
      fuel: f(`SUMIFS(${IR("cost")},${IR("date")},${dc})`, r3(d.fuel)),
      services: f(`SUMIFS(${SR("total")},${SR("date")},${dc})`, r3(d.services)),
      total: f(`${DAY.col("fuel")}${at}+${DAY.col("services")}${at}`, r3(d.total)),
      running: f(at === dFirst ? `${DAY.col("total")}${at}` : `${DAY.col("running")}${at - 1}+${DAY.col("total")}${at}`, r3(d.running)),
    });
  }
  const dLast = DAY.row;
  const dSum = (k, v) => f(dLast >= dFirst ? `SUM(${DAY.col(k)}${dFirst}:${DAY.col(k)}${dLast})` : "0", r3(v));
  const dTotRow = DAY.add({ date: "Total", fuel: dSum("fuel", model.fuel), services: dSum("services", model.services), total: dSum("total", model.total) }, { bold: true, fill: "FFE8F1EC" });
  const dayTotal = `${DAY.ref}!$${DAY.col("total")}$${dTotRow}`;

  // ---- checks
  const check = (label, a) => { const r = S.add({ item: label, how: "Must say OK" }); S.check("value", r, checkFormula(a, V(rTot)), OK); };
  check("Check: By Card total = Total consumption", cardTotal);
  check("Check: By Project total = Total consumption", projTotal);
  check("Check: Daily total = Total consumption", dayTotal);
  return wb;
}

function tableCols(nameHeader) {
  return [
    { key: "name", header: nameHeader, type: "text", width: 22 }, { key: "fuel", header: "Fuel", type: "money" }, { key: "services", header: "Services", type: "money" },
    { key: "total", header: "Total", type: "money" }, { key: "avg", header: "Avg / day", type: "money" }, { key: "week", header: `Per week (× ${WEEK_DAYS})`, type: "money" },
    { key: "month", header: `Per month (× ${MONTH_DAYS})`, type: "money" }, { key: "share", header: "Share", type: "pct", width: 9 }, { key: "count", header: "Invoices", type: "int", width: 10 },
  ];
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
