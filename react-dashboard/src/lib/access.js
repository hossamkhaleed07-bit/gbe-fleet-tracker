// The checklist of a "Custom access" account (082): the pages, in menu order.  The database has
// the same list (public.modules) and decides; this only keeps the screens honest.  A test
// compares the two.  [group, has Edit, what one project means, address]
//   one project:  "" = its own rows only,  "company" = the page shows all projects,
//                 "refused" = not available,  "FDP" = that project only
export const PAGES = {
  overview: ["reports", false, "", "/overview"], form_response: ["reports", true, "", "/form-response"], records: ["reports", true, "", "/records"], attendance: ["reports", true, "", "/attendance"],
  driver_compare: ["reports", false, "", "/compare"], driver_performance: ["reports", false, "", "/driver-performance"], stations: ["reports", false, "", "/stations"],
  fleet: ["management", true, "company", "/fleet"], drivers: ["management", true, "", "/drivers"], oil_changes: ["management", true, "refused", "/fleet/oil-changes"],
  project_performance: ["project", false, "", "/project-performance"], project_rca: ["project", true, "", "/project-performance/rca"],
  fuel_invoices: ["invoices", true, "company", "/fuel-invoice/invoices"], usage_report: ["invoices", false, "company", "/fuel-invoice/usage-report"], petroapp_wallet: ["invoices", true, "company", "/fuel-invoice/petroapp-wallet"],
  da_directory: ["invoices", true, "company", "/fuel-invoice/da-directory"], supervisor_settlements: ["invoices", true, "company", "/fuel-invoice/supervisor-settlements"],
  fuel_approver: ["fuel", true, "", "/fuel-approver"], fuel_requests: ["fuel", true, "", "/fuel-approval"], fuel_missing_form: ["fuel", false, "", "/fuel-missing-form"], automatic_fuel: ["fuel", true, "FDP", "/automatic-fuel"],
};
export const PAGE_KEYS = Object.keys(PAGES);
export const GROUPS = [...new Set(PAGE_KEYS.map(k => PAGES[k][0]))];
export const hasEdit = (page) => PAGES[page][1];
const DEEP = ["driver_performance", "petroapp_wallet"];      // pages with addresses below their own

// Which page an address belongs to, or null: "Supervisors and cards", Users and anything new are
// not on the checklist, so they stay shut.
export function pageOf(pathname) {
  const p = String(pathname || "").replace(/\/+$/, "") || "/";
  return PAGE_KEYS.find(k => PAGES[k][3] === p || (DEEP.includes(k) && p.startsWith(`${PAGES[k][3]}/`))) || null;
}
export const needsAll = (page, project) => !!project && !["", "company", project].includes(PAGES[page][2]);
// access: { scope, project, pages } of my_account, or null
export function allows(access, page, level = "view") {
  const has = access?.pages?.[page];
  return !!has && page in PAGES && (level === "view" || has === "edit") && !needsAll(page, access.project);
}
export const firstPath = (access) => { const k = PAGE_KEYS.find(x => allows(access, x)); return k ? PAGES[k][3] : null; };

// The old role's pages, as a start for the checklist.  Not everything has a match (see the design, 7).
const all = (keys, level) => Object.fromEntries(keys.map(k => [k, level]));
const REPORTS = ["overview", "form_response", "records", "attendance", "driver_compare", "driver_performance", "stations", "project_performance", "project_rca"];
export const OLD_ROLE_PAGES = {
  fleet_manager: { ...all(PAGE_KEYS.filter(k => k !== "supervisor_settlements"), "view"), ...all(["fleet", "drivers", "oil_changes"], "edit") },
  project_supervisor: { ...all([...REPORTS, "fuel_approver", "fuel_requests", "fuel_missing_form", "automatic_fuel"], "view"), ...all(["form_response", "records", "attendance", "project_rca"], "edit") },
  viewer: all(REPORTS, "view"),
};
export const allowedPages = (pages, project) => Object.fromEntries(Object.entries(pages).filter(([k]) => !needsAll(k, project)));
export const countPages = (pages) => { const v = Object.values(pages || {}); return { v: v.filter(x => x === "view").length, e: v.filter(x => x === "edit").length }; };

// "What will change": [{ field, page?, from, to }].  was / now: { role, project, pages }; project "" = all
export function accessChanges(was, now) {
  const out = [], custom = now.role === "custom";
  if ((was.role || "") !== now.role) out.push({ field: "role", from: was.role || null, to: now.role });
  const place = (x) => (x.role === "custom" ? x.project || "all" : x.project || null);
  if (place(was) !== place(now)) out.push({ field: "project", from: place(was), to: place(now) });
  for (const k of PAGE_KEYS) {
    const from = was.pages?.[k] || "none", to = (custom && now.pages?.[k]) || "none";
    if (from !== to) out.push({ field: "page", page: k, from, to });
  }
  return out;
}
// Settled invoices are for administrators only (the same rule as the policy)
export const isSettled = (r) => r?.status === "Added" || !!String(r?.deduction_code ?? "").trim();
