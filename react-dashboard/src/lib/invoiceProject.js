// The ONE rule that gives a PetroApp fuel invoice its project (decided 21 Dec, S1–S4).
// Every page and Excel export uses invoiceProject(): Consumption, Cost, Accounting's cost
// table, the wallet workbook and the usage report's Project column, so the same invoice
// always gets the same project.  First match wins:
//   1 "lh"       use type LH Use            -> ADM (the #18 rule; wins over a mapping, S2)
//   2 "mapping"  the Branch's mapping        -> its project (066 one per Branch; 074 dated:
//                                              the period that covers the invoice date).
//                                              Only a real project name counts: a card or
//                                              branch code saved as the project is ignored.
//   3 "branch"   the Branch is a project name (not a card, not Supervisor / Management /
//                G B E-2 / empty)            -> the Branch text (LH, MGF, ...)
//   4 null       not placed                  -> the Consumption page's warning
// The person (NID) is NOT part of the rule (S1): a project supervisor only sees their own
// drivers, so it would give different answers to different readers.  074 must add the same
// rule in SQL (private.invoice_project) with a shared test.
// Service invoices (068) always carry their own project and never go through this rule.

export const normBranch = (b) => String(b ?? "").trim().replace(/\s+/g, " ");
const OTHER_BRANCHES = new Set(["", "supervisor", "management", "g b e-2"]);

