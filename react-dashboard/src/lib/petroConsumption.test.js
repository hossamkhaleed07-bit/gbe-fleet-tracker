// Consumption rates (the balance card's breakdown): windows, totals against the wallet,
// "No project", the card/branch -> project mapping (066 and 074), the forecast basis, and the
// Excel workbook (every formula recalculates to what the page shows).
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASIS, NO_PROJECT, consumptionModel, consumptionWindow, forecastBasis, projectResolver, rowDaily,
} from "./petroConsumption";
import { buildConsumptionWorkbook, consumptionDataRows, NO_PROJECT_LABEL } from "./petroConsumptionExport";
import { periodSummary } from "./petroWallet";
import { prepareInvoices, prepareServices } from "./petroWalletData";
import { recalc, sameValue } from "./xlsxRecalc";

let n = 0;
const inv = (o) => ({ id: `i${++n}`, invoice_number: `INV-${n}`, status: "Not Required", use_type: "GBE Vehicle", fuel_type: "91", ...o });
const ROWS = [
  inv({ entry_date: "2026-11-20", cost: 100, branch: "FDP" }),                     // before the 30-day window
  inv({ entry_date: "2026-12-01", cost: 200, branch: "FDP" }),
  inv({ entry_date: "2026-12-01", cost: 50.125, branch: "JDL Van" }),
  inv({ entry_date: "2026-12-05", cost: 80, branch: "GBE-CRD-23", use_type: "DA Use", status: "Being Processed", nid: "2000000001" }),
  inv({ entry_date: "2026-12-12", cost: 40, branch: "gbe-crd-23 ", use_type: "SUP Use", status: "" }),   // same card, other spelling
  inv({ entry_date: "2026-12-14", cost: 30, branch: "Supervisor" }),
  inv({ entry_date: "2026-12-15", cost: 25, branch: "" }),
  inv({ entry_date: "2026-12-16", cost: 60, branch: "ADM" }),
  inv({ entry_date: "2026-12-18", cost: null, branch: "LMS" }),                    // no cost yet
];
const all = prepareInvoices(ROWS);
const services = prepareServices([
  { id: "s1", invoice_date: "2026-12-03", receipt_number: "R1", total: 115, subtotal: 100, vat: 15, project: "FDP", card: "GBE-CRD-23", service_type: "oil_change" },
  { id: "s2", invoice_date: "2026-12-10", receipt_number: "R2", total: 46, subtotal: 40, vat: 6, project: "", card: "", service_type: "repair" },
  { id: "s3", invoice_date: "2026-12-11", receipt_number: "R3", total: 999, subtotal: 999, vat: 0, project: "ADM", card: "", service_type: "repair" },  // voided
], [], [{ invoice_id: "s3", reason: "wrong" }]);
const CURRENT = [
  { branch_key: "fdp", branch: "FDP", project: "FDP" }, { branch_key: "adm", branch: "ADM", project: "ADM" },
  { branch_key: "jdl van", branch: "JDL Van", project: "JDL" }, { branch_key: "lms", branch: "LMS", project: "LMS" },
];
const CTX = { today: "2026-12-19", loadedTo: "2026-12-18", openingDate: "2026-11-01" };

// The wallet statement for the same data, as petroapp_wallet_statement builds it (one invoices
// row per day, one row per service), so periodSummary gives the wallet's "spent".
function statementOf() {
  const rows = [{ row_date: "2026-11-01", row_kind: "opening_balance", money_in: 10000, money_out: 0, running_balance: 10000 }];
  const byDay = new Map();
  for (const i of all) byDay.set(i.date, (byDay.get(i.date) || 0) + i.cost);
  for (const [d, c] of byDay) rows.push({ row_date: d, row_kind: "invoices", money_in: 0, money_out: c, invoice_count: 1 });
  for (const s of services.filter(x => !x.voided)) rows.push({ row_date: s.date, row_kind: "services", money_in: 0, money_out: s.total });
  rows.sort((a, b) => a.row_date.localeCompare(b.row_date));
  let bal = 0;
  for (const r of rows) { bal += r.money_in - r.money_out; r.running_balance = bal; }
  return rows;
}

