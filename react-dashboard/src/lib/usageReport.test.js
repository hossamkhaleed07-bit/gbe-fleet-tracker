// Usage report: the Project column (GBE Vehicle by branch, LH use always ADM, others none).
import { describe, expect, it } from "vitest";
import {
  COLUMNS, NOT_MAPPED, NO_VALUE, buildReport, changeOf, changeText, compareLabel, pctChange, prevText, projectFor, summarizeRows, visibleColumns,
} from "./usageReport";
import ExcelJS from "exceljs";
import { PROJECTS, SUPERVISOR_GROUP, invoiceProject, projectResolver, spentByProject } from "./invoiceProject";
import { budgetModel } from "./petroConsumption";
import { buildConsumptionWorkbook } from "./petroConsumptionExport";
import { recalc, sameValue } from "./xlsxRecalc";
import { prepareInvoices } from "./petroWalletData";
import { DAY_SAMPLE, MAPPING_SAMPLE, PREV_SAMPLE } from "./usageReport.fixture";

let id = 0;
const inv = (data_source, use_type, fuel_type, branch, cost) => ({ id: ++id, data_source, use_type, fuel_type, branch, cost, amount: null, vat: null });
// Shaped like PetroApp on 11 Dec: GBE Vehicle 91 at ADM (5) and LMS (1), GBE Vehicle Diesel at ADM, LH use on two branches.
const ROWS = [
  ...Array.from({ length: 5 }, () => inv("PetroApp", "GBE Vehicle", "91", "ADM", 26)),
  inv("PetroApp", "GBE Vehicle", "91", "LMS", 40),
  ...Array.from({ length: 5 }, () => inv("PetroApp", "GBE Vehicle", "Diesel", "ADM", 48)),
  inv("PetroApp", "LH use", "Diesel", "ADM", 125), inv("PetroApp", "LH use", "Diesel", "FDP", 80),
  inv("PetroApp", "DA Use", "91", "GBE-CRD-23", 30), inv("PetroApp", "DA Use", "91", "LMS", 20),
  inv("Futurehub", "GBE Vehicle", "91", "ADM", 50),
  inv("PetroApp", "FDP use", "91", "", 10),
];

describe("Project column", () => {
  it("GBE Vehicle: the invoice's branch; LH use: ADM; anything else: none", () => {
    expect(projectFor("GBE Vehicle", "LMS")).toBe("LMS");
    expect(projectFor(" gbe vehicle ", " ADM ")).toBe("ADM");
    expect(projectFor("GBE Vehicle", "")).toBe(NO_VALUE);
    expect(projectFor("LH use", "FDP")).toBe("ADM");
    expect(projectFor("DA Use", "LMS")).toBe(NO_VALUE);
    expect(projectFor(null, "ADM")).toBe(NO_VALUE);
  });

  it("is a column right after Use type, shown by default and in print and Excel", () => {
    expect(COLUMNS.map(c => c.key)).toEqual(["source", "branch", "use", "project", "fuel", "count", "amount", "vat", "cost", "change"]);
    expect(visibleColumns(false, new Set()).map(c => c.key)).toContain("project");
  });

  it("other providers keep the #18 rule: GBE Vehicle -> branch, LH use -> ADM, else none", () => {
    expect(projectFor("DA Use", "LMS", { source: "Futurehub" })).toBe(NO_VALUE);
    expect(projectFor("GBE Vehicle", "ADM", { source: "Futurehub" })).toBe("ADM");
  });

  it("PetroApp uses the shared wallet rule", () => {
    const resolver = projectResolver({ current: [{ branch_key: "gbe-crd-4", project: "FDP" }] });
    const pa = (use, branch) => projectFor(use, branch, { source: "PetroApp", date: "2026-12-11", resolver });
    expect(pa("LH use", "LH")).toBe("ADM");
    expect(pa("DA Use", "GBE-CRD-23")).toBe(SUPERVISOR_GROUP);
    expect(pa("DA Use", "GBE-CRD-4")).toBe("FDP");         // mapping
    expect(pa("GBE Vehicle", "JDL Van")).toBe("JDL Van");
    expect(pa("GBE Vehicle", "GBE-CRD-5")).toBe(NOT_MAPPED); // neither a project nor a supervisor card
    for (const [use, branch] of [["LH use", "GBE-CRD-23"], ["DA Use", "GBE-CRD-4"], ["DA Use", "LMS"], ["SUP Use", ""]]) {
      expect(pa(use, branch)).toBe(invoiceProject({ branch, useType: use, date: "2026-12-11" }, resolver).project || NOT_MAPPED);
    }
  });

  it("GBE Vehicle splits by project from the invoices; other use types group as before", () => {
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null });
    const pa = lines.filter(l => l.type === "row" && l.source === "PetroApp").map(l => [l.use, l.project, l.fuel, l.count, l.cost]);
    expect(pa).toEqual([
      ["DA Use", "LMS", "91", 1, 20],
      ["DA Use", SUPERVISOR_GROUP, "91", 1, 30],
      ["FDP use", NOT_MAPPED, "91", 1, 10],
      ["GBE Vehicle", "ADM", "91", 5, 130],
      ["GBE Vehicle", "LMS", "91", 1, 40],
      ["GBE Vehicle", "ADM", "Diesel", 5, 240],
      ["LH use", "ADM", "Diesel", 2, 205],
    ]);
    const paTotal = lines.find(l => l.type === "sourceTotal" && l.source === "PetroApp");
    const grand = lines.at(-1);
    expect(paTotal).toMatchObject({ count: 16, cost: 675 });
    expect(grand).toMatchObject({ count: 17, cost: 725 });
    // totals and the cards are the same as without the column
    expect(grand.cost).toBe(summarizeRows(ROWS).cost);
    expect(lines.filter(l => l.type === "row").map(l => l.n)).toEqual(Array.from({ length: 8 }, (_, i) => i + 1));
  });

  it("search finds a project; the branch breakdown still works", () => {
    const lms = buildReport(ROWS, { byBranch: false, selectedBranches: null, search: "lms" }).filter(l => l.type === "row");
    expect(lms.map(l => [l.use, l.project])).toEqual([["DA Use", "LMS"], ["GBE Vehicle", "LMS"]]);
    const byBranch = buildReport(ROWS, { byBranch: true, selectedBranches: null }).filter(l => l.type === "row" && l.use === "LH use");
    expect(byBranch.map(l => [l.branch, l.project, l.count])).toEqual([["ADM", "ADM", 1], ["FDP", "ADM", 1]]);
  });
});

