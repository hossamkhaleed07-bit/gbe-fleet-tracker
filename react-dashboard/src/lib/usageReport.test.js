// Usage report: the Project column (GBE Vehicle by branch, LH use always ADM, others none).
import { describe, expect, it } from "vitest";
import {
  COLUMNS, NO_VALUE, buildReport, changeOf, changeText, compareLabel, pctChange, prevText, projectFor, summarizeRows, visibleColumns,
} from "./usageReport";
import { invoiceProject, projectResolver } from "./invoiceProject";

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
    expect(pa("GBE Vehicle", "GBE-CRD-9")).toBe(NO_VALUE); // an unmapped card is not a project
    expect(pa("SUP Use", "Management")).toBe(NO_VALUE);
    expect(projectFor("DA Use", "GBE-CRD-23", { source: "PetroApp" })).toBe(NO_VALUE); // no mapping read
    // the same answer as the wallet pages
    for (const [use, branch] of [["LH use", "GBE-CRD-23"], ["DA Use", "GBE-CRD-23"], ["DA Use", "LMS"], ["SUP Use", ""]]) {
      expect(pa(use, branch)).toBe(invoiceProject({ branch, useType: use, date: "2026-12-11" }, resolver).project || NO_VALUE);
    }
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null, resolver }).filter(l => l.type === "row" && l.use === "DA Use");
    expect(lines.map(l => [l.project, l.cost])).toEqual([["FDP", 30], ["LMS", 20]]);
  });

  it("GBE Vehicle splits by project from the invoices; other use types group as before", () => {
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null });
    const pa = lines.filter(l => l.type === "row" && l.source === "PetroApp").map(l => [l.use, l.project, l.fuel, l.count, l.cost]);
    expect(pa).toEqual([
      ["DA Use", NO_VALUE, "91", 1, 30],
      ["DA Use", "LMS", "91", 1, 20],
      ["FDP use", NO_VALUE, "91", 1, 10],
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
      ["DA Use", NO_VALUE, "91", 1, 30, 0, 0, "New"],
      ["DA Use", "LMS", "91", 1, 20, 1, 100, "▼ 80.0%"],
      ["FDP use", NO_VALUE, "91", 1, 10, 0, 0, "New"],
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