// card: GBE-CRD-<number>; other: Supervisor, Management, G B E-2, empty; project: anything else.
export function branchClass(branch) {
  const b = normBranch(branch);
  if (/^GBE-CRD-\d+$/i.test(b)) return "card";
  if (OTHER_BRANCHES.has(b.toLowerCase())) return "other";
  return "project";
}
// A real project name (FDP, ADM, SHC, ...): never empty, never a card or branch code, however
// it is spelled (GBE-CRD-23, "GBE CRD 23", CRD-27, G B E-2, GBE-2), never Supervisor / Management.
export function isProjectName(v) {
  if (branchClass(v) !== "project") return false;
  return !/^(gbe)?(crd)?\d+$/.test(normBranch(v).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
}

// Same spelling for the same value ("gbe-crd-4 " and "GBE-CRD-4" are one card).
export const branchLabel = (branch) => (branchClass(branch) === "card" ? normBranch(branch).toUpperCase() : normBranch(branch));
// Branch key, as the database builds it (066 private.petroapp_branch_key).
export const branchKey = (b) => normBranch(b).toLowerCase();

// branch + date -> mapped project name, or null.
//   periods (074, petroapp_branch_project_periods): the period of the branch covering the date;
//   current (066, petroapp_branch_projects): one project per branch, valid always.
// 074 seeds its periods from the 066 table with no dates, so both give the same projects
// until a card is moved with a date.
export function projectResolver({ periods = null, current = [] } = {}) {
  if (periods) {
    const byKey = new Map();
    for (const p of periods) {
      const k = p.branch_key || branchKey(p.branch);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push({ project: String(p.project || "").trim(), from: p.valid_from ? String(p.valid_from).slice(0, 10) : null, to: p.valid_to ? String(p.valid_to).slice(0, 10) : null });
    }
    const of = (branch, date) => {
      const hit = (byKey.get(branchKey(branch)) || []).find(p => (!p.from || date >= p.from) && (!p.to || date <= p.to));
      return hit?.project || null;
    };
    return { source: "periods", of };
  }
  const map = new Map((current || []).map(m => [m.branch_key || branchKey(m.branch), String(m.project || "").trim()]));
  return { source: "current", of: (branch) => map.get(branchKey(branch)) || null };
}
// loadProjectMapping()'s answer -> resolver ({ error } or nothing: no mapping, rules 1 and 3 only)
export const resolverFor = (mapping) => projectResolver(mapping?.periods ? { periods: mapping.periods } : { current: mapping?.current || [] });

export const LH_PROJECT = "ADM";

// { branch, useType, date } -> { project, how }  (how: "lh" | "mapping" | "branch" | null)
export function invoiceProject({ branch, useType, date }, resolver = null) {
  if (normBranch(useType).toLowerCase() === "lh use") return { project: LH_PROJECT, how: "lh" };
  const mapped = resolver ? resolver.of(branch, String(date || "").slice(0, 10)) : null;
  if (isProjectName(mapped)) return { project: normBranch(mapped), how: "mapping" };
  if (isProjectName(branch)) return { project: normBranch(branch), how: "branch" };
  return { project: null, how: null };
}

// A prepared invoice's project: the one stamped on it by withProjects(), or the rule now.
export const projectOf = (i, resolver = null) => (i && "project" in i ? i.project : invoiceProject(i, resolver).project);

// The wallet's invoices with project + projectHow stamped on (new objects; the list is kept).
export function withProjects(all, resolver) {
  if (!all) return all;
  return all.map(i => { const p = invoiceProject(i, resolver); return { ...i, project: p.project, projectHow: p.how }; });
}

// The projects of a set of invoices (+ services, by their own project), biggest first:
// [{ project (null = not placed), total }].  label(): "FDP" / "FDP · ADM" / null if none placed.
export function projectsOf(invoices = [], services = [], resolver = null) {
  const m = new Map();
  const add = (p, v) => { const k = p || ""; m.set(k, (m.get(k) || 0) + Math.round(Number(v || 0) * 1000)); };
  for (const i of invoices) add(projectOf(i, resolver), i.cost);
  for (const s of services) add(String(s.project || "").trim(), s.total);
  return [...m].map(([k, c]) => ({ project: k || null, total: c / 1000 }))
    .sort((a, b) => (a.project === null) - (b.project === null) || b.total - a.total || String(a.project).localeCompare(String(b.project)));
}
// The text of a row's Project cell: the placed projects joined; notPlaced when some are not.
export function projectText(list, notPlaced) {
  const names = list.filter(p => p.project).map(p => p.project);
  const out = list.some(p => !p.project) ? [...names, notPlaced] : names;
  return out.join(" · ");
}

// THE grouping by project, used by Spent (Cost page "Spent by project" + its Excel) and by
// Consumption (page, budget and its Excel): fuel invoices by the rule above, service invoices
// (068, not voided, already in range) by their own project.  Same input -> same groups, so a
// project's total is the same on both pages for the same dates.
//   -> { groups: Map(key -> { key, name, inv, svc }), notPlaced: { inv, svc } }
export function projectGroups(invoices = [], services = [], resolver = null) {
  const groups = new Map(); const notPlaced = { inv: [], svc: [] };
  const add = (name) => {
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { key, name, inv: [], svc: [] });
    return groups.get(key);
  };
  for (const i of invoices) { const p = projectOf(i, resolver); if (p) add(p).inv.push(i); else notPlaced.inv.push(i); }
  for (const s of services) { const p = String(s.project || "").trim(); if (p) add(p).svc.push(s); else notPlaced.svc.push(s); }
  return { groups, notPlaced };
}

// Spent by project: one row per project (fuel + services), biggest first, the "not mapped yet"
// line, and the total (= Spent for the same invoices and services).  Amounts exact to 0.001.
export function spentByProject(invoices = [], services = [], resolver = null) {
  const c = (v) => Math.round(Number(v || 0) * 1000);
  const sumsOf = (inv, svc) => {
    const fuel = inv.reduce((n, i) => n + c(i.cost), 0); const sv = svc.reduce((n, s) => n + c(s.total), 0);
    return { count: inv.length, serviceCount: svc.length, fuel: fuel / 1000, services: sv / 1000, total: (fuel + sv) / 1000 };
  };
  const { groups, notPlaced } = projectGroups(invoices, services, resolver);
  const rows = [...groups.values()].map(g => ({ key: g.key, project: g.name, ...sumsOf(g.inv, g.svc) }))
    .sort((a, b) => b.total - a.total || a.project.localeCompare(b.project, "en"));
  const out = sumsOf(notPlaced.inv, notPlaced.svc);
  const total = sumsOf(invoices, services);
  const placed = rows.reduce((n, r) => n + c(r.total), 0);
  return { rows, notPlaced: out, total, ok: placed + c(out.total) === c(total.total) };
}
