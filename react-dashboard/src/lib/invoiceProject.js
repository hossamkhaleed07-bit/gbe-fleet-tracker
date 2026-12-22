// The ONE rule that gives a PetroApp fuel invoice its project (22 Dec; replaces the 21 Dec one).
// Every page and Excel export uses invoiceProject(): Consumption, Cost, Accounting's cost
// table, the wallet workbook and the usage report's Project column, so the same invoice
// always gets the same project.  First match wins:
//   1 "card"       GBE-CRD-1 / GBE-CRD-2              -> its own project (project managers' cards)
//   2 "lh"         use type LH Use                    -> ADM, on a supervisor's card too
//   3 "supervisor" the Branch is a supervisor's card  -> SUPERVISOR_GROUP (a group, not a project;
//                                                        whatever its saved mapping)
//   4 "branch"     the Branch is one of the PROJECTS  -> that project
//   5 "mapping"    the Branch's mapping, only when it names one of the PROJECTS (066 one per
//                  Branch; 074 dated: the period that covers the invoice date)
//   6 null         not placed                         -> the Consumption page's warning
// 074 must add the same rule in SQL (private.invoice_project) with a shared test.
// Service invoices (068) carry their own project (projectName()) and never go through this rule.

// ---- the two lists: the only place to change them (no database change) ----
// The projects, exactly.  GBE-CRD-1 and GBE-CRD-2 are the only card codes that are projects.
export const PROJECTS = ["ADM", "FDP", "LMS", "JDL Van", "MGF", "SHC", "Management", "GBE-CRD-1", "GBE-CRD-2"];
// Supervisors' cards.  A new supervisor card: add its code here.
export const SUPERVISOR_CARDS = [
  "GBE-CRD-9", "GBE-CRD-22", "GBE-CRD-23", "GBE-CRD-24", "GBE-CRD-25", "GBE-CRD-26",
  "GBE-CRD-27", "GBE-CRD-30", "GBE-CRD-35", "GBE-CRD-39", "GBE-CRD-42",
];
// Other spellings of a project: PetroApp's typo for GBE-CRD-2; the vehicles' (services') "JDL".
const SPELLINGS = { "G B E-2": "GBE-CRD-2", JDL: "JDL Van" };
export const SUPERVISOR_GROUP = "Supervisor cards";

// one space between words, none around; hidden marks (e.g. pasted right-to-left marks) dropped
export const normBranch = (b) => String(b ?? "").replace(/\p{Cf}/gu, "").trim().replace(/\s+/g, " ");
// letters and digits only, so spaces, dashes, case and hidden characters do not matter
const nameKey = (v) => normBranch(v).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const PROJECT_BY_KEY = new Map([...PROJECTS.map(p => [nameKey(p), p]), ...Object.entries(SPELLINGS).map(([k, p]) => [nameKey(k), p])]);
const SUPERVISOR_KEYS = new Set(SUPERVISOR_CARDS.map(nameKey));

// One of the PROJECTS as spelled there, or null.
export const projectName = (v) => PROJECT_BY_KEY.get(nameKey(v)) || null;
export const isSupervisorCard = (branch) => SUPERVISOR_KEYS.has(nameKey(branch));

const OTHER_BRANCHES = new Set(["", "supervisor", "management"]);
// PetroApp's "G B E-2" is card GBE-CRD-2; extra spaces in a code ("GBE-CRD -4") are the same card.
const cardSpelling = (b) => {
  if (nameKey(b) === "gbe2") return "GBE-CRD-2";
  const m = /^GBE-*CRD-*(\d+)$/i.exec(b.replace(/\s+/g, ""));
  return m ? `GBE-CRD-${m[1]}` : b;
};

// card: GBE-CRD-<number> (and G B E-2); other: Supervisor, Management, empty; project: any other branch.
export function branchClass(branch) {
  const b = cardSpelling(normBranch(branch));
  if (/^GBE-CRD-\d+$/i.test(b)) return "card";
  if (OTHER_BRANCHES.has(b.toLowerCase())) return "other";
  return "project";
}
// Same spelling for the same value ("gbe-crd-4 " and "GBE-CRD-4" are one card, "G B E-2" is GBE-CRD-2).
export const branchLabel = (branch) => (branchClass(branch) === "card" ? cardSpelling(normBranch(branch)).toUpperCase() : normBranch(branch));
// Branch key, as the database builds it (066 private.petroapp_branch_key).
export const branchKey = (b) => normBranch(b).toLowerCase();
// The same for every spacing of a branch or card code ("GBE-CRD -4" = "GBE-CRD-4").
export const sameBranchKey = (b) => branchLabel(b).toLowerCase().replace(/\s+/g, "");
// Looks a branch up in a Map by database key: the clean spelling first, then any spacing of it.
function branchLookup(map) {
  const loose = new Map();
  for (const [k, v] of map) { const s = sameBranchKey(k); if (s && (!loose.has(s) || branchKey(branchLabel(k)) === k)) loose.set(s, v); }
  return (branch) => map.get(branchKey(branchLabel(branch))) ?? loose.get(sameBranchKey(branch));
}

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
    const find = branchLookup(byKey);
    const of = (branch, date) => {
      const hit = (find(branch) || []).find(p => (!p.from || date >= p.from) && (!p.to || date <= p.to));
      return hit?.project || null;
    };
    return { source: "periods", of };
  }
  const map = new Map((current || []).map(m => [m.branch_key || branchKey(m.branch), String(m.project || "").trim()]));
  const find = branchLookup(map);
  return { source: "current", of: (branch) => find(branch) || null };
}
// loadProjectMapping()'s answer -> resolver ({ error } or nothing: no mapping, rules 1 and 3 only)
export const resolverFor = (mapping) => projectResolver(mapping?.periods ? { periods: mapping.periods } : { current: mapping?.current || [] });