// The day before, shaped like PetroApp on 10 Dec: GBE Vehicle ADM 91 was 40.00, LH use the same,
// JDL Vehicle only that day, FDP use had no invoices that day.
const PREV = [
  inv("PetroApp", "GBE Vehicle", "91", "ADM", 40),
  inv("PetroApp", "GBE Vehicle", "91", "LMS", 25), inv("PetroApp", "GBE Vehicle", "91", "LMS", 25),
  inv("PetroApp", "GBE Vehicle", "Diesel", "ADM", 295),
  inv("PetroApp", "LH use", "Diesel", "FDP", 205),
  inv("PetroApp", "DA Use", "91", "LMS", 100),
  inv("PetroApp", "JDL Vehicle", "91", "JDL", 30),
  inv("Futurehub", "GBE Vehicle", "91", "ADM", 50),
];

describe("Previous Day column", () => {
  it("label: one day → Previous Day, longer → Previous Period", () => {
    expect(compareLabel("2026-12-11", "2026-12-11")).toBe("Previous Day");
    expect(compareLabel("2026-12-01", "2026-12-11")).toBe("Previous Period");
    expect(visibleColumns(false, new Set(), "Previous Period").at(-1)).toMatchObject({ key: "change", label: "Previous Period" });
  });

  it("▲/▼ with one decimal, 0.0%, New, and none today", () => {
    expect(changeText(changeOf(130, 40))).toBe("▲ 225.0%");
    expect(changeText(changeOf(422.02, 892.24))).toBe("▼ 52.7%");
    expect(changeText(changeOf(205, 205))).toBe("0.0%");
    expect(changeOf(205, 205).kind).toBe("flat");
    expect(changeText(changeOf(10, 0))).toBe("New");
    expect(changeText(changeOf(0, 30))).toBe("▼ 100% · none today");
    expect(prevText({ prevCost: 892.24, prevCount: 7 })).toBe("892.24 · 7 invoices");
    expect(prevText({ prevCost: 40, prevCount: 1 })).toBe("40.00 · 1 invoice");
  });

  it("compares each row with the same row key; adds rows that only existed before", () => {
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null, prevRows: PREV });
    const pa = lines.filter(l => l.type === "row" && l.source === "PetroApp")
      .map(l => [l.use, l.project, l.fuel, l.count, l.cost, l.prevCount, l.prevCost, changeText(l.change)]);
    expect(pa).toEqual([
      ["DA Use", "LMS", "91", 1, 20, 1, 100, "▼ 80.0%"],
      ["DA Use", SUPERVISOR_GROUP, "91", 1, 30, 0, 0, "New"],
      ["FDP use", NOT_MAPPED, "91", 1, 10, 0, 0, "New"],
      ["GBE Vehicle", "ADM", "91", 5, 130, 1, 40, "▲ 225.0%"],
      ["GBE Vehicle", "LMS", "91", 1, 40, 2, 50, "▼ 20.0%"],
      ["GBE Vehicle", "ADM", "Diesel", 5, 240, 1, 295, "▼ 18.6%"],
      ["JDL Vehicle", "JDL Van", "91", 0, 0, 1, 30, "▼ 100% · none today"],
      ["LH use", "ADM", "Diesel", 2, 205, 1, 205, "0.0%"],
    ]);
    const paTotal = lines.find(l => l.type === "sourceTotal" && l.source === "PetroApp");
    expect(paTotal).toMatchObject({ count: 16, cost: 675, prevCount: 7, prevCost: 720 });
    // the grand total is the card's own comparison, and the current totals did not change
    const grand = lines.at(-1), cur = summarizeRows(ROWS), old = summarizeRows(PREV);
    expect(grand).toMatchObject({ count: 17, cost: 725, prevCount: 8, prevCost: old.cost });
    expect(grand.cost).toBe(cur.cost);
    expect(grand.change.pct).toBeCloseTo(pctChange(cur.cost, old.cost, old.count), 10);
  });

  it("without previous rows nothing is added; sorting by the column works", () => {
    const plain = buildReport(ROWS, { byBranch: false, selectedBranches: null });
    expect(plain.filter(l => l.type === "row")).toHaveLength(8);
    expect(plain.at(-1).change).toBeNull();
    const sorted = buildReport(ROWS, { byBranch: false, selectedBranches: null, prevRows: PREV, sort: { key: "change", dir: "desc" } })
      .filter(l => l.type === "row" && l.source === "PetroApp").map(l => changeText(l.change));
    expect(sorted).toEqual(["New", "New", "▲ 225.0%", "0.0%", "▼ 18.6%", "▼ 20.0%", "▼ 80.0%", "▼ 100% · none today"]);
  });
});

