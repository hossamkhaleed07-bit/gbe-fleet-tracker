// PetroApp Wallet: consumption rates (the "Current balance" card's breakdown).
//   consumptionWindow()  -> the from..to of a window (last 7 / 30 days, this / last month, custom)
//   projectResolver()    -> branch + invoice date -> project (066 mapping, or 074's dated periods)
//   consumptionModel()   -> totals, by card (cards only), by project (mapped only), daily
//   forecastBasis()      -> the rate (last 7 or 30 days) and when the balance runs out
//   budgetModel()        -> rate x days = estimated budget, per project / card, recharge needed
//
// Consumption = what left the wallet: every PetroApp fuel invoice (any status: company and
// advances alike) + every service invoice that is not voided (068).  The same rows as the
// wallet's "spent" and the usage report's PetroApp total for the same dates.
// Every amount is in exactly one row of each view, or in its one line outside the rows:
//   by card:    GBE-CRD-n rows + "not on a card" (branches, Supervisor / empty, services without a card)
//   by project: project rows + "not mapped yet" (Branch values with no project; listed one by one)
// The page and the Excel export (petroConsumptionExport.js) both use this model.
import { addDays, branchClass, branchLabel, daysBetween, normBranch } from "./petroWalletData";

export const WINDOWS = ["7d", "30d", "this-month", "last-month", "custom"];
export const DEFAULT_WINDOW = "30d";
export const BASES = ["7d", "30d"];
export const DEFAULT_BASIS = "30d";    // decided 21 Dec; the bell stays on the database's 14 days
export const WEEK_DAYS = 7;
export const MONTH_DAYS = 30;          // "per month" = avg/day x 30 (decided 19 Dec)
export const MAX_BUDGET_DAYS = 366;
export const SERVICE_NO_PROJECT = "__svc";

