// Consumption rates (the balance card's breakdown): windows, totals against the wallet, by
// card (cards only) and by project (every invoice once, unmapped ones listed, never hidden),
// the card/branch -> project mapping (066 and 074), the estimated budget, and the Excel
// workbook (every formula recalculates to what the page shows).
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASIS, budgetDefaultDays, budgetDays, budgetModel, consumptionModel, consumptionWindow, forecastBasis, projectResolver, rowDaily, savedBasis,
} from "./petroConsumption";
import { MONEY2, NOT_MAPPED, NOT_ON_CARD, SAME, SHEETS, buildConsumptionWorkbook } from "./petroConsumptionExport";
import { periodSummary } from "./petroWallet";
import { prepareInvoices, prepareServices } from "./petroWalletData";
import { recalc, sameValue } from "./xlsxRecalc";

let n = 0;
const inv = (o) => ({ id: `i${++n}`, invoice_number: `INV-${n}`, status: "Not Required", use_type: "GBE Vehicle", fuel_type: "91", ...o });
const ROWS = [
  inv({ entry_date: "2026-11-20", cost: 100, branch: "FDP" }),                     // before the 30-day window
  inv({ entry_date: "2026-12-01", cost: 200, branch: "FDP" }),
  inv({ entry_date: "2026-12-01", cost: 50.125, branch: "JDL Van" }),
  inv({ entry_date: "2026-12-05", cost: 80, branch: "GBE-CRD-4", use_type: "DA Use", status: "Being Processed", nid: "2000000001" }),
  inv({ entry_date: "2026-12-12", cost: 40, branch: "gbe-crd-4 ", use_type: "SUP Use", status: "" }),   // same card, other spelling
  inv({ entry_date: "2026-12-14", cost: 30, branch: "Supervisor" }),
  inv({ entry_date: "2026-12-15", cost: 25, branch: "" }),
  inv({ entry_date: "2026-12-16", cost: 60, branch: "ADM" }),
  inv({ entry_date: "2026-12-18", cost: null, branch: "LMS" }),                    // no cost yet
];
const all = prepareInvoices(ROWS);
const services = prepareServices([
  { id: "s1", invoice_date: "2026-12-03", receipt_number: "R1", total: 115, subtotal: 100, vat: 15, project: "FDP", card: "GBE-CRD-4", service_type: "oil_change" },
  { id: "s2", invoice_date: "2026-12-10", receipt_number: "R2", total: 46, subtotal: 40, vat: 6, project: "", card: "", service_type: "repair" },
  { id: "s3", invoice_date: "2026-12-11", receipt_number: "R3", total: 999, subtotal: 999, vat: 0, project: "ADM", card: "", service_type: "repair" },  // voided
], [], [{ invoice_id: "s3", reason: "wrong" }]);
const CURRENT = [
  { branch_key: "fdp", branch: "FDP", project: "FDP" }, { branch_key: "adm", branch: "ADM", project: "ADM" },
  { branch_key: "jdl van", branch: "JDL Van", project: "JDL Van" }, { branch_key: "lms", branch: "LMS", project: "LMS" },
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
    expect(m.byCard.totals.total + m.offCard.total).toBeCloseTo(m.total, 9);
    expect(m.byProject.totals.total + m.notMapped.total).toBeCloseTo(m.total, 9);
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
    const crd = m.byCard.rows.find(r => r.key === "gbe-crd-4");
    expect(crd).toMatchObject({ name: "GBE-CRD-4", fuel: 120, services: 115 });
  });
  it("highest first", () => {
    for (const t of [m.byCard, m.byProject]) for (let k = 1; k < t.rows.length; k++) expect(t.rows[k - 1].total).toBeGreaterThanOrEqual(t.rows[k].total);
  });
});

