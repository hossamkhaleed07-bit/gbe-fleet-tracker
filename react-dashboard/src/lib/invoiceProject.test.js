// The one project rule (22 Dec): 9 projects, supervisor cards as a group; the same invoice gets
// the same project on Consumption, Cost, Accounting, the wallet workbook and the usage report.
import { describe, expect, it } from "vitest";
import {
  PROJECTS, SUPERVISOR_CARDS, SUPERVISOR_GROUP, branchClass, branchLabel, invoiceProject, isSupervisorCard, projectName, projectOf,
  projectResolver, projectText, projectsOf, resolverFor, spentByProject, withProjects,
} from "./invoiceProject";
import { consumptionModel } from "./petroConsumption";
import { costTable, costView } from "./petroWalletData";
import { projectFor } from "./usageReport";

// saved mappings: one usable (GBE-CRD-4), the rest on fixed branches, so never used
const MAP = projectResolver({ current: [
  { branch_key: "gbe-crd-4", project: "FDP" }, { branch_key: "gbe-crd-35", project: "FDP" }, { branch_key: "gbe-crd-23", project: "GBE-CRD-23" },
  { branch_key: "jdl van", project: "JDL" }, { branch_key: "management", project: "ADM" }, { branch_key: "xyz", project: "XYZ" },
] });
let n = 0;
const inv = (branch, useType, cost, date = "2026-12-10") => ({ id: ++n, invoiceNumber: `I${n}`, date, branch: branchLabel(branch), useType, cost, kind: "company", cls: branchClass(branch) });
const rule = (branch, useType = "GBE Vehicle", r = MAP, date = "2026-12-10") => invoiceProject({ branch, useType, date }, r);

describe("the lists", () => {
  it("exactly the 9 projects and the 11 supervisor cards; no card in both", () => {
    expect(PROJECTS).toEqual(["ADM", "FDP", "LMS", "JDL Van", "MGF", "SHC", "Management", "GBE-CRD-1", "GBE-CRD-2"]);
    expect(SUPERVISOR_CARDS.map(c => Number(c.slice(8))).sort((a, b) => a - b)).toEqual([9, 22, 23, 24, 25, 26, 27, 30, 35, 39, 42]);
    expect(SUPERVISOR_CARDS.filter(c => projectName(c))).toEqual([]);
    expect(PROJECTS.filter(isSupervisorCard)).toEqual([]);
  });
  it("G B E-2 is GBE-CRD-2, a card; other spellings of a name are the same name", () => {
    for (const b of ["G B E-2", "g b  e-2 ", "GBE-CRD-2", "gbe-crd-2\u200f"]) expect(projectName(b), b).toBe("GBE-CRD-2");
    expect([branchClass("G B E-2"), branchLabel("G B E-2")]).toEqual(["card", "GBE-CRD-2"]);
    expect([projectName("jdl"), projectName(" fdp "), projectName("management")]).toEqual(["JDL Van", "FDP", "Management"]);
    for (const b of ["GBE-CRD-3", "GBE-CRD-12", "GBE-CRD-23", "XYZ", "LH", "Supervisor", "", null]) expect(projectName(b), String(b)).toBeNull();
    expect([isSupervisorCard("gbe-crd-23 "), isSupervisorCard("GBE-CRD-2"), isSupervisorCard("GBE-CRD-4")]).toEqual([true, false, false]);
  });
});

describe("invoiceProject: first match wins", () => {
  it("a supervisor card is never a project, whatever its saved mapping; only its LH Use goes to ADM", () => {
    for (const c of SUPERVISOR_CARDS) for (const u of ["SUP Use", "DA Use", "Management Use"]) expect(rule(c, u)).toEqual({ project: SUPERVISOR_GROUP, how: "supervisor" });
    for (const c of SUPERVISOR_CARDS) expect(rule(c, "LH use")).toEqual({ project: "ADM", how: "lh" });
  });
  it("GBE-CRD-1 and GBE-CRD-2; LH Use; a branch that is a project; the mapping; not placed", () => {
    expect(rule("GBE-CRD-1", "LH Use")).toEqual({ project: "GBE-CRD-1", how: "card" });
    expect(rule("G B E-2")).toEqual({ project: "GBE-CRD-2", how: "card" });
    expect(rule("LH", " lh use ")).toEqual({ project: "ADM", how: "lh" });
    expect(rule("FDP", "LH use")).toEqual({ project: "ADM", how: "lh" });
    expect(rule("JDL Van")).toEqual({ project: "JDL Van", how: "branch" });
    expect(rule("Management", "SUP Use")).toEqual({ project: "Management", how: "branch" });
    expect([rule("MGF").project, rule("shc ").project]).toEqual(["MGF", "SHC"]);
    expect(rule("GBE-CRD-4")).toEqual({ project: "FDP", how: "mapping" });
    for (const b of ["GBE-CRD-5", "XYZ", "LH", "Supervisor", ""]) expect(rule(b), b).toEqual({ project: null, how: null });   // XYZ -> XYZ is not one of the projects
  });
  it("074's dated periods, for a card that needs a mapping", () => {
    const dated = projectResolver({ periods: [
      { branch_key: "gbe-crd-4", project: "LMS", valid_from: null, valid_to: "2026-12-09" },
      { branch_key: "gbe-crd-4", project: "FDP", valid_from: "2026-12-10", valid_to: null },
    ] });
    expect(rule("GBE-CRD-4", "DA Use", dated, "2026-12-09").project).toBe("LMS");
    expect(rule("GBE-CRD-4", "DA Use", dated, "2026-12-10").project).toBe("FDP");
  });
  it("no mapping read (error): projects and supervisor cards are not affected", () => {
    const r = resolverFor({ error: { code: "42501" } });
    expect([rule("GBE-CRD-4", "DA Use", r).project, rule("FDP", "DA Use", r).project, rule("GBE-CRD-35", "DA Use", r).project]).toEqual([null, "FDP", SUPERVISOR_GROUP]);
  });
});