describe("consumption windows", () => {
  it("rolling windows end on the loaded-to day, months follow today", () => {
    expect(consumptionWindow("7d", CTX)).toMatchObject({ from: "2026-12-12", to: "2026-12-18", days: 7, cut: false });
    expect(consumptionWindow("30d", CTX)).toMatchObject({ from: "2026-11-19", to: "2026-12-18", days: 30 });
    expect(consumptionWindow("this-month", CTX)).toMatchObject({ from: "2026-12-01", to: "2026-12-18", days: 18, partial: false });
    expect(consumptionWindow("last-month", CTX)).toMatchObject({ from: "2026-11-01", to: "2026-11-30", days: 30 });
    expect(consumptionWindow("last-month", { ...CTX, today: "2027-01-05", loadedTo: "2027-01-04" })).toMatchObject({ from: "2026-12-01", to: "2026-12-31", days: 31 });
  });
  it("custom, and nothing before the opening date", () => {
    expect(consumptionWindow("custom", { ...CTX, from: "2026-12-02", to: "2026-12-04" })).toMatchObject({ from: "2026-12-02", to: "2026-12-04", days: 3 });
    expect(consumptionWindow("custom", { ...CTX, from: "2026-10-01", to: "2026-11-03" })).toMatchObject({ from: "2026-11-01", days: 3, cut: true, asked: "2026-10-01" });
    expect(consumptionWindow("custom", { ...CTX, from: "2026-12-10", to: "2027-02-01" }).to).toBe("2026-12-19");
    expect(consumptionWindow("nonsense", CTX).key).toBe("30d");
  });
});

describe("totals", () => {
  const w = consumptionWindow("this-month", CTX);
  const m = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
  it("fuel + services = the wallet's spent for the same dates", () => {
    const ps = periodSummary(statementOf(), w.from, w.to, CTX.loadedTo);
    expect(m.fuel).toBe(ps.fuel);
    expect(m.services).toBe(ps.services);
    expect(m.total).toBe(ps.spent);
    expect(m.fuel).toBe(485.125);       // every fuel invoice of December, any status (the 20 Nov one is outside)
    expect(m.services).toBe(161);       // the voided service is left out
    expect(m.noCost).toBe(1);
  });
  it("by card, by project and daily all add up to the total", () => {
    expect(m.ok).toBe(true);
    expect(m.byCard.totals.total).toBe(m.total);
    expect(m.byProject.totals.total).toBe(m.total);
    expect(m.daily).toHaveLength(18);
    expect(m.daily.at(-1).running).toBe(m.total);
    expect(m.daily.find(d => d.date === "2026-12-02").total).toBe(0);   // zero days are kept
  });
  it("rates: per day over calendar days, week x 7, month x 30", () => {
    expect(m.avg).toBeCloseTo(m.total / 18, 9);
    expect(m.week).toBeCloseTo(m.avg * 7, 9);
    expect(m.month).toBeCloseTo(m.avg * 30, 9);
  });
  it("one card row per card, whatever the spelling; services go to their own card", () => {
    const crd = m.byCard.rows.find(r => r.key === "gbe-crd-23");
    expect(crd.fuel).toBe(120);
    expect(crd.services).toBe(115);
    expect(m.byCard.rows.find(r => r.key === "__nocard").services).toBe(46);
    expect(m.byCard.rows.at(-1).kind).toBe("none");
  });
  it("highest first", () => {
    const named = m.byCard.rows.filter(r => r.kind !== "none");
    for (let k = 1; k < named.length; k++) expect(named[k - 1].total).toBeGreaterThanOrEqual(named[k].total);
  });
});