const cents = (v) => Math.round(Number(v || 0) * 1000);
const sar = (c) => c / 1000 || 0;
const monthStart = (d) => `${d.slice(0, 8)}01`;
const prevMonthStart = (d) => { const [y, m] = d.split("-").map(Number); return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`; };

// The window's from..to and days.  Rolling windows end on the last day invoices are loaded
// to (a day not loaded yet would count as a zero day); the months follow today's calendar.
// Nothing starts before the wallet's opening date (cut = true when moved).
export function consumptionWindow(key, { today, loadedTo, openingDate, from: customFrom, to: customTo } = {}) {
  const end = loadedTo && loadedTo < today ? loadedTo : today;
  let from; let to;
  switch (key) {
    case "7d": to = end; from = addDays(end, -6); break;
    case "this-month": from = monthStart(today); to = end; break;
    case "last-month": from = prevMonthStart(today); to = addDays(monthStart(today), -1); break;
    case "custom": {
      from = customFrom || addDays(end, -29); to = customTo || end;
      if (to > today) to = today;
      if (from > to) from = to;
      break;
    }
    default: key = "30d"; to = end; from = addDays(end, -29);
  }
  const asked = from;
  const cut = !!openingDate && from < openingDate;
  if (cut) from = openingDate;
  const days = to >= from ? daysBetween(from, to) + 1 : 0;
  return { key, from, to, days, cut, asked, partial: !!loadedTo && loadedTo < to };
}

// Branch key, as the database builds it (066 private.petroapp_branch_key).
export const branchKey = (b) => normBranch(b).toLowerCase();

// branch + date -> project name, or null (no project).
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

// Services that count: not voided, dated in from..to.
const activeServices = (services, from, to) => (services || []).filter(s => !s.voided && s.date >= from && s.date <= to);

function rate(totalCents, days) {
  const total = sar(totalCents);
  const avg = days ? total / days : 0;
  return { total, avg, week: avg * WEEK_DAYS, month: avg * MONTH_DAYS };
}

// One table (by card, or by project): rows with fuel, services, total, rates, share; highest first.
function table(groups, days, grandCents) {
  const rows = [...groups.values()].map(g => {
    const fuel = g.inv.reduce((n, i) => n + cents(i.cost), 0);
    const svc = g.svc.reduce((n, s) => n + cents(s.total), 0);
    const company = g.inv.filter(i => i.kind === "company").reduce((n, i) => n + cents(i.cost), 0);
    const unclassified = g.inv.filter(i => i.kind === "unclassified").reduce((n, i) => n + cents(i.cost), 0);
    return {
      key: g.key, name: g.name, kind: g.kind, count: g.inv.length, serviceCount: g.svc.length,
      fuel: sar(fuel), services: sar(svc), company: sar(company), advances: sar(fuel - company - unclassified), unclassified: sar(unclassified),
      ...rate(fuel + svc, days), share: grandCents ? (fuel + svc) / grandCents : 0,
      invoices: g.inv.slice().sort((a, b) => b.date.localeCompare(a.date) || String(b.invoiceNumber).localeCompare(String(a.invoiceNumber))),
      serviceList: g.svc.slice().sort((a, b) => b.date.localeCompare(a.date)),
    };
  });
  // highest first
  rows.sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name), "en", { numeric: true }));
  const fuel = rows.reduce((n, r) => n + cents(r.fuel), 0);
  const svc = rows.reduce((n, r) => n + cents(r.services), 0);
  const totals = { count: rows.reduce((n, r) => n + r.count, 0), serviceCount: rows.reduce((n, r) => n + r.serviceCount, 0), fuel: sar(fuel), services: sar(svc), ...rate(fuel + svc, days) };
  return { rows, totals };
}

function addTo(groups, key, name, kind) {
  if (!groups.has(key)) groups.set(key, { key, name, kind, inv: [], svc: [] });
  return groups.get(key);
}

// What is outside the rows of a view (not on a card / not mapped yet): one line.
function outside(inv, svc, days, grandCents) {
  const fuel = inv.reduce((n, i) => n + cents(i.cost), 0);
  const svcC = svc.reduce((n, x) => n + cents(x.total), 0);
  return { count: inv.length, serviceCount: svc.length, fuel: sar(fuel), services: sar(svcC), ...rate(fuel + svcC, days), share: grandCents ? (fuel + svcC) / grandCents : 0 };
}

// The window's consumption.  all: prepareInvoices() list; services: prepareServices() list;
// resolver: projectResolver().  Returns totals, byCard + offCard, byProject + unmapped, daily, checks.
export function consumptionModel({ all, services = [], window: w, resolver = projectResolver() }) {
  const inv = (all || []).filter(i => i.date >= w.from && i.date <= w.to);
  const svc = activeServices(services, w.from, w.to);
  const fuelC = inv.reduce((n, i) => n + cents(i.cost), 0);
  const svcC = svc.reduce((n, s) => n + cents(s.total), 0);
  const grandC = fuelC + svcC;

  // by card: GBE-CRD-n only (fuel by its Branch, a service by its own card, 068)
  const cards = new Map(); const offInv = []; const offSvc = []; const offNames = new Set();
  for (const i of inv) {
    if (branchClass(i.branch) === "card") addTo(cards, branchKey(i.branch), branchLabel(i.branch), "card").inv.push(i);
    else { offInv.push(i); offNames.add(normBranch(i.branch)); }
  }
  for (const s of svc) {
    if (s.card && branchClass(s.card) === "card") addTo(cards, branchKey(s.card), branchLabel(s.card), "card").svc.push(s);
    else offSvc.push(s);
  }
  // by project: fuel through the mapping on the invoice date; services by their own project (068)
  const projects = new Map(); const unmapped = new Map(); const unInv = []; const unSvc = [];
  for (const i of inv) {
    const p = resolver.of(i.branch, i.date);
    if (p) { addTo(projects, p.toLowerCase(), p, "project").inv.push(i); continue; }
    unInv.push(i);
    addTo(unmapped, branchKey(i.branch), normBranch(i.branch), branchClass(i.branch)).inv.push(i);
  }
  for (const s of svc) {
    const p = String(s.project || "").trim();
    if (p) { addTo(projects, p.toLowerCase(), p, "project").svc.push(s); continue; }
    unSvc.push(s);
    addTo(unmapped, SERVICE_NO_PROJECT, "", "service").svc.push(s);
  }
  const byCard = table(cards, w.days, grandC);
  const byProject = table(projects, w.days, grandC);
  const offCard = { ...outside(offInv, offSvc, w.days, grandC), names: [...offNames].sort((a, b) => a.localeCompare(b, "en", { numeric: true })) };
  const notMapped = { ...outside(unInv, unSvc, w.days, grandC), list: table(unmapped, w.days, grandC).rows };

  // every day of the window, zero days included
  const fuelByDay = new Map(); const svcByDay = new Map();
  for (const i of inv) fuelByDay.set(i.date, (fuelByDay.get(i.date) || 0) + cents(i.cost));
  for (const s of svc) svcByDay.set(s.date, (svcByDay.get(s.date) || 0) + cents(s.total));
  const daily = [];
  let run = 0;
  for (let d = w.from; d <= w.to && w.days > 0; d = addDays(d, 1)) {
    const f = fuelByDay.get(d) || 0; const s = svcByDay.get(d) || 0;
    run += f + s;
    daily.push({ date: d, fuel: sar(f), services: sar(s), total: sar(f + s), running: sar(run) });
  }

  const check = {
    byCard: cents(byCard.totals.total) + cents(offCard.total) === grandC,
    byProject: cents(byProject.totals.total) + cents(notMapped.total) === grandC,
    daily: run === grandC,
  };
  return {
    window: w, source: resolver.source,
    fuel: sar(fuelC), services: sar(svcC), count: inv.length, serviceCount: svc.length, noCost: inv.filter(i => i.noCost).length,
    ...rate(grandC, w.days),
    byCard, offCard, byProject, notMapped, allMapped: notMapped.list.length === 0, daily, check, ok: check.byCard && check.byProject && check.daily,
  };
}

// The rows of one day (for a row's chart): [{ date, fuel, services, total }] over the window.
export function rowDaily(row, w) {
  const f = new Map(); const s = new Map();
  for (const i of row.invoices) f.set(i.date, (f.get(i.date) || 0) + cents(i.cost));
  for (const x of row.serviceList) s.set(x.date, (s.get(x.date) || 0) + cents(x.total));
  const out = [];
  for (let d = w.from; d <= w.to && w.days > 0; d = addDays(d, 1)) {
    const a = f.get(d) || 0; const b = s.get(d) || 0;
    out.push({ date: d, fuel: sar(a), services: sar(b), total: sar(a + b) });
  }
  return out;
}

// The rate basis: the last 7 or 30 days ending on the last day invoices are loaded to,
// never before the opening date.
export function basisWindow(key, { loadedTo, today, openingDate }) {
  const n = key === "7d" ? 7 : 30;
  const to = loadedTo || today;
  let from = addDays(to, -(n - 1));
  if (openingDate && from < openingDate) from = openingDate;
  return { key: n === 7 ? "7d" : "30d", from, to, days: to >= from ? daysBetween(from, to) + 1 : 0 };
}

// The forecast: balance / rate per day of the basis (not rounded; shown to 2 decimals).
export function forecastBasis(key, { all, services = [], balance, loadedTo, today, openingDate }) {
  const { from, to, days, key: k } = basisWindow(key, { loadedTo, today, openingDate });
  const totalC = (all || []).filter(i => i.date >= from && i.date <= to).reduce((n, i) => n + cents(i.cost), 0)
    + activeServices(services, from, to).reduce((n, s) => n + cents(s.total), 0);
  const total = sar(totalC);
  const avg = days ? total / days : null;
  const daysLeft = avg > 0 ? Math.max(Number(balance) || 0, 0) / avg : null;
  const base = loadedTo || today;
  return { key: k, from, to, days, total, avg, daysLeft, runsOut: daysLeft == null ? null : addDays(base, Math.floor(daysLeft)) };
}

// Days left in today's month after today (21 Dec -> 10: 22..31 Dec; 31 Dec -> 0).
export function budgetDefaultDays(today) {
  const [y, m] = today.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - Number(today.slice(8, 10));
}
export const budgetDays = (v) => Math.min(MAX_BUDGET_DAYS, Math.max(0, Math.floor(Number(v) || 0)));

// The estimated budget: rate per day (the basis) x days, in total, per project and per card;
// plus the days already spent but not loaded yet (loaded-to+1 .. today, D3); recharge needed =
// budget + not loaded - balance, never below 0.
export function budgetModel({ all, services = [], resolver = projectResolver(), basis, days, balance, loadedTo, today, openingDate }) {
  const n = budgetDays(days);
  const fc = forecastBasis(basis, { all, services, balance, loadedTo, today, openingDate });
  const m = consumptionModel({ all, services, window: { key: fc.key, from: fc.from, to: fc.to, days: fc.days }, resolver });
  const line = (r) => ({ key: r.key, name: r.name, kind: r.kind, total: r.total, rate: r.avg, budget: r.avg * n });
  const rateAll = m.avg;
  const notLoadedDays = loadedTo && loadedTo < today ? daysBetween(loadedTo, today) : 0;
  const budget = rateAll * n;
  const notLoaded = rateAll * notLoadedDays;
  const bal = Number(balance) || 0;
  const recharge = Math.max(0, budget + notLoaded - bal);
  return {
    basis: fc, days: n, from: addDays(today, 1), to: n ? addDays(today, n) : today, model: m,
    projects: m.byProject.rows.map(line), notMapped: { ...line({ ...m.notMapped, key: "", name: "", kind: "none" }) },
    cards: m.byCard.rows.map(line), offCard: { ...line({ ...m.offCard, key: "", name: "", kind: "none" }) },
    rate: rateAll, budget, notLoadedDays, notLoaded, balance: bal, recharge, covered: recharge === 0,
    daysLeft: fc.daysLeft, runsOut: fc.runsOut,
  };
}

// The basis remembered in this browser.
const BASIS_KEY = "pw.forecastBasis";
export function savedBasis() {
  try { const v = localStorage.getItem(BASIS_KEY); return BASES.includes(v) ? v : DEFAULT_BASIS; } catch { return DEFAULT_BASIS; }
}
export function saveBasis(v) { try { localStorage.setItem(BASIS_KEY, v); } catch { /* private mode */ } }

// The window last chosen on the Consumption page.
const WINDOW_KEY = "pw.consumptionWindow";
export function savedWindow() {
  try {
    const v = JSON.parse(localStorage.getItem(WINDOW_KEY) || "null");
    return v && WINDOWS.includes(v.key) ? v : { key: DEFAULT_WINDOW };
  } catch { return { key: DEFAULT_WINDOW }; }
}
export function saveWindow(v) { try { localStorage.setItem(WINDOW_KEY, JSON.stringify(v)); } catch { /* private mode */ } }