describe("every page gives the same invoice the same project", () => {
  const ALL = withProjects([
    inv("GBE-CRD-35", "DA Use", 100.111), inv("GBE-CRD-9", "SUP Use", 40), inv("GBE-CRD-4", "DA Use", 25), inv("JDL Van", "JDL Vehicle", 60),
    inv("Management", "SUP Use", 70), inv("G B E-2", "GBE Vehicle", 20), inv("GBE-CRD-2", "GBE Vehicle", 5), inv("GBE-CRD-1", "Management Use", 30),
    inv("LH", "LH use", 80), inv("XYZ", "GBE Vehicle", 15.5), inv("FDP", "FDP use", 9, "2026-11-30"),   // the last one: outside the window
  ], MAP);
  const SVC = [
    { date: "2026-12-05", project: "FDP", card: "GBE-CRD-35", total: 46.25, voided: false },
    { date: "2026-12-06", project: "JDL", card: "", total: 11, voided: false },                          // a vehicle's "JDL"
    { date: "2026-12-07", project: "LMS", card: "", total: 30, voided: true },
  ];
  const w = { from: "2026-12-01", to: "2026-12-31", days: 31 };
  const inWin = ALL.filter(i => i.date >= w.from); const svcWin = SVC.filter(s => !s.voided);
  const m = consumptionModel({ all: ALL, services: SVC, window: w, resolver: MAP });

  it("Consumption: projects, the supervisor cards per card, and only what is neither in the banner", () => {
    expect(m.byProject.rows.map(r => [r.name, r.total])).toEqual([["ADM", 80], ["FDP", 71.25], ["JDL Van", 71], ["Management", 70], ["GBE-CRD-1", 30], ["GBE-CRD-2", 25]]);
    expect(m.supervisor).toMatchObject({ total: 140.111, count: 2 });
    expect(m.supervisor.cards.map(r => [r.name, r.total])).toEqual([["GBE-CRD-35", 100.111], ["GBE-CRD-9", 40]]);
    expect(m.notMapped.list.map(r => [r.name, r.total])).toEqual([["XYZ", 15.5]]);
    expect(m.byProject.totals.total + m.supervisor.total + m.notMapped.total).toBeCloseTo(m.total, 9);
    expect(m.ok).toBe(true);
    for (const row of m.byProject.rows) for (const i of row.invoices) expect(projectOf(i)).toBe(row.name);
  });
  it("By card: cards only, both spellings of GBE-CRD-2 on one row", () => {
    expect(m.byCard.rows.map(r => [r.name, r.count])).toEqual([["GBE-CRD-35", 1], ["GBE-CRD-9", 1], ["GBE-CRD-1", 1], ["GBE-CRD-2", 2], ["GBE-CRD-4", 1]]);
    expect(m.offCard.names).toEqual(["JDL Van", "LH", "Management", "XYZ"]);
  });
  it("Spent by project = Consumption, group by group; the total = the wallet total", () => {
    const s = spentByProject(inWin, svcWin, MAP);
    expect(s.rows.map(r => [r.project, r.total])).toEqual(m.byProject.rows.map(r => [r.name, r.total]));
    expect(s.supervisor.cards.map(c => [c.card, c.total])).toEqual(m.supervisor.cards.map(r => [r.name, r.total]));
    expect([s.supervisor.total, s.notPlaced.total, s.total.total, s.ok]).toEqual([m.supervisor.total, m.notMapped.total, m.total, true]);
  });
  it("Cost and Accounting rows carry the same projects", () => {
    const v = costView(inWin);
    expect(v.cards.map(c => [c.card, projectText(c.projects, "not mapped yet")])).toEqual([
      ["GBE-CRD-1", "GBE-CRD-1"], ["GBE-CRD-2", "GBE-CRD-2"], ["GBE-CRD-4", "FDP"], ["GBE-CRD-9", SUPERVISOR_GROUP], ["GBE-CRD-35", SUPERVISOR_GROUP]]);
    expect(v.projects.find(p => p.branch === "XYZ").projects).toEqual([{ project: null, total: 15.5 }]);
    const ct = costTable(inWin, [{ project: "LMS", total: 12 }]);
    expect(ct.rows.find(r => r.branch === "LMS").projects).toEqual([{ project: "LMS", total: 12 }]);
  });
  it("the usage report's Project column agrees, invoice by invoice", () => {
    for (const i of ALL) expect(projectFor(i.useType, i.branch, { source: "PetroApp", date: i.date, resolver: MAP })).toBe(i.project || "Not mapped");
  });
  it("projectsOf: projects biggest first, supervisor cards, then not placed", () => {
    expect(projectsOf(inWin).map(p => p.project)).toEqual(["ADM", "Management", "JDL Van", "GBE-CRD-1", "FDP", "GBE-CRD-2", SUPERVISOR_GROUP, null]);
  });
});
