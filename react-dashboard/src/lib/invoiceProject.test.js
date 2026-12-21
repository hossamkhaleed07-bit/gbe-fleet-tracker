// The one project rule (decided 21 Dec, S1–S4): the same invoice gets the same project on
// Consumption, Cost, Accounting, the wallet workbook and the usage report.
import { describe, expect, it } from "vitest";
import { invoiceProject, projectOf, projectResolver, projectText, projectsOf, resolverFor, withProjects } from "./invoiceProject";
import { consumptionModel } from "./petroConsumption";
import { costTable, costView } from "./petroWalletData";
import { projectFor } from "./usageReport";

const MAP = projectResolver({ current: [{ branch_key: "gbe-crd-35", project: "FDP" }, { branch_key: "jdl van", project: "JDL" }, { branch_key: "management", project: "ADM" }] });
let n = 0;
const inv = (branch, useType, cost, date = "2026-12-10") => ({ id: ++n, invoiceNumber: `I${n}`, date, branch, useType, cost, kind: "company", cls: branchClassOf(branch) });
const branchClassOf = (b) => (/^GBE-CRD-\d+$/i.test(b) ? "card" : ["", "supervisor", "management", "g b e-2"].includes(b.toLowerCase()) ? "other" : "project");

describe("invoiceProject: first match wins", () => {
  it("1 LH Use -> ADM, even on a card mapped elsewhere (S2)", () => {
    expect(invoiceProject({ branch: "GBE-CRD-35", useType: "LH Use" }, MAP)).toEqual({ project: "ADM", how: "lh" });
    expect(invoiceProject({ branch: "", useType: " lh use " }, null)).toEqual({ project: "ADM", how: "lh" });
  });
  it("2 the mapping; 3 a branch that is itself a project; 4 not placed", () => {
    expect(invoiceProject({ branch: "GBE-CRD-35", useType: "DA Use" }, MAP)).toEqual({ project: "FDP", how: "mapping" });
    expect(invoiceProject({ branch: "JDL Van", useType: "GBE Vehicle" }, MAP)).toEqual({ project: "JDL", how: "mapping" });   // S4
    expect(invoiceProject({ branch: "Management", useType: "SUP Use" }, MAP)).toEqual({ project: "ADM", how: "mapping" });
    expect(invoiceProject({ branch: "MGF", useType: "DA Use" }, MAP)).toEqual({ project: "MGF", how: "branch" });
    for (const b of ["GBE-CRD-9", "G B E-2", "Supervisor", ""]) expect(invoiceProject({ branch: b, useType: "SUP Use" }, MAP)).toEqual({ project: null, how: null });
  });
  it("074's dated periods: the period that covers the invoice date", () => {
    const dated = projectResolver({ periods: [
      { branch_key: "gbe-crd-35", project: "LMS", valid_from: null, valid_to: "2026-12-09" },
      { branch_key: "gbe-crd-35", project: "FDP", valid_from: "2026-12-10", valid_to: null },
    ] });
    expect(invoiceProject({ branch: "GBE-CRD-35", useType: "DA Use", date: "2026-12-09" }, dated).project).toBe("LMS");
    expect(invoiceProject({ branch: "GBE-CRD-35", useType: "DA Use", date: "2026-12-10" }, dated).project).toBe("FDP");
    expect(invoiceProject({ branch: "GBE-CRD-35", useType: "LH Use", date: "2026-12-10" }, dated).project).toBe("ADM");
  });
  it("no mapping read (error): only the fixed rules", () => {
    const r = resolverFor({ error: { code: "42501" } });
    expect(invoiceProject({ branch: "GBE-CRD-35", useType: "DA Use" }, r).project).toBeNull();
    expect(invoiceProject({ branch: "FDP", useType: "DA Use" }, r).project).toBe("FDP");
  });
});

describe("every page gives the same invoice the same project", () => {
  const ALL = withProjects([
    inv("GBE-CRD-35", "DA Use", 100), inv("GBE-CRD-35", "LH Use", 25), inv("GBE-CRD-9", "SUP Use", 40),
    inv("JDL Van", "GBE Vehicle", 60), inv("MGF", "DA Use", 15), inv("Management", "SUP Use", 70), inv("G B E-2", "GBE Vehicle", 20),
  ], MAP);
  const w = { from: "2026-12-01", to: "2026-12-31", days: 31 };

  it("Consumption by project = the projects stamped on the invoices; only GBE-CRD-9 and G B E-2 are not placed", () => {
    const m = consumptionModel({ all: ALL, window: w, resolver: MAP });
    expect(m.byProject.rows.map(r => [r.name, r.total])).toEqual([["FDP", 100], ["ADM", 95], ["JDL", 60], ["MGF", 15]]);
    expect(m.notMapped.list.map(r => [r.name, r.total])).toEqual([["GBE-CRD-9", 40], ["G B E-2", 20]]);
    expect(m.check.byProject).toBe(true);
    for (const row of m.byProject.rows) for (const i of row.invoices) expect(projectOf(i)).toBe(row.name);
  });

  it("Cost and Accounting rows carry the same projects", () => {
    const v = costView(ALL);
    const card35 = v.cards.find(c => c.card === "GBE-CRD-35");
    expect(card35.projects).toEqual([{ project: "FDP", total: 100 }, { project: "ADM", total: 25 }]);
    expect(projectText(card35.projects, "not mapped yet")).toBe("FDP · ADM");
    expect(projectText(v.cards.find(c => c.card === "GBE-CRD-9").projects, "not mapped yet")).toBe("not mapped yet");
    expect(v.projects.find(p => p.branch === "JDL Van").projects).toEqual([{ project: "JDL", total: 60 }]);
    expect(v.other.projects).toEqual([{ project: "ADM", total: 70 }, { project: null, total: 20 }]);
    const ct = costTable(ALL, [{ project: "LMS", total: 12 }]);
    expect(ct.rows.find(r => r.branch === "LMS").projects).toEqual([{ project: "LMS", total: 12 }]);
    expect(ct.rows.find(r => r.branch === "GBE-CRD-35").projects.map(p => p.project)).toEqual(["FDP", "ADM"]);
  });

  it("the usage report's Project column agrees, invoice by invoice", () => {
    for (const i of ALL) expect(projectFor(i.useType, i.branch, { source: "PetroApp", date: i.date, resolver: MAP })).toBe(i.project || "—");
  });

  it("projectsOf: biggest first, not placed last", () => {
    expect(projectsOf(ALL).map(p => p.project)).toEqual(["FDP", "ADM", "JDL", "MGF", null]);
  });
});