describe("No project", () => {
  const w = consumptionWindow("this-month", CTX);
  const m = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
  const none = m.byProject.rows.find(r => r.key === NO_PROJECT);
  it("cards, Supervisor and empty branches have no project; it is never hidden", () => {
    expect(none.fuel).toBe(80 + 40 + 30 + 25);
    expect(none.services).toBe(46);
    expect(m.noneParts).toEqual({ cards: 2, other: 2, unmappedBranches: 0, services: 1 });
    expect(m.byProject.rows.at(-1).key).toBe(NO_PROJECT);
  });
  it("is there at 0 too", () => {
    const only = consumptionModel({ all: all.filter(i => i.branch === "FDP"), services: [], window: w, resolver: projectResolver({ current: CURRENT }) });
    expect(only.byProject.rows.map(r => r.key)).toEqual(["fdp", NO_PROJECT]);
    expect(only.byProject.rows[1].total).toBe(0);
  });
  it("JDL Van goes to JDL through the mapping; services by their own project", () => {
    expect(m.byProject.rows.find(r => r.key === "jdl").fuel).toBe(50.125);
    expect(m.byProject.rows.find(r => r.key === "fdp")).toMatchObject({ fuel: 200, services: 115 });
  });
});

describe("card / branch -> project: 066 now, 074 later", () => {
  const w = consumptionWindow("this-month", CTX);
  it("074 periods seeded from 066 (no dates) give the same rows", () => {
    const seeded = CURRENT.map(c => ({ ...c, valid_from: null, valid_to: null }));
    const a = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
    const b = consumptionModel({ all, services, window: w, resolver: projectResolver({ periods: seeded }) });
    const rows = (x) => x.byProject.rows.map(r => [r.key, r.total]);
    expect(rows(b)).toEqual(rows(a));
    expect(b.source).toBe("periods");
  });
  it("a card moved with a date splits by invoice date (GBE-CRD-23: ADM, then FDP from 10 Dec)", () => {
    const periods = [...CURRENT.map(c => ({ ...c })),
      { branch_key: "gbe-crd-23", project: "ADM", valid_from: null, valid_to: "2026-12-09" },
      { branch_key: "gbe-crd-23", project: "FDP", valid_from: "2026-12-10", valid_to: null }];
    const r = projectResolver({ periods });
    expect(r.of("GBE-CRD-23", "2026-12-05")).toBe("ADM");
    expect(r.of("gbe-crd-23 ", "2026-12-12")).toBe("FDP");
    expect(r.of("GBE-CRD-99", "2026-12-12")).toBeNull();
    const m = consumptionModel({ all, services, window: w, resolver: r });
    expect(m.byProject.rows.find(x => x.key === "adm").fuel).toBe(60 + 80);
    expect(m.byProject.rows.find(x => x.key === "fdp").fuel).toBe(200 + 40);
  });
  it("a day with no period is no project (never guessed)", () => {
    const r = projectResolver({ periods: [{ branch_key: "fdp", project: "FDP", valid_from: "2026-12-05", valid_to: null }] });
    expect(r.of("FDP", "2026-12-01")).toBeNull();
  });
});

describe("forecast basis", () => {
  const base = { all, services, balance: 2000, ...CTX };
  it("14 days is the database's rule and the default", () => {
    expect(DEFAULT_BASIS).toBe("14d");
    const fc = forecastBasis("14d", base);
    expect(fc).toMatchObject({ from: "2026-12-05", to: "2026-12-18", days: 14 });
    // 5..18 Dec: fuel 80 + 40 + 30 + 25 + 60, services 46
    expect(fc.total).toBe(281);
    expect(fc.avg).toBe(Math.round((281 / 14) * 100) / 100);
    expect(fc.daysLeft).toBe(Math.round((2000 / fc.avg) * 10) / 10);
  });
  it("7 / 30 days and the selected window", () => {
    expect(forecastBasis("7d", base)).toMatchObject({ from: "2026-12-12", days: 7 });
    expect(forecastBasis("30d", base)).toMatchObject({ from: "2026-11-19", days: 30 });
    const w = consumptionWindow("custom", { ...CTX, from: "2026-12-01", to: "2026-12-03" });
    expect(forecastBasis("window", { ...base, window: w })).toMatchObject({ from: "2026-12-01", to: "2026-12-03", days: 3, total: 200 + 50.125 + 115 });
  });
  it("never before the opening date; no spend means no forecast", () => {
    expect(forecastBasis("30d", { ...base, openingDate: "2026-12-10" })).toMatchObject({ from: "2026-12-10", days: 9 });
    expect(forecastBasis("7d", { ...base, all: [], services: [] })).toMatchObject({ avg: 0, daysLeft: null, runsOut: null });
  });
  it("the runs-out day is loaded-to + whole days left", () => {
    const fc = forecastBasis("14d", base);
    const d = new Date("2026-12-18T00:00:00Z"); d.setUTCDate(d.getUTCDate() + Math.floor(fc.daysLeft));
    expect(fc.runsOut).toBe(d.toISOString().slice(0, 10));
  });
});

