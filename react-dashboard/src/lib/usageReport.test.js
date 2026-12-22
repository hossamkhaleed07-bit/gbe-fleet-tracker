// Usage report: the Project column (GBE Vehicle by branch, LH use always ADM, others none).
import { describe, expect, it } from "vitest";
import {
  COLUMNS, NOT_MAPPED, NO_VALUE, buildReport, changeOf, changeText, compareLabel, pctChange, prevText, projectFor, summarizeRows, visibleColumns,
} from "./usageReport";
import { invoiceProject, isProjectName, projectGroups, projectResolver, spentByProject } from "./invoiceProject";
import { consumptionModel } from "./petroConsumption";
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

  it("PetroApp uses the shared wallet rule: LH -> ADM, mapping, project branch, else none", () => {
    const resolver = projectResolver({ current: [{ branch_key: "gbe-crd-23", project: "FDP" }, { branch_key: "jdl van", project: "JDL" }] });
    const pa = (use, branch) => projectFor(use, branch, { source: "PetroApp", date: "2026-12-11", resolver });
    expect(pa("LH use", "GBE-CRD-23")).toBe("ADM");      // LH wins over the card's mapping (S2)
    expect(pa("DA Use", "GBE-CRD-23")).toBe("FDP");      // mapping
    expect(pa("GBE Vehicle", "JDL Van")).toBe("JDL");    // mapping, not the branch text (S4)
    expect(pa("DA Use", "LMS")).toBe("LMS");             // the branch is a project
    expect(pa("GBE Vehicle", "GBE-CRD-9")).toBe(NOT_MAPPED); // an unmapped card is not a project
    expect(pa("SUP Use", "Management")).toBe(NOT_MAPPED);
    expect(projectFor("DA Use", "GBE-CRD-23", { source: "PetroApp" })).toBe(NOT_MAPPED); // no mapping read
    // the same answer as the wallet pages
    for (const [use, branch] of [["LH use", "GBE-CRD-23"], ["DA Use", "GBE-CRD-23"], ["DA Use", "LMS"], ["SUP Use", ""]]) {
      expect(pa(use, branch)).toBe(invoiceProject({ branch, useType: use, date: "2026-12-11" }, resolver).project || NOT_MAPPED);
    }
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null, resolver }).filter(l => l.type === "row" && l.use === "DA Use");
    expect(lines.map(l => [l.project, l.cost])).toEqual([["FDP", 30], ["LMS", 20]]);
  });

  it("GBE Vehicle splits by project from the invoices; other use types group as before", () => {
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null });
    const pa = lines.filter(l => l.type === "row" && l.source === "PetroApp").map(l => [l.use, l.project, l.fuel, l.count, l.cost]);
    expect(pa).toEqual([
      ["DA Use", "LMS", "91", 1, 20],
      ["DA Use", NOT_MAPPED, "91", 1, 30],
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
      ["DA Use", NOT_MAPPED, "91", 1, 30, 0, 0, "New"],
      ["FDP use", NOT_MAPPED, "91", 1, 10, 0, 0, "New"],
      ["GBE Vehicle", "ADM", "91", 5, 130, 1, 40, "▲ 225.0%"],
      ["GBE Vehicle", "LMS", "91", 1, 40, 2, 50, "▼ 20.0%"],
      ["GBE Vehicle", "ADM", "Diesel", 5, 240, 1, 295, "▼ 18.6%"],
      ["JDL Vehicle", "JDL", "91", 0, 0, 1, 30, "▼ 100% · none today"],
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

// 22 Dec regression: cards saved in the mapping with their own code as the "project" showed as
// projects, one row per card.
describe("Project column: only real projects (fixed sample, 20 Dec 2026)", () => {
  const resolver = projectResolver({ current: MAPPING_SAMPLE });
  const opts = { byBranch: false, selectedBranches: null, prevRows: PREV_SAMPLE, resolver };
  const rowsOf = (o = {}) => buildReport(DAY_SAMPLE, { ...opts, ...o }).filter(l => l.type === "row");
  // the grouping before the shared rule (#19): GBE Vehicle -> branch, LH use -> ADM, the rest none
  const oldProject = (r) => ({ "gbe vehicle": r.branch, "lh use": "ADM" })[r.use_type.toLowerCase()] || NO_VALUE;

  it("isProjectName: projects yes; card and branch codes no, however spelled", () => {
    for (const p of ["FDP", "ADM", "JDL", "SHC", "LMS", "MGF", " fdp ", "Project 7"]) expect(isProjectName(p), p).toBe(true);
    for (const c of ["GBE-CRD-23", "gbe-crd-30", "GBE CRD 35", "GBE-CRD-39\u200f", "CRD-27", "G B E-2", "GBE-2", "Supervisor", "Management", "", null]) expect(isProjectName(c), String(c)).toBe(false);
  });

  it("no card or branch code ever appears, with or without the branch breakdown, for any mapping", () => {
    const resolvers = [resolver, null, projectResolver({ current: DAY_SAMPLE.map(r => ({ branch: r.branch, project: r.branch })) }),
      projectResolver({ periods: MAPPING_SAMPLE.map(m => ({ ...m, valid_from: "2026-12-01", valid_to: null })) })];
    for (const res of resolvers) for (const byBranch of [false, true]) {
      const shown = rowsOf({ resolver: res, byBranch }).map(l => l.project);
      expect(shown.filter(p => p !== NOT_MAPPED && p !== NO_VALUE && !isProjectName(p))).toEqual([]);
    }
    const futurehub = [{ data_source: "Futurehub", use_type: "GBE Vehicle", fuel_type: "91", branch: "GBE-CRD-23", cost: 5 }];
    expect(buildReport(futurehub, { byBranch: false, selectedBranches: null })[0].project).toBe(NOT_MAPPED);
  });

  it("one row per use type + project + fuel; what is not placed is one Not mapped row", () => {
    expect(rowsOf().filter(l => l.source === "PetroApp").map(l => [l.use, l.project, l.fuel, l.count, l.cost, l.prevCount, l.prevCost])).toEqual([
      ["DA Use", "FDP", "91", 1, 64, 0, 0],
      ["DA Use", "SHC", "91", 1, 71, 0, 0],
      ["DA Use", "Not mapped", "91", 1, 58.5, 1, 66],
      ["GBE Vehicle", "LMS", "Diesel", 1, 210, 1, 205],
      ["GBE Vehicle", "MGF", "Diesel", 1, 185, 0, 0],
      ["JDL Vehicle", "JDL", "Diesel", 1, 160, 0, 0],
      ["LH use", "ADM", "Diesel", 1, 320, 1, 300],
      ["Management Use", "ADM", "95", 1, 110, 0, 0],
      ["Management Use", "FDP", "95", 0, 0, 1, 40],   // only the day before: kept, as since #19
      ["Management Use", "Not mapped", "95", 2, 282.75, 1, 100],
      ["SUP Use", "FDP", "91", 2, 155, 1, 85],
      ["SUP Use", "JDL", "91", 1, 77, 0, 0],
      ["SUP Use", "Not mapped", "91", 5, 494.75, 2, 160],
    ]);
  });

  it("grouping matches the old report: same use type + fuel groups and amounts; GBE Vehicle and LH rows identical", () => {
    const group = (list, key, val) => { const m = {}; for (const r of list) { const k = key(r); const [n, c] = val(r); m[k] = [(m[k]?.[0] || 0) + n, Math.round(((m[k]?.[1] || 0) + c) * 100) / 100]; } return m; };
    const now = rowsOf().filter(l => l.count);
    expect(group(now, l => [l.source, l.use, l.fuel].join("|"), l => [l.count, l.cost]))
      .toEqual(group(DAY_SAMPLE, r => [r.data_source, r.use_type, r.fuel_type].join("|"), r => [1, r.cost]));
    const fixed = (use) => /gbe vehicle|lh use/i.test(use);
    expect(group(now.filter(l => fixed(l.use)), l => [l.source, l.use, l.project, l.fuel].join("|"), l => [l.count, l.cost]))
      .toEqual(group(DAY_SAMPLE.filter(r => fixed(r.use_type)), r => [r.data_source, r.use_type, oldProject(r), r.fuel_type].join("|"), r => [1, r.cost]));
  });

  it("a project spelled two ways is one row", () => {
    const res = projectResolver({ current: [{ branch: "GBE-CRD-23", project: "fdp" }, { branch: "GBE-CRD-27", project: "FDP" }] });
    const sup = buildReport(DAY_SAMPLE, { byBranch: false, selectedBranches: null, resolver: res }).filter(l => l.type === "row" && l.use === "SUP Use" && l.project.toLowerCase() === "fdp");
    expect(sup.map(l => l.count)).toEqual([3]);
  });

  it("usage report, Consumption and Spent by project give the same project totals for the same dates", () => {
    const pa = DAY_SAMPLE.filter(r => r.data_source === "PetroApp");
    const all = prepareInvoices(pa.map((r, i) => ({ ...r, id: `u${i}`, invoice_number: `U-${i}`, status: "Not Required" })));
    const usage = {}; for (const l of rowsOf().filter(x => x.source === "PetroApp" && x.count)) usage[l.project] = (usage[l.project] || 0) + l.cost;
    const spent = spentByProject(all, [], resolver);
    const cons = consumptionModel({ all, services: [], window: { from: "2026-12-20", to: "2026-12-20", days: 1 }, resolver });
    const { [NOT_MAPPED]: notPlaced, ...projects } = usage;
    expect(Object.fromEntries(spent.rows.map(r => [r.project, r.total]))).toEqual(projects);
    expect(Object.fromEntries(cons.byProject.rows.map(r => [r.name, r.total]))).toEqual(projects);
    expect([spent.notPlaced.total, cons.notMapped.total]).toEqual([notPlaced, notPlaced]);
    expect(projectGroups(all, [], resolver).notPlaced.inv).toHaveLength(8);
  });
});