describe("by card: cards only", () => {
  const w = consumptionWindow("this-month", CTX);
  const m = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
  it("has no branch, Supervisor or empty rows", () => {
    expect(m.byCard.rows.length).toBeGreaterThan(0);
    for (const r of m.byCard.rows) expect(r.name).toMatch(/^GBE-CRD-\d+$/);
    expect(m.byCard.rows.map(r => r.key)).toEqual(["gbe-crd-4"]);
  });
  it("everything else is one line, not a row: cards + not on a card = the wallet", () => {
    expect(m.offCard).toMatchObject({ fuel: 200 + 50.125 + 30 + 25 + 60, services: 46, count: 6, serviceCount: 1 });
    expect(m.offCard.names).toEqual(["", "ADM", "FDP", "JDL Van", "LMS", "Supervisor"]);
    expect(m.byCard.totals.total + m.offCard.total).toBeCloseTo(m.total, 9);
  });
});

describe("by project: every invoice once, no \"No project\" row", () => {
  const w = consumptionWindow("this-month", CTX);
  const m = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
  it("rows are real projects only", () => {
    expect(m.byProject.rows.map(r => r.name).sort()).toEqual(["ADM", "FDP", "JDL Van", "LMS"]);
  });
  it("every invoice is in exactly one project or in the not-mapped list", () => {
    const counted = [...m.byProject.rows, ...m.notMapped.list].reduce((x, r) => x + r.count + r.serviceCount, 0);
    expect(counted).toBe(m.count + m.serviceCount);
    const ids = [...m.byProject.rows, ...m.notMapped.list].flatMap(r => r.invoices.map(i => i.id));
    expect(new Set(ids).size).toBe(m.count);
  });
  it("unmapped cards and branches are listed, biggest first, with their amount", () => {
    expect(m.allMapped).toBe(false);
    expect(m.notMapped.list.map(r => [r.name, r.kind, r.total])).toEqual([
      ["GBE-CRD-4", "card", 120], ["", "service", 46], ["Supervisor", "other", 30], ["", "other", 25],
    ]);
    expect(m.notMapped.total).toBe(221);
    expect(m.byProject.totals.total + m.notMapped.total).toBeCloseTo(m.total, 9);
  });
  it("once everything is mapped, the projects total = the wallet total", () => {
    const mapped = [...CURRENT, { branch_key: "gbe-crd-4", branch: "GBE-CRD-4", project: "ADM" },
      { branch_key: "supervisor", branch: "Supervisor", project: "ADM" }, { branch_key: "", branch: "", project: "FDP" }];
    const svc = services.filter(x => x.project);   // a service always has a project (068)
    const full = consumptionModel({ all, services: svc, window: w, resolver: projectResolver({ current: mapped }) });
    expect(full.allMapped).toBe(true);
    expect(full.notMapped.total).toBe(0);
    expect(full.byProject.totals.total).toBeCloseTo(full.total, 9);
    expect(full.byProject.rows.find(r => r.name === "ADM")).toMatchObject({ fuel: 60 + 120 + 30 });
    const ps = periodSummary(statementOf(), w.from, w.to, CTX.loadedTo);
    expect(full.total).toBeCloseTo(ps.spent - 46, 9);   // the same rows as the wallet (s2 left out here)
  });
  it("JDL Van is its own project; services by their own project", () => {
    expect(m.byProject.rows.find(r => r.key === "jdl van").fuel).toBe(50.125);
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
  it("a card moved with a date splits by invoice date (GBE-CRD-4: ADM, then FDP from 10 Dec)", () => {
    const periods = [...CURRENT.map(c => ({ ...c })),
      { branch_key: "gbe-crd-4", project: "ADM", valid_from: null, valid_to: "2026-12-09" },
      { branch_key: "gbe-crd-4", project: "FDP", valid_from: "2026-12-10", valid_to: null }];
    const r = projectResolver({ periods });
    expect(r.of("GBE-CRD-4", "2026-12-05")).toBe("ADM");
    expect(r.of("gbe-crd-4 ", "2026-12-12")).toBe("FDP");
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

describe("rate basis (last 7 or 30 days)", () => {
  const base = { all, services, balance: 2000, ...CTX };
  it("30 days is the default; old saved choices fall back to it", () => {
    expect(DEFAULT_BASIS).toBe("30d");
    const store = new Map();
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    localStorage.setItem("pw.forecastBasis", "14d");
    expect(savedBasis()).toBe("30d");
    localStorage.setItem("pw.forecastBasis", "7d");
    expect(savedBasis()).toBe("7d");
    localStorage.removeItem("pw.forecastBasis");
    expect(savedBasis()).toBe("30d");
    delete globalThis.localStorage;
  });
  it("ends on the loaded-to day, never before the opening date", () => {
    expect(forecastBasis("7d", base)).toMatchObject({ from: "2026-12-12", to: "2026-12-18", days: 7, total: 40 + 30 + 25 + 60 });
    expect(forecastBasis("30d", base)).toMatchObject({ from: "2026-11-19", days: 30 });
    expect(forecastBasis("30d", { ...base, openingDate: "2026-12-10" })).toMatchObject({ from: "2026-12-10", days: 9 });
    expect(forecastBasis("7d", { ...base, all: [], services: [] })).toMatchObject({ daysLeft: null, runsOut: null });
  });
  it("the runs-out day is loaded-to + whole days left", () => {
    const fc = forecastBasis("7d", base);
    expect(fc.daysLeft).toBeCloseTo(2000 / (155 / 7), 9);
    const d = new Date("2026-12-18T00:00:00Z"); d.setUTCDate(d.getUTCDate() + Math.floor(fc.daysLeft));
    expect(fc.runsOut).toBe(d.toISOString().slice(0, 10));
  });
});

describe("estimated budget", () => {
  const resolver = projectResolver({ current: CURRENT });
  const base = { all, services, resolver, basis: "7d", balance: 2000, ...CTX };
  it("default days: the rest of the month after today", () => {
    expect(budgetDefaultDays("2026-12-21")).toBe(10);   // 22..31 Dec
    expect(budgetDefaultDays("2026-12-31")).toBe(0);
    expect(budgetDefaultDays("2027-02-10")).toBe(18);
    expect(budgetDefaultDays("2028-02-10")).toBe(19);
    expect([budgetDays("abc"), budgetDays(-3), budgetDays("12"), budgetDays(9999)]).toEqual([0, 0, 12, 366]);
  });
  it("budget = rate x days, in total and on every row", () => {
    const b = budgetModel({ ...base, days: 10 });
    expect(b.rate).toBeCloseTo(155 / 7, 9);
    expect(b.budget).toBeCloseTo(b.rate * 10, 9);
    expect(b).toMatchObject({ days: 10, from: "2026-12-20", to: "2026-12-29" });
    for (const r of [...b.projects, ...b.cards, b.notMapped, b.offCard]) expect(r.budget).toBeCloseTo(r.rate * 10, 9);
    const sum = (list, out) => list.reduce((x, r) => x + r.budget, 0) + out.budget;
    expect(sum(b.projects, b.notMapped)).toBeCloseTo(b.budget, 9);
    expect(sum(b.cards, b.offCard)).toBeCloseTo(b.budget, 9);
  });
  it("days spent but not loaded yet count toward the recharge", () => {
    const b = budgetModel({ ...base, days: 10, balance: 100 });
    expect(b.notLoadedDays).toBe(1);   // loaded to 18 Dec, today 19 Dec
    expect(b.notLoaded).toBeCloseTo(b.rate, 9);
    expect(b.recharge).toBeCloseTo(b.budget + b.notLoaded - 100, 9);
    expect(b.covered).toBe(false);
    expect(budgetModel({ ...base, days: 10, today: "2026-12-18" }).notLoadedDays).toBe(0);
  });
  it("recharge needed is never negative", () => {
    for (const balance of [2000, 1e6, 0, -500]) for (const days of [0, 1, 10, 366]) {
      const b = budgetModel({ ...base, balance, days });
      expect(b.recharge).toBeGreaterThanOrEqual(0);
      if (balance >= b.budget + b.notLoaded) expect(b.covered).toBe(true);
    }
  });
});

describe("a row's daily chart", () => {
  it("one value per day of the window", () => {
    const w = consumptionWindow("this-month", CTX);
    const m = consumptionModel({ all, services, window: w, resolver: projectResolver({ current: CURRENT }) });
    const d = rowDaily(m.byCard.rows.find(r => r.key === "gbe-crd-4"), w);
    expect(d).toHaveLength(18);
    expect(d.reduce((s, x) => s + x.total, 0)).toBe(235);
  });
});

describe("Excel report: Consumption & Budget", () => {
  const resolver = projectResolver({ current: CURRENT });
  const budget = budgetModel({ all, services, resolver, basis: "7d", days: 12, balance: 150, ...CTX });
  const build = (b, balance) => buildConsumptionWorkbook(ExcelJS, { budget: b, balance, loadedTo: CTX.loadedTo, today: CTX.today }, { by: "test@gbe", at: "2026-12-19 10:00" });
  const wb = build(budget, 150);
  const calc = recalc(wb);
  const S = wb.getWorksheet("Summary");
  const rowOf = (ws, label, from = 1) => { for (let r = from; r <= ws.rowCount; r++) if (ws.getCell(r, 1).value === label) return r; throw new Error(`${ws.name}: no row ${label}`); };
  const v = (sheet, addr) => calc.get(sheet, addr);
  const m = budget.model;
  const tot = rowOf(S, "Total", 12);

  it("three sheets, in order: Summary, By card, Daily", () => {
    expect(wb.worksheets.map(s => s.name)).toEqual(SHEETS);
    expect(SHEETS).toEqual(["Summary", "By card", "Daily"]);
  });

  it("every formula recalculates to the value cached next to it", () => {
    expect(calc.formulas.length).toBeGreaterThan(30);
    const bad = calc.formulas.filter(x => !sameValue(x.cached, x.value)).map(x => `${x.sheet}!${x.address} ${x.formula} cached ${x.cached} got ${x.value}`);
    expect(bad).toEqual([]);
  });

  it("Summary = the page: tiles and the table by project", () => {
    expect(S.getCell("A1").value).toBe("GBE — PetroApp Wallet: Consumption & Budget");
    expect(v("Summary", "A7")).toBe(150);                                    // current balance
    expect(v("Summary", "B7")).toBeCloseTo(budget.rate, 6);                  // per day
    expect(v("Summary", "C7")).toBe(Math.floor(budget.daysLeft));            // days the balance lasts
    expect(v("Summary", "D7")).toBeCloseTo(budget.budget, 6);                // budget for N days
    expect(v("Summary", "E7")).toBeCloseTo(budget.recharge, 6);              // recharge needed
    expect(v("Summary", `B${tot}`)).toBeCloseTo(m.total, 3);
    expect(v("Summary", `D${tot}`)).toBeCloseTo(budget.budget, 6);
    expect(v("Summary", `E${tot}`)).toBeCloseTo(1, 9);
    // one row per project (biggest first), then Not mapped yet: the page's rows and amounts
    const names = []; for (let r = 12; r < tot; r++) names.push([S.getCell(r, 1).value, v("Summary", `B${r}`)]);
    expect(names.map(x => x[0])).toEqual([...m.byProject.rows.map(r => r.name), ...(m.notMapped.total ? [NOT_MAPPED] : [])]);
    m.byProject.rows.forEach((r, k) => expect(names[k][1]).toBeCloseTo(r.total, 3));
    for (let r = 12; r < tot; r++) expect(v("Summary", `D${r}`)).toBeCloseTo(v("Summary", `C${r}`) * budget.days, 6);
  });

  it("By card and Daily totals = the Summary (formulas), and they say so", () => {
    const C = wb.getWorksheet("By card"); const ct = rowOf(C, "Total", 5);
    expect(v("By card", `C${ct}`)).toBeCloseTo(v("Summary", `B${tot}`), 6);
    expect(v("By card", `E${ct}`)).toBeCloseTo(v("Summary", `D${tot}`), 6);
    expect(v("By card", `E${ct + 1}`)).toBe(SAME);
    expect(C.getCell(`C${ct}`).value.formula).toMatch(/^SUM\(/);
    expect(C.getCell(`F5`).value.formula).toContain("Summary!");
    const cards = []; for (let r = 5; r < ct; r++) cards.push(C.getCell(r, 1).value);
    expect(cards.filter(x => x !== NOT_ON_CARD).every(x => /^GBE-CRD-\d+$/.test(x))).toBe(true);
    const D = wb.getWorksheet("Daily"); const dt = rowOf(D, "Total", 5); const last = D.getRow(4).cellCount;
    expect(dt - 5).toBe(budget.basis.days);                                  // one row per day of the basis
    expect(v("Daily", D.getCell(dt, last).address)).toBeCloseTo(v("Summary", `B${tot}`), 6);
    expect(v("Daily", D.getCell(dt + 1, last).address)).toBe(SAME);
    for (let k = 2; k < last; k++) {
      const name = D.getCell(4, k).value;
      const row = name === NOT_MAPPED ? m.notMapped : m.byProject.rows.find(r => r.name === name);
      expect(v("Daily", D.getCell(dt, k).address)).toBeCloseTo(row.total, 3);
    }
  });

  it("no extra columns; money to 2 decimals; SAR in the headers; print-ready", () => {
    expect(S.getRow(11).values.filter(Boolean)).toEqual(["Project", "Consumption (SAR)", "Per day (SAR)", "Budget, 12 days (SAR)", "Share"]);
    expect(wb.getWorksheet("By card").getRow(4).values.filter(Boolean)).toEqual(["Card", "Project", "Consumption (SAR)", "Per day (SAR)", "Budget, 12 days (SAR)", "Share"]);
    expect(S.getCell("B12").numFmt).toBe(MONEY2);
    expect(S.getCell(`D${tot}`).numFmt).toBe(MONEY2);
    for (const ws of wb.worksheets) {
      expect(ws.pageSetup).toMatchObject({ orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1 });
      expect(ws.views[0]).toMatchObject({ state: "frozen", showGridLines: false });
      for (let c = 1; c <= ws.columnCount; c++) expect(ws.getColumn(c).width).toBeGreaterThan(8);
    }
    expect(S.pageSetup.fitToHeight).toBe(1);
    // nothing technical: no ids, keys or hashes anywhere
    const text = wb.worksheets.flatMap(ws => { const out = []; ws.eachRow(r => r.eachCell(c => { if (typeof c.value === "string") out.push(c.value); })); return out; }).join(" ");
    expect(text).not.toMatch(/\b(id|key|hash|uuid|branch_key)\b/i);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("recharge is 0 and green when the balance covers it; never negative", () => {
    const rich = budgetModel({ all, services, resolver, basis: "7d", days: 12, balance: 1e6, ...CTX });
    const wb2 = build(rich, 1e6); const c2 = recalc(wb2);
    expect(c2.get("Summary", "E7")).toBe(0);
    expect(wb2.getWorksheet("Summary").getCell("E8").value).toBe("Covered by the balance");
    expect(v("Summary", "E7")).toBeGreaterThanOrEqual(0);
  });

  it("everything placed: no Not mapped yet row, column or note", () => {
    const full = projectResolver({ current: [...CURRENT, ...m.notMapped.list.filter(r => r.kind !== "service").map(r => ({ branch: r.name, project: "ADM" }))] });
    const svc = services.map(s => ({ ...s, project: s.project || "ADM" }));
    const b2 = budgetModel({ all, services: svc, resolver: full, basis: "7d", days: 12, balance: 150, ...CTX });
    expect(b2.model.notMapped.total).toBe(0);
    const wb3 = build(b2, 150); const c3 = recalc(wb3);
    const S3 = wb3.getWorksheet("Summary"); const t3 = rowOf(S3, "Total", 12);
    const labels = []; for (let r = 12; r < t3; r++) labels.push(S3.getCell(r, 1).value);
    expect(labels).not.toContain(NOT_MAPPED);
    expect(c3.get("Summary", `B${t3}`)).toBeCloseTo(b2.model.total, 3);
    expect(wb3.getWorksheet("Daily").getRow(4).values).not.toContain(NOT_MAPPED);
    const notes = []; S3.eachRow(r => { const x = r.getCell(1).value; if (typeof x === "string") notes.push(x); });
    expect(notes.join(" ")).toContain("Every invoice is in a project or on a supervisor card.");
  });
});
