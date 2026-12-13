// Usage report: the Project column (GBE Vehicle by branch, LH use always ADM, others none).
import { describe, expect, it } from "vitest";
import { COLUMNS, NO_VALUE, buildReport, projectFor, summarizeRows, visibleColumns } from "./usageReport";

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
    expect(COLUMNS.map(c => c.key)).toEqual(["source", "branch", "use", "project", "fuel", "count", "amount", "vat", "cost"]);
    expect(visibleColumns(false, new Set()).map(c => c.key)).toContain("project");
  });

  it("GBE Vehicle splits by project from the invoices; other use types group as before", () => {
    const lines = buildReport(ROWS, { byBranch: false, selectedBranches: null });
    const pa = lines.filter(l => l.type === "row" && l.source === "PetroApp").map(l => [l.use, l.project, l.fuel, l.count, l.cost]);
    expect(pa).toEqual([
      ["DA Use", NO_VALUE, "91", 2, 50],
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
    expect(lines.filter(l => l.type === "row").map(l => l.n)).toEqual(Array.from({ length: 7 }, (_, i) => i + 1));
  });

  it("search finds a project; the branch breakdown still works", () => {
    const lms = buildReport(ROWS, { byBranch: false, selectedBranches: null, search: "lms" }).filter(l => l.type === "row");
    expect(lms.map(l => [l.use, l.project])).toEqual([["GBE Vehicle", "LMS"]]);
    const byBranch = buildReport(ROWS, { byBranch: true, selectedBranches: null }).filter(l => l.type === "row" && l.use === "LH use");
    expect(byBranch.map(l => [l.branch, l.project, l.count])).toEqual([["ADM", "ADM", 1], ["FDP", "ADM", 1]]);
  });
});
