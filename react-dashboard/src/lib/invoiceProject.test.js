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
  // spaces before, after or inside a code, no-break spaces and hidden marks never matter
  const spaced = (b) => [`${b} `, `  ${b}`, `${b}\u00a0`, `${b}\u200f`];
  const spacedCard = (n) => [...spaced(`GBE-CRD-${n}`), `GBE-CRD -${n}`, `GBE-CRD- ${n}`, `GBE - CRD - ${n}`, `gbe crd ${n}`];
  it("extra spaces: a project and a mapped branch (GBE) give the same project as without them", () => {
    const r = projectResolver({ current: [{ branch_key: "gbe", project: "ADM" }] });
    for (const b of ["GBE", ...spaced("GBE"), "gbe "]) expect(rule(b, "DA Use", r), JSON.stringify(b)).toEqual({ project: "ADM", how: "mapping" });
    for (const b of ["GBE", ...spaced("GBE")]) expect(rule(b), JSON.stringify(b)).toEqual({ project: null, how: null });   // not saved yet: the banner, as one branch
    expect(new Set(spaced("GBE").map(branchLabel))).toEqual(new Set(["GBE"]));
    for (const p of PROJECTS) for (const b of spaced(p)) expect(rule(b).project, JSON.stringify(b)).toBe(p);
    expect(rule("JDL  Van")).toEqual({ project: "JDL Van", how: "branch" });
  });
  it("extra spaces in a card code: the same card, the same project", () => {
    for (const b of spacedCard(1)) expect(rule(b, "LH use"), JSON.stringify(b)).toEqual({ project: "GBE-CRD-1", how: "card" });
    for (const b of spacedCard(23)) expect(rule(b, "SUP Use"), JSON.stringify(b)).toEqual({ project: SUPERVISOR_GROUP, how: "supervisor" });
    for (const b of spacedCard(4)) expect(rule(b, "DA Use"), JSON.stringify(b)).toEqual({ project: "FDP", how: "mapping" });
    for (const n of [1, 4, 23]) for (const b of spacedCard(n)) expect([branchClass(b), branchLabel(b)], JSON.stringify(b)).toEqual(["card", `GBE-CRD-${n}`]);
    for (const b of ["GBE", "GBE-CRD", "GBE-FLEET-04", "GBE-CRD-1 / 4", "CRD-4"]) expect(branchClass(b), b).toBe("project");   // not card codes
  });
  it("a mapping saved on a badly spaced spelling serves the card; the exact spelling wins; no Branch never borrows one", () => {
    const only = projectResolver({ current: [{ branch_key: "gbe-crd -4", project: "LMS" }] });
    expect([rule("GBE-CRD-4", "DA Use", only).project, rule("GBE-CRD -4", "DA Use", only).project]).toEqual(["LMS", "LMS"]);
    for (const rows of [["gbe-crd -4", "LMS"], ["gbe-crd-4", "FDP"]].map((x, i, a) => (i ? [...a].reverse() : a))) {
      const both = projectResolver({ current: rows.map(([branch_key, project]) => ({ branch_key, project })) });
      expect([rule("GBE-CRD-4", "DA Use", both).project, rule("GBE-CRD-4 ", "DA Use", both).project, rule("GBE-CRD -4", "DA Use", both).project]).toEqual(["FDP", "FDP", "FDP"]);
    }
    expect(rule(" ", "DA Use", only)).toEqual({ project: null, how: null });
    const dated = projectResolver({ periods: [{ branch_key: "gbe-crd-4", project: "LMS", valid_from: null, valid_to: "2026-12-09" }, { branch_key: "gbe-crd-4", project: "FDP", valid_from: "2026-12-10", valid_to: null }] });
    expect([rule("GBE-CRD -4 ", "DA Use", dated, "2026-12-09").project, rule("GBE-CRD -4 ", "DA Use", dated).project]).toEqual(["LMS", "FDP"]);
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
  it("badly spaced codes: the same groups, cards, totals and usage-report project as the clean ones", () => {
    const raw = [["GBE-CRD-35", "DA Use", 100], ["GBE-CRD-4", "DA Use", 25], ["GBE-CRD-1", "LH use", 30], ["FDP", "FDP use", 9], ["GBE", "DA Use", 7]];
    const bad = { "GBE-CRD-35": "GBE-CRD -35 ", "GBE-CRD-4": " GBE - CRD-4", "GBE-CRD-1": "GBE-CRD- 1", FDP: "FDP ", GBE: "GBE " };
    const both = (f) => withProjects(raw.map(([b, u, c]) => inv(f(b), u, c)), MAP);
    const clean = both(b => b), spacedInv = both(b => bad[b]);
    expect(spacedInv.map(i => [i.branch, i.cls, i.project])).toEqual(clean.map(i => [i.branch, i.cls, i.project]));
    const pick = (x) => { const c = consumptionModel({ all: x, services: [], window: w, resolver: MAP }); return [c.byProject.rows, c.supervisor.cards, c.byCard.rows, c.notMapped.list].map(l => l.map(r => [r.name, r.total])); };
    expect(pick(spacedInv)).toEqual(pick(clean));
    expect(pick(spacedInv)[3]).toEqual([["GBE", 7]]);
    for (const [b, u] of raw) expect(projectFor(u, bad[b], { source: "PetroApp", date: "2026-12-10", resolver: MAP })).toBe(projectFor(u, b, { source: "PetroApp", date: "2026-12-10", resolver: MAP }));
  });
  it("projectsOf: projects biggest first, supervisor cards, then not placed", () => {
    expect(projectsOf(inWin).map(p => p.project)).toEqual(["ADM", "Management", "JDL Van", "GBE-CRD-1", "FDP", "GBE-CRD-2", SUPERVISOR_GROUP, null]);
  });
});