// 22 Dec: the 9 projects, "Supervisor cards" as one group, never a row per card code.
describe("Project column: the 9 projects and Supervisor cards (fixed sample, 20 Dec 2026)", () => {
  const resolver = projectResolver({ current: MAPPING_SAMPLE });
  const opts = { byBranch: false, selectedBranches: null, prevRows: PREV_SAMPLE, resolver };
  const rowsOf = (o = {}) => buildReport(DAY_SAMPLE, { ...opts, ...o }).filter(l => l.type === "row");
  const ALLOWED = new Set([...PROJECTS, SUPERVISOR_GROUP]);

  it("only the 9 projects and Supervisor cards appear, with or without the branch breakdown, for any mapping", () => {
    const resolvers = [resolver, null, projectResolver({ current: DAY_SAMPLE.map(r => ({ branch: r.branch, project: r.branch })) }),
      projectResolver({ periods: MAPPING_SAMPLE.map(m => ({ ...m, valid_from: "2026-12-01", valid_to: null })) })];
    for (const res of resolvers) for (const byBranch of [false, true]) {
      expect(rowsOf({ resolver: res, byBranch }).map(l => l.project).filter(p => !ALLOWED.has(p))).toEqual([]);
    }
    const futurehub = (branch) => buildReport([{ data_source: "Futurehub", use_type: "GBE Vehicle", fuel_type: "91", branch, cost: 5 }], { byBranch: false, selectedBranches: null })[0].project;
    expect([futurehub("GBE-CRD-23"), futurehub("XYZ"), futurehub("MGF")]).toEqual([SUPERVISOR_GROUP, NOT_MAPPED, "MGF"]);
  });

  it("one row per use type + project + fuel; all supervisor cards together, after the projects", () => {
    expect(rowsOf().filter(l => l.source === "PetroApp").map(l => [l.use, l.project, l.fuel, l.count, l.cost, l.prevCount, l.prevCost])).toEqual([
      ["DA Use", "LMS", "91", 1, 49, 0, 0],
      ["DA Use", "Supervisor cards", "91", 3, 193.5, 1, 66],
      ["FDP use", "FDP", "Diesel", 1, 240, 0, 0],
      ["GBE Vehicle", "ADM", "91", 1, 185, 0, 0],
      ["GBE Vehicle", "MGF", "91", 1, 75, 0, 0],
      ["GBE Vehicle", "SHC", "91", 1, 55, 0, 0],
      ["GBE Vehicle", "LMS", "Diesel", 1, 210, 1, 205],
      ["JDL Vehicle", "JDL Van", "Diesel", 1, 160, 0, 0],
      ["LH use", "ADM", "Diesel", 2, 365, 1, 300],             // LH, and LH Use on GBE-CRD-30
      ["Management Use", "ADM", "95", 0, 0, 1, 40],            // only the day before: kept, as since #19
      ["Management Use", "GBE-CRD-1", "95", 1, 132.75, 0, 0],
      ["Management Use", "GBE-CRD-2", "95", 2, 210, 1, 100],   // GBE-CRD-2 and "G B E-2"
      ["Management Use", "Management", "95", 1, 110, 0, 0],
      ["Management Use", "Supervisor cards", "95", 1, 70, 0, 0],
      ["SUP Use", "Supervisor cards", "91", 4, 449.75, 3, 245],
      ["SUP Use", "Supervisor cards", "95", 1, 95, 0, 0],
    ]);
  });

  it("grouping matches the old report: same use type + fuel groups and amounts", () => {
    const group = (list, key, val) => { const m = {}; for (const r of list) { const k = key(r); const [n, c] = val(r); m[k] = [(m[k]?.[0] || 0) + n, Math.round(((m[k]?.[1] || 0) + c) * 100) / 100]; } return m; };
    expect(group(rowsOf().filter(l => l.count), l => [l.source, l.use, l.fuel].join("|"), l => [l.count, l.cost]))
      .toEqual(group(DAY_SAMPLE, r => [r.data_source, r.use_type, r.fuel_type].join("|"), r => [1, r.cost]));
  });

  it("usage report, Consumption, its Excel and Spent by project give the same totals; together = the wallet", () => {
    const pa = DAY_SAMPLE.filter(r => r.data_source === "PetroApp");
    const wallet = pa.reduce((s, r) => s + r.cost, 0);
    const all = prepareInvoices(pa.map((r, i) => ({ ...r, id: `u${i}`, invoice_number: `U-${i}`, status: "Not Required" })));
    const usage = {}; for (const l of rowsOf().filter(x => x.source === "PetroApp" && x.count)) usage[l.project] = (usage[l.project] || 0) + l.cost;
    const { [SUPERVISOR_GROUP]: sup, ...projects } = usage;
    const spent = spentByProject(all, [], resolver);
    const budget = budgetModel({ all, services: [], resolver, basis: "7d", days: 10, balance: 0, loadedTo: "2026-12-20", today: "2026-12-20", openingDate: "2026-12-20" });
    const cons = budget.model;
    expect(Object.keys(projects).sort()).toEqual([...PROJECTS].sort());
    expect(Object.fromEntries(spent.rows.map(r => [r.project, r.total]))).toEqual(projects);
    expect(Object.fromEntries(cons.byProject.rows.map(r => [r.name, r.total]))).toEqual(projects);
    expect([spent.supervisor.total, cons.supervisor.total]).toEqual([sup, sup]);
    expect(spent.supervisor.cards.map(c => [c.card, c.total])).toEqual(cons.supervisor.cards.map(c => [c.name, c.total]));
    expect([spent.notPlaced.count, cons.notMapped.list.length, cons.allMapped]).toEqual([0, 0, true]);   // no banner
    expect(cons.byProject.totals.total + cons.supervisor.total).toBeCloseTo(wallet, 6);
    expect([spent.ok, cons.ok]).toEqual([true, true]);
    // by card: every card, and only cards
    expect(cons.byCard.rows.map(r => r.name).sort()).toEqual(["GBE-CRD-1", "GBE-CRD-2", "GBE-CRD-23", "GBE-CRD-27", "GBE-CRD-30", "GBE-CRD-35", "GBE-CRD-39", "GBE-CRD-42", "GBE-CRD-9"]);
    expect(cons.byCard.rows.find(r => r.name === "GBE-CRD-2")).toMatchObject({ count: 2, total: 210 });
    // the Excel report
    const wb = buildConsumptionWorkbook(ExcelJS, { budget, balance: 0, loadedTo: "2026-12-20", today: "2026-12-20" });
    const calc = recalc(wb); const S = wb.getWorksheet("Summary"); const excel = {}; let r = 12;
    for (; S.getCell(r, 1).value !== "Total"; r++) excel[S.getCell(r, 1).value] = S.getCell(r, 2).value;
    expect(excel).toEqual(usage);
    expect(S.getCell(r - 1, 1).value).toBe(SUPERVISOR_GROUP);
    expect(calc.get("Summary", `B${r}`)).toBeCloseTo(wallet, 6);
    expect(calc.formulas.filter(x => !sameValue(x.cached, x.value))).toEqual([]);
    expect(wb.getWorksheet("Daily").getRow(4).values).toContain(SUPERVISOR_GROUP);
    const C = wb.getWorksheet("By card"); const proj = {}; for (let k = 5; C.getCell(k, 1).value !== "Total"; k++) proj[C.getCell(k, 1).value] = C.getCell(k, 2).value;
    expect(proj).toMatchObject({ "GBE-CRD-1": "GBE-CRD-1", "GBE-CRD-2": "GBE-CRD-2", "GBE-CRD-23": SUPERVISOR_GROUP, "GBE-CRD-27": SUPERVISOR_GROUP, "GBE-CRD-30": `ADM · ${SUPERVISOR_GROUP}` });
  });
});