describe("a row's daily chart", () => {
  it("one value per day of the window", () => {
    const w = consumptionWindow("this-month", CTX);
    const m = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
    const d = rowDaily(m.byCard.rows.find(r => r.key === "gbe-crd-23"), w);
    expect(d).toHaveLength(18);
    expect(d.reduce((s, x) => s + x.total, 0)).toBe(235);
  });
});

describe("Excel workbook", () => {
  const w = consumptionWindow("7d", CTX);
  const resolver = projectResolver({ current: CURRENT });
  const model = consumptionModel({ all, services, window: w, resolver });
  const forecast = forecastBasis("30d", { all, services, balance: 2000, ...CTX });
  const wb = buildConsumptionWorkbook(ExcelJS, { model, forecast, balance: 2000, loadedTo: CTX.loadedTo, all, services, resolver }, { by: "test", at: "now" });
  const calc = recalc(wb);
  const valueOf = (sheet, label, col = 2) => {
    const ws = wb.getWorksheet(sheet);
    for (let r = 7; r <= ws.rowCount; r++) if (ws.getCell(r, 1).value === label) return calc.get(sheet, ws.getCell(r, col).address);
    throw new Error(`${sheet}: no row ${label}`);
  };
  it("every formula recalculates to the value cached next to it", () => {
    expect(calc.formulas.length).toBeGreaterThan(50);
    const bad = calc.formulas.filter(x => !sameValue(x.cached, x.value)).map(x => `${x.sheet}!${x.address} ${x.formula} cached ${x.cached} got ${x.value}`);
    expect(bad).toEqual([]);
  });
  it("Excel totals equal the page", () => {
    expect(valueOf("Summary", "Total consumption")).toBeCloseTo(model.total, 3);
    expect(valueOf("Summary", "Fuel (PetroApp invoices, every status)")).toBeCloseTo(model.fuel, 3);
    expect(valueOf("By Card", "Total", 4)).toBeCloseTo(model.byCard.totals.total, 3);
    expect(valueOf("By Project", "Total", 4)).toBeCloseTo(model.byProject.totals.total, 3);
    expect(valueOf("By Project", NO_PROJECT_LABEL, 4)).toBeCloseTo(model.byProject.rows.find(r => r.key === NO_PROJECT).total, 3);
    expect(valueOf("Summary", "Rate per day")).toBeCloseTo(forecast.avg, 2);
    expect(valueOf("Summary", "Days left")).toBeCloseTo(forecast.daysLeft, 1);
  });
  it("the checks say OK", () => {
    for (const l of ["Check: By Card total = Total consumption", "Check: By Project total = Total consumption", "Check: Daily total = Total consumption"]) {
      expect(valueOf("Summary", l)).toBe("OK ✓");
    }
  });
  it("the data sheets hold the basis' days outside the window, marked", () => {
    const d = consumptionDataRows({ model, forecast, all, services, resolver });
    expect(d.invoices.some(r => r.inWindow === "No")).toBe(true);
    expect(d.invoices.filter(r => r.inWindow === "Yes")).toHaveLength(model.count);
    expect(wb.worksheets.map(s => s.name)).toEqual(["Summary", "By Card", "By Project", "Daily", "Invoices", "Services"]);
  });
});