export const LH_PROJECT = "ADM";

// { branch, useType, date } -> { project, how }
//   how: "supervisor" (project = SUPERVISOR_GROUP) | "card" | "lh" | "branch" | "mapping" | null
export function invoiceProject({ branch, useType, date }, resolver = null) {
  const own = projectName(branch);
  if (own && branchClass(branch) === "card") return { project: own, how: "card" };
  if (normBranch(useType).toLowerCase() === "lh use") return { project: LH_PROJECT, how: "lh" };
  if (isSupervisorCard(branch)) return { project: SUPERVISOR_GROUP, how: "supervisor" };
  if (own) return { project: own, how: "branch" };
  const mapped = projectName(resolver ? resolver.of(branch, String(date || "").slice(0, 10)) : null);
  if (mapped) return { project: mapped, how: "mapping" };
  return { project: null, how: null };
}

// A prepared invoice's project: the one stamped on it by withProjects(), or the rule now.
export const projectOf = (i, resolver = null) => (i && "project" in i ? i.project : invoiceProject(i, resolver).project);

// The wallet's invoices with project + projectHow stamped on (new objects; the list is kept).
export function withProjects(all, resolver) {
  if (!all) return all;
  return all.map(i => { const p = invoiceProject(i, resolver); return { ...i, project: p.project, projectHow: p.how }; });
}

// The projects of a set of invoices (+ services, by their own project), biggest first, then
// the supervisor cards, then not placed: [{ project (null = not placed), total }].
const rank = (p) => (p === null ? 2 : p === SUPERVISOR_GROUP ? 1 : 0);
export function projectsOf(invoices = [], services = [], resolver = null) {
  const m = new Map();
  const add = (p, v) => { const k = p || ""; m.set(k, (m.get(k) || 0) + Math.round(Number(v || 0) * 1000)); };
  for (const i of invoices) add(projectOf(i, resolver), i.cost);
  for (const s of services) add(projectName(s.project), s.total);
  return [...m].map(([k, c]) => ({ project: k || null, total: c / 1000 }))
    .sort((a, b) => rank(a.project) - rank(b.project) || b.total - a.total || String(a.project).localeCompare(String(b.project)));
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
//   -> { groups: Map(key -> { key, name, inv, svc }), supervisor: { inv, svc }, notPlaced: { inv, svc } }
export function projectGroups(invoices = [], services = [], resolver = null) {
  const groups = new Map(); const supervisor = { inv: [], svc: [] }; const notPlaced = { inv: [], svc: [] };
  const to = (name) => {
    if (!name) return notPlaced;
    if (name === SUPERVISOR_GROUP) return supervisor;
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { key, name, inv: [], svc: [] });
    return groups.get(key);
  };
  for (const i of invoices) to(projectOf(i, resolver)).inv.push(i);
  for (const s of services) to(projectName(s.project)).svc.push(s);
  return { groups, supervisor, notPlaced };
}

// Spent by project: one row per project (fuel + services), biggest first, the supervisor cards
// (one total, and one line per card), the "not mapped yet" line, and the total (= Spent for the
// same invoices and services).  Amounts exact to 0.001.
export function spentByProject(invoices = [], services = [], resolver = null) {
  const c = (v) => Math.round(Number(v || 0) * 1000);
  const sumsOf = (inv, svc) => {
    const fuel = inv.reduce((n, i) => n + c(i.cost), 0); const sv = svc.reduce((n, s) => n + c(s.total), 0);
    return { count: inv.length, serviceCount: svc.length, fuel: fuel / 1000, services: sv / 1000, total: (fuel + sv) / 1000 };
  };
  const { groups, supervisor: sup, notPlaced } = projectGroups(invoices, services, resolver);
  const rows = [...groups.values()].map(g => ({ key: g.key, project: g.name, ...sumsOf(g.inv, g.svc) }))
    .sort((a, b) => b.total - a.total || a.project.localeCompare(b.project, "en"));
  const byCard = new Map();
  for (const i of sup.inv) { const k = branchLabel(i.branch); if (!byCard.has(k)) byCard.set(k, []); byCard.get(k).push(i); }
  const cards = [...byCard].map(([card, l]) => ({ card, ...sumsOf(l, []) })).sort((a, b) => b.total - a.total || a.card.localeCompare(b.card, "en", { numeric: true }));
  const supervisor = { ...sumsOf(sup.inv, sup.svc), cards };
  const out = sumsOf(notPlaced.inv, notPlaced.svc);
  const total = sumsOf(invoices, services);
  const placed = rows.reduce((n, r) => n + c(r.total), 0) + c(supervisor.total);
  return { rows, supervisor, notPlaced: out, total, ok: placed + c(out.total) === c(total.total) };
}
