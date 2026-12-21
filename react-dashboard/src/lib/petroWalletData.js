// PetroApp Wallet pages: what the summary page and every detail page show, worked out in
// the browser from data the app can already read (no database change):
//   - the wallet's own statement and summary (066 functions),
//   - the PetroApp invoices (fuel_invoice_records),
//   - when each invoice became "Added" (fuel_invoice_status_history, 066).
// Everything below the loaders is a pure function, tested in petroWalletData.test.js.
import { sb } from "./supabase";
import { PROVIDER, periodSummary } from "./petroWallet";

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------
const PAGE = 1000; // PostgREST returns at most 1000 rows per request

// Every row of a query, 1000 at a time.  The first page also asks for the row count, then
// the other pages load together (one after another took ~11 s for 4,500 invoices).
// `query(opts)` builds the filtered, ordered query; opts go to .select().
async function fetchAll(query) {
  const first = await query({ count: "exact" }).range(0, PAGE - 1);
  if (first.error) return { error: first.error };
  const total = first.count ?? 0;
  const rest = [];
  for (let from = PAGE; from < total; from += PAGE) rest.push(query().range(from, from + PAGE - 1));
  const pages = await Promise.all(rest);
  const bad = pages.find(p => p.error);
  if (bad) return { error: bad.error };
  return { data: [first.data || [], ...pages.map(p => p.data || [])].flat() };
}

const INVOICE_COLUMNS = "id,entry_date,invoice_number,internal_number,fuel_type,cost,status,use_type,branch,card_type,nid,da_name,user_name,deduction_code,updated_at";

// Every PetroApp invoice, any date (advances and settlements look at all of them).
export const loadInvoices = () => fetchAll((opts) => sb.from("fuel_invoice_records").select(INVOICE_COLUMNS, opts)
  .eq("data_source", PROVIDER).order("id"));

// The moments invoices became "Added" (exact from the day 066 ran).
export const loadAddedHistory = () => fetchAll((opts) => sb.from("fuel_invoice_status_history").select("id,invoice_id,changed_at,old_status,new_status", opts)
  .eq("data_source", PROVIDER).eq("change", "update").eq("new_status", "Added").order("id"));

// The settlement dates set per deduction code (070), oldest first.  Before 070: empty, no error.
export async function loadSettlementDates() {
  const r = await fetchAll((opts) => sb.from("petroapp_settlement_dates")
    .select("id,deduction_code,code_key,settled_on,note,replaces,set_at,set_by_email", opts)
    .eq("provider", PROVIDER).order("id"));
  return r.error ? { data: [], error: r.error } : r;
}

// The settlement sheet (071): every PetroApp invoice with the columns of the workbook.
const SHEET_COLUMNS = "id,data_source,entry_date,invoice_number,internal_number,fuel_type,cost,amount,vat,status,use_type,branch,card_type,nid,da_name,user_name,deduction_code";
// Card / branch -> project.  074's dated periods when 074 is live; until then 066's one
// project per branch.  -> { periods } | { current } | { error }
const NOT_FOUND = new Set(["PGRST205", "42P01"]);
export async function loadProjectMapping() {
  const p = await sb.from("petroapp_branch_project_periods").select("branch_key,branch,project,valid_from,valid_to");
  if (!p.error) return { periods: p.data || [] };
  if (!NOT_FOUND.has(p.error.code)) return { error: p.error };
  const c = await sb.from("petroapp_branch_projects").select("branch_key,branch,project");
  return c.error ? { error: c.error } : { current: c.data || [] };
}

// The mapping screen (066): every Branch value seen on the invoices with its project, and
// the admin-only save (logged; an empty project unmaps the branch).
export const loadBranchMapping = () => sb.rpc("petroapp_branch_mapping", { p_provider: PROVIDER });
export const setBranchProject = (branch, project) => sb.rpc("petroapp_set_branch_project", { p_branch: branch ?? "", p_project: project ?? "" });

export const loadSettlementSheetInvoices = () => fetchAll((opts) => sb.from("fuel_invoice_records").select(SHEET_COLUMNS, opts)
  .eq("data_source", PROVIDER).order("id"));

// Which of these codes are already used: on any invoice (any provider) or in the settlement
// dates (070).  -> { data: Set of code keys } | { error }
export async function loadUsedCodes(codes) {
  const keys = [...new Set((codes || []).map(c => String(c ?? "").trim().toUpperCase()).filter(Boolean))];
  const typed = [...new Set([...keys, ...(codes || []).map(c => String(c ?? "").trim()).filter(Boolean)])];
  if (!keys.length) return { data: new Set() };
  const used = new Set();
  for (let i = 0; i < typed.length; i += 150) {
    const r = await sb.from("fuel_invoice_records").select("deduction_code").in("deduction_code", typed.slice(i, i + 150));
    if (r.error) return { error: r.error };
    for (const x of r.data || []) used.add(String(x.deduction_code).trim().toUpperCase());
  }
  for (let i = 0; i < keys.length; i += 150) {
    const r = await sb.from("petroapp_settlement_dates").select("code_key").in("code_key", keys.slice(i, i + 150));
    if (r.error) return { error: r.error };
    for (const x of r.data || []) used.add(x.code_key);
  }
  return { data: used };
}

// A deduction code as the database compares it: trimmed, upper case.
export const codeKey = (code) => String(code ?? "").trim().toUpperCase();

// code key -> the date in force (the newest row), with who set it and how many rows it has.
export function currentSettlementDates(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const k = r.code_key || codeKey(r.deduction_code);
    const prev = m.get(k);
    if (!prev || Number(r.id) > Number(prev.id)) m.set(k, { id: r.id, date: String(r.settled_on).slice(0, 10), note: r.note || "", by: r.set_by_email || "", at: r.set_at, rows: (prev?.rows || 0) + 1 });
    else prev.rows += 1;
  }
  return m;
}

// The end of the half-month a date falls in: the 15th, or the last day of the month.
export function halfMonthEnd(d) {
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  if (day <= 15) return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-15`;
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

// Wallet entries (opening balance, recharges, adjustments), oldest first.  All columns, so
// opening_correction (069) is read where it exists.
export const loadEntries = () => fetchAll((opts) => sb.from("petroapp_wallet_entries")
  .select("*", opts)
  .eq("provider", PROVIDER).order("entry_date").order("created_at").order("id"));

// The edit history of the entries (069), oldest first.  Before 069: empty, no error.
export async function loadEntryHistory() {
  const r = await fetchAll((opts) => sb.from("petroapp_wallet_entry_history")
    .select("id,entry_id,changed_at,changed_by_email,field,old_value,new_value,reason", opts)
    .eq("provider", PROVIDER).order("changed_at").order("id"));
  return r.error ? { data: [], error: r.error } : r;
}

// entry id -> its history rows
export function historyByEntry(history) {
  const m = new Map();
  for (const h of history || []) {
    if (!m.has(h.entry_id)) m.set(h.entry_id, []);
    m.get(h.entry_id).push(h);
  }
  return m;
}

// The fields of a recharge the edit dialog can change, as the database will store them.
export const RECHARGE_FIELDS = ["amount", "entry_date", "request_number", "payment_reference", "method"];
const tidy = (v) => String(v ?? "").trim();
// Only the fields the form really changes (amounts compared to the cent, text trimmed).
// form: { amount (number or null), entry_date, request_number, payment_reference, method }
export function rechargeChanges(entry, form) {
  const out = {};
  if (form.amount != null && Math.round(Number(form.amount) * 100) !== Math.round(Number(entry.amount) * 100)) out.amount = Number(form.amount);
  if (form.entry_date && form.entry_date !== entry.entry_date) out.entry_date = form.entry_date;
  for (const k of ["request_number", "payment_reference", "method"]) {
    if (tidy(form[k]) !== tidy(entry[k])) out[k] = tidy(form[k]);
  }
  return out;
}

// Reconciliation checks that a recharge dated on either day affects (on or after the earlier one).
export function checksAfter(checks, ...dates) {
  const from = dates.filter(Boolean).sort()[0];
  const list = (checks || []).filter(c => from && c.checked_on >= from).sort((a, b) => (a.checked_on < b.checked_on ? -1 : 1));
  return { count: list.length, first: list[0]?.checked_on || null };
}

// Service invoices (068) with their lines and voids, voided ones included (marked).
export async function loadServices() {
  const [inv, lines, voids, oil] = await Promise.all([
    fetchAll((opts) => sb.from("petroapp_service_invoices").select("*", opts).eq("provider", PROVIDER).order("invoice_date").order("id")),
    fetchAll((opts) => sb.from("petroapp_service_invoice_lines").select("invoice_id,line_no,description,quantity,before_vat,vat,total", opts).order("invoice_id").order("line_no")),
    fetchAll((opts) => sb.from("petroapp_service_invoice_voids").select("invoice_id,reason,created_by_email,created_at", opts).order("invoice_id")),
    fetchAll((opts) => sb.from("oil_changes").select("id,service_invoice_id,change_date,change_odo,next_odo", opts).not("service_invoice_id", "is", null).order("id")),
  ]);
  const error = inv.error || lines.error || voids.error || oil.error;
  if (error) return { error };
  return { data: prepareServices(inv.data, lines.data, voids.data, oil.data) };
}

// One service invoice with everything the pages need.
export function prepareServices(rows, lines = [], voids = [], oil = []) {
  const linesOf = groupBy(lines || [], l => l.invoice_id);
  const voidOf = new Map((voids || []).map(v => [v.invoice_id, v]));
  const oilOf = new Map((oil || []).map(o => [o.service_invoice_id, o]));
  return (rows || []).map(r => {
    const v = voidOf.get(r.id);
    return {
      id: r.id, date: String(r.invoice_date).slice(0, 10), receipt: r.receipt_number, plate: r.vehicle_plate,
      odometer: r.odometer == null ? null : Number(r.odometer), providerName: clean(r.provider_name), city: clean(r.provider_city),
      type: r.service_type, project: r.project, card: clean(r.card), subtotal: Number(r.subtotal), vat: Number(r.vat), total: Number(r.total),
      pdfPath: r.pdf_path || null, note: clean(r.note), source: r.source, by: r.created_by_email, createdAt: r.created_at,
      voided: !!v, voidReason: v?.reason || null, voidBy: v?.created_by_email || null,
      lines: (linesOf.get(r.id) || []).map(l => ({ ...l, quantity: Number(l.quantity), before_vat: Number(l.before_vat), vat: Number(l.vat), total: Number(l.total) })),
      oilChange: oilOf.get(r.id) || null,
    };
  });
}

// Service invoices that count (not voided) in from..to: totals, by project and by card.
export function servicesView(list, from, to) {
  const active = (list || []).filter(s => !s.voided && s.date >= from && s.date <= to);
  const by = (keyOf) => [...groupBy(active, keyOf)].map(([key, l]) => ({ key, count: l.length, total: sumOf(l, (s) => s.total) }))
    .sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)));
  return {
    list: active.slice().sort((a, b) => b.date.localeCompare(a.date) || String(b.receipt).localeCompare(String(a.receipt))),
    voided: (list || []).filter(s => s.voided && s.date >= from && s.date <= to),
    count: active.length, total: sumOf(active, (s) => s.total), subtotal: sumOf(active, (s) => s.subtotal), vat: sumOf(active, (s) => s.vat),
    oilChange: sumOf(active.filter(s => s.type === "oil_change"), (s) => s.total), other: sumOf(active.filter(s => s.type !== "oil_change"), (s) => s.total),
    projects: by(s => s.project), cards: by(s => s.card || ""),
  };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, "0");
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export function addDays(s, n) {
  const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
export const halfStart = (day) => (Number(day.slice(8, 10)) <= 15 ? `${day.slice(0, 8)}01` : `${day.slice(0, 8)}16`);

export const PRESETS = ["cur-half", "prev-half", "cur-month", "prev-month", "custom"];

// The date range of a preset, from today (Riyadh).  Custom: from/to as given (sorted).
export function presetRange(preset, today, custom = {}) {
  const y = Number(today.slice(0, 4)); const m = Number(today.slice(5, 7)); const d = Number(today.slice(8, 10));
  const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1;
  switch (preset) {
    case "prev-half": return d <= 15 ? { from: iso(py, pm, 16), to: iso(py, pm, lastDay(py, pm)) } : { from: iso(y, m, 1), to: iso(y, m, 15) };
    case "cur-month": return { from: iso(y, m, 1), to: iso(y, m, lastDay(y, m)) };
    case "prev-month": return { from: iso(py, pm, 1), to: iso(py, pm, lastDay(py, pm)) };
    case "custom": {
      const f = custom.from || today; const tt = custom.to || today;
      return f <= tt ? { from: f, to: tt } : { from: tt, to: f };
    }
    default: return d <= 15 ? { from: iso(y, m, 1), to: iso(y, m, 15) } : { from: iso(y, m, 16), to: iso(y, m, lastDay(y, m)) };
  }
}

// The wallet only counts invoices from its opening date: the range is cut to start there.
export function walletRange(range, openingDate) {
  if (!openingDate || range.from >= openingDate) return { ...range, cut: false };
  return { from: openingDate > range.to ? range.to : openingDate, to: range.to, cut: true, asked: range.from };
}

// ---------------------------------------------------------------------------
// Classifying an invoice
// ---------------------------------------------------------------------------
export const normBranch = (b) => String(b ?? "").trim().replace(/\s+/g, " ");
const OTHER_BRANCHES = new Set(["", "supervisor", "management", "g b e-2"]);

// card: GBE-CRD-<number>; other: Supervisor, Management, G B E-2, empty; project: anything else.
export function branchClass(branch) {
  const b = normBranch(branch);
  if (/^GBE-CRD-\d+$/i.test(b)) return "card";
  if (OTHER_BRANCHES.has(b.toLowerCase())) return "other";
  return "project";
}
// Same spelling for the same value ("gbe-crd-4 " and "GBE-CRD-4" are one card).
export const branchLabel = (branch) => (branchClass(branch) === "card" ? normBranch(branch).toUpperCase() : normBranch(branch));

// Who pays, from the Status (as in 066):
//   Not Required -> company; Added -> settled; Being Processed -> outstanding;
//   empty: DA Use without NID -> waiting (for the supervisor); SUP Use -> outstanding; else unclassified.
export function invoiceKind(status, useType, nid) {
  const s = String(status ?? "").trim(); const u = String(useType ?? "").trim(); const n = String(nid ?? "").trim();
  if (s === "Not Required") return "company";
  if (s === "Added") return "settled";
  if (s === "Being Processed") return "outstanding";
  if (s === "") {
    if (u === "DA Use" && !n) return "waiting";
    if (u === "SUP Use") return "outstanding";
  }
  return "unclassified";
}
export const isAdvance = (kind) => kind === "settled" || kind === "outstanding" || kind === "waiting";
export const isOpen = (kind) => kind === "outstanding" || kind === "waiting";

// A short, stable id for a person, for links: never the NID itself.
export function shortHash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const riyadhDate = (ts) => (ts ? new Date(new Date(ts).getTime() + 3 * 3600000).toISOString().slice(0, 10) : null);
const clean = (v) => { const s = String(v ?? "").trim(); return s === "" ? null : s; };
const money = (n) => Math.round(n * 100) / 100 || 0; // never -0
// Sums are kept in thousandths (whole numbers): adding 1,000+ decimal amounts drifts, and a few
// PetroApp costs have 3 decimals (29.866), which whole halalas would round one by one.
const cents = (v) => Math.round(Number(v || 0) * 1000);
export const sumOf = (list, get = (i) => i.cost) => list.reduce((n, x) => n + cents(get(x)), 0) / 1000 || 0;

// One invoice row with everything the pages need.  The settlement date of a settled invoice
// ("Added"), first that applies:
//   1. "set":      the date an admin set for its deduction code (070);
//   2. "status":   the last time it became Added (status history, from the day 066 ran);
//   3. "estimate": the end of the half-month (15th or month-end) of the latest settled
//                  invoice under its code (its own date when it has no code), estimated: true.
// A set date before the invoice itself keeps the invoice's date and flags settledLate.
export function prepareInvoices(rows, history = [], dates = []) {
  const settledAt = new Map();
  for (const h of history || []) {
    if (h.old_status === "Added") continue;
    const prev = settledAt.get(h.invoice_id);
    if (!prev || h.changed_at > prev) settledAt.set(h.invoice_id, h.changed_at);
  }
  const setDates = dates instanceof Map ? dates : currentSettlementDates(dates);
  const list = (rows || []).map(prepareInvoice);
  const latest = new Map();   // code key -> latest settled invoice date
  for (const i of list) {
    if (i.kind !== "settled" || !i.code) continue;
    const k = codeKey(i.code);
    if (!latest.has(k) || i.date > latest.get(k)) latest.set(k, i.date);
  }
  for (const i of list) {
    if (i.kind !== "settled") continue;
    const k = i.code ? codeKey(i.code) : "";
    const set = k ? setDates.get(k) : null;
    const exact = riyadhDate(settledAt.get(i.id));
    if (set) {
      i.settledOn = notBefore(set.date, i.date); i.dateSource = "set"; i.settledLate = set.date < i.date;
    } else if (exact) {
      i.settledOn = notBefore(exact, i.date); i.dateSource = "status";
    } else {
      i.settledOn = halfMonthEnd(k ? latest.get(k) : i.date); i.dateSource = "estimate"; i.estimated = true;
    }
  }
  return list;
}

function prepareInvoice(r) {
  const branch = branchLabel(r.branch);
  const cls = branchClass(r.branch);
  const nid = clean(r.nid);
  const useType = clean(r.use_type);
  const cardType = clean(r.card_type);
  const kind = invoiceKind(r.status, useType, nid);
  const card = cls === "card" ? branch : cardType;
  const personKey = nid ? `nid:${nid}` : `card:${card || "?"}`;
  const name = clean(r.da_name);
  return {
    id: r.id, date: String(r.entry_date).slice(0, 10), invoiceNumber: clean(r.invoice_number) || clean(r.internal_number),
    fuelType: clean(r.fuel_type), cost: r.cost == null ? 0 : Number(r.cost), noCost: r.cost == null,
    status: clean(r.status), useType, branch, cls, cardType, card, nid, nidLast4: nid ? nid.slice(-4) : null,
    name: name && name !== "N/A" ? name : null, userName: clean(r.user_name), code: clean(r.deduction_code), kind,
    personKey, person: shortHash(personKey),
    settledOn: null, dateSource: null, estimated: false, settledLate: false,   // filled in by prepareInvoices
  };
}

// A settlement is never before the invoice itself (an edit date can be older than a re-dated invoice).
const notBefore = (d, min) => (d && d < min ? min : d);

export const inRange = (list, from, to) => list.filter(i => i.date >= from && i.date <= to);

function sums(list) {
  let total = 0; let company = 0; let advances = 0; let open = 0; let settled = 0; let unclassified = 0;
  for (const i of list) {
    const c = cents(i.cost);
    total += c;
    if (i.kind === "company") company += c;
    else if (i.kind === "unclassified") unclassified += c;
    else { advances += c; if (i.kind === "settled") settled += c; else open += c; }
  }
  const sar = (n) => n / 1000 || 0;
  return { count: list.length, total: sar(total), company: sar(company), advances: sar(advances), open: sar(open), settled: sar(settled), unclassified: sar(unclassified) };
}

const groupBy = (list, keyOf) => {
  const m = new Map();
  for (const i of list) { const k = keyOf(i); if (!m.has(k)) m.set(k, []); m.get(k).push(i); }
  return m;
};

// ---------------------------------------------------------------------------
// Cost page: projects, cards, other — together they are every invoice in the range.
// ---------------------------------------------------------------------------
export function costView(list) {
  const projects = [...groupBy(list.filter(i => i.cls === "project"), i => i.branch)]
    .map(([branch, l]) => ({ branch, ...sums(l) })).sort((a, b) => b.total - a.total || a.branch.localeCompare(b.branch));
  const cards = [...groupBy(list.filter(i => i.cls === "card"), i => i.branch)].map(([card, l]) => {
    const s = sums(l);
    const by = (u) => sumOf(l.filter(i => i.useType === u));
    const sup = by("SUP Use"); const da = by("DA Use");
    const otherUse = sumOf(l.filter(i => i.useType !== "SUP Use" && i.useType !== "DA Use"));
    return { card, ...s, sup, da, otherUse };
  }).sort((a, b) => cardNumber(a.card) - cardNumber(b.card));
  const otherList = list.filter(i => i.cls === "other");
  const other = { ...sums(otherList), branches: [...groupBy(otherList, i => i.branch)].map(([branch, l]) => ({ branch, ...sums(l) })).sort((a, b) => b.total - a.total) };
  const projectTotals = sums(list.filter(i => i.cls === "project"));
  const cardTotals = { ...sums(list.filter(i => i.cls === "card")), sup: sumOf(cards, (c) => c.sup), da: sumOf(cards, (c) => c.da), otherUse: sumOf(cards, (c) => c.otherUse) };
  return { projects, projectTotals, cards, cardTotals, other, grand: sums(list) };
}
const cardNumber = (c) => Number(String(c).replace(/\D+/g, "")) || 0;

// Projects and cards on ONE table: one row per branch (projects by fuel total, cards by
// number, then other), with fuel split by who pays and by every use type in the range, and
// the service invoices by their project.  Cost to company = company cost + services.
// Branches are matched without case, like Excel's SUMIFS.  services: servicesView().list.
const GROUP_ORDER = { project: 0, card: 1, other: 2 };
export function costTable(list, services = []) {
  const rows = new Map();
  const rowOf = (branch, cls) => {
    const k = String(branch || "").toLowerCase();
    if (!rows.has(k)) rows.set(k, { key: k, group: cls, branch: branch || "", inv: [], svc: [] });
    return rows.get(k);
  };
  for (const i of list) rowOf(i.branch, i.cls).inv.push(i);
  for (const s of services) rowOf(branchLabel(s.project), branchClass(s.project)).svc.push(s);
  const useTotals = new Map();
  for (const i of list) {
    const u = i.useType || "";
    const t = useTotals.get(u) || { useType: u, total: 0, inProjects: 0 };
    t.total += cents(i.cost); if (i.cls === "project") t.inProjects += cents(i.cost);
    useTotals.set(u, t);
  }
  // use types mostly fuelled by projects first, then the cards' (SUP Use, DA Use); bigger first
  const useTypes = [...useTotals.values()].sort((a, b) => (b.inProjects * 2 > b.total) - (a.inProjects * 2 > a.total) || b.total - a.total || a.useType.localeCompare(b.useType))
    .map(u => u.useType);
  const out = [...rows.values()].map(r => {
    const s = sums(r.inv);
    const uses = {};
    for (const u of useTypes) uses[u] = sumOf(r.inv.filter(i => (i.useType || "") === u));
    const servicesTotal = sumOf(r.svc, (x) => x.total);
    return { key: r.key, group: r.group, branch: r.branch, count: s.count, total: s.total, company: s.company, advances: s.advances, unclassified: s.unclassified,
      uses, services: servicesTotal, serviceCount: r.svc.length, costToCompany: (cents(s.company) + cents(servicesTotal)) / 1000 };
  }).sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group]
    || (a.group === "card" ? cardNumber(a.branch) - cardNumber(b.branch) : b.total - a.total || b.costToCompany - a.costToCompany)
    || a.branch.localeCompare(b.branch));
  const add = (l) => {
    const t = { count: l.reduce((n, r) => n + r.count, 0), uses: {} };
    for (const k of ["total", "company", "advances", "unclassified", "services", "costToCompany"]) t[k] = sumOf(l, (r) => r[k]);
    for (const u of useTypes) t.uses[u] = sumOf(l, (r) => r.uses[u]);
    return t;
  };
  const total = add(out);
  for (const r of out) r.share = total.costToCompany ? r.costToCompany / total.costToCompany : 0;
  const groups = ["project", "card", "other"].map(g => ({ group: g, ...add(out.filter(r => r.group === g)) })).filter(g => out.some(r => r.group === g.group));
  for (const g of groups) g.share = total.costToCompany ? g.costToCompany / total.costToCompany : 0;
  const ok = {
    company: cents(total.company) + cents(total.advances) + cents(total.unclassified) === cents(total.total),
    uses: useTypes.reduce((n, u) => n + cents(total.uses[u]), 0) === cents(total.total),
  };
  return { rows: out, useTypes, groups, total, ok };
}

// One card, per person: the supervisor (SUP Use), each driver (DA Use, by NID), one row
// for DA Use with no NID yet (waiting for the supervisor), and one row per other use type.
const ORDER = { person: 0, noNid: 1, use: 2 };
export function cardPeople(list, card) {
  const mine = list.filter(i => i.cls === "card" && i.branch === card);
  const rowKey = (i) => (i.useType === "DA Use" && !i.nid ? "w:" : i.useType === "SUP Use" || i.useType === "DA Use" ? `p:${i.personKey}` : `u:${i.useType || ""}`);
  return [...groupBy(mine, rowKey)].map(([k, l]) => {
    const s = sums(l);
    const first = l[0];
    if (k.startsWith("u:")) return { key: k, type: "use", useType: first.useType, ...s };
    if (k === "w:") return { key: k, type: "noNid", ...s };
    const role = l.some(i => i.useType === "SUP Use") ? "supervisor" : "driver";
    return { key: k, type: "person", role, person: first.person, name: l.find(i => i.nid && i.name)?.name || null,
      nidLast4: first.nidLast4, consumed: s.total, ...s };
  }).sort((a, b) => (ORDER[a.type] - ORDER[b.type]) || (a.role === b.role ? 0 : a.role === "supervisor" ? -1 : 1) || b.total - a.total);
}

// ---------------------------------------------------------------------------
// Advances: one row per person with an advance not settled yet (any date).
// Overdue: dated before the current half-month (1–15 / 16–end).
// ---------------------------------------------------------------------------
export function advancesView(all, today, { card = null, useType = null } = {}) {
  const cur = halfStart(today);
  const lastSettled = new Map();
  for (const i of all) {
    if (i.kind !== "settled" || !i.settledOn) continue;
    const prev = lastSettled.get(i.personKey);
    if (!prev || i.settledOn > prev.date) lastSettled.set(i.personKey, { date: i.settledOn, estimated: i.estimated });
  }
  const openAll = all.filter(i => isOpen(i.kind));
  const cards = [...new Set(openAll.map(i => i.card || ""))].sort((a, b) => cardNumber(a) - cardNumber(b) || a.localeCompare(b));
  const useTypes = [...groupBy(openAll, i => i.useType || "")].map(([u, l]) => ({ useType: u, sar: sumOf(l) }))
    .sort((a, b) => b.sar - a.sar);
  const open = openAll.filter(i => (card == null || (i.card || "") === card) && (useType == null || (i.useType || "") === useType));
  const people = [...groupBy(open, i => i.personKey)].map(([key, l]) => {
    const overdueList = l.filter(i => i.date < cur);
    const oldest = l.reduce((m, i) => (i.date < m ? i.date : m), l[0].date);
    const cardsOf = [...groupBy(l, i => i.card || "")].sort((a, b) => b[1].length - a[1].length);
    return {
      key, person: l[0].person, name: l.find(i => i.nid && i.name)?.name || null, nidLast4: l[0].nidLast4, cardOnly: !l[0].nid,
      card: cardsOf[0][0], count: l.length, open: sumOf(l),
      overdue: sumOf(overdueList), oldestDays: daysBetween(oldest, today),
      waiting: l.filter(i => i.kind === "waiting").length, lastSettled: lastSettled.get(key) || null,
    };
  }).sort((a, b) => b.overdue - a.overdue || b.open - a.open);
  const months = [...groupBy(open, i => i.date.slice(0, 7))].map(([month, l]) => ({
    month, count: l.length, people: new Set(l.map(i => i.personKey)).size, sar: sumOf(l),
    oldestDays: daysBetween(l.reduce((m, i) => (i.date < m ? i.date : m), l[0].date), today),
  })).sort((a, b) => a.month.localeCompare(b.month));
  const total = { open: sumOf(open), overdue: sumOf(people, (p) => p.overdue),
    people: people.length, overduePeople: people.filter(p => p.overdue > 0).length, count: open.length, waiting: open.filter(i => i.kind === "waiting").length };
  return { people, months, total, cards, useTypes, periodStart: cur };
}

// A person's advances, any date, newest first, with their totals.
export function personView(all, person) {
  const list = all.filter(i => i.person === person && isAdvance(i.kind)).sort((a, b) => b.date.localeCompare(a.date) || String(b.invoiceNumber).localeCompare(String(a.invoiceNumber)));
  if (!list.length) return null;
  const s = sums(list);
  return { list, name: list.find(i => i.nid && i.name)?.name || null, nidLast4: list[0].nidLast4, cardOnly: !list[0].nid, card: list[0].card,
    consumed: s.total, open: s.open, settled: s.settled, count: s.count };
}

// ---------------------------------------------------------------------------
// Settlements: per deduction code.  A settlement with a known date (set or from the status
// history) belongs to the period of that date; an estimated one to the period of its
// invoices ("settled before tracking", never in the period's Advances Settled).
// ---------------------------------------------------------------------------
const settledIn = (i, from, to) => i.kind === "settled" && (i.estimated ? i.date >= from && i.date <= to : !!i.settledOn && i.settledOn >= from && i.settledOn <= to);
export function settlementsView(all, from, to) {
  const done = all.filter(i => settledIn(i, from, to));
  const rows = [...groupBy(done, i => i.code || "")].map(([code, l]) => {
    const dates = l.map(i => i.date).sort();
    const people = [...groupBy(l, i => i.personKey)].sort((a, b) => b[1].length - a[1].length);
    const p = people[0][1].find(i => i.nid && i.name) || people[0][1][0];
    return {
      code, date: l.reduce((m, i) => (i.settledOn > m ? i.settledOn : m), l[0].settledOn), estimated: l.some(i => i.estimated),
      source: l.some(i => i.estimated) ? "estimate" : l.every(i => i.dateSource === "set") ? "set" : "status",
      people: people.length, count: l.length, total: sumOf(l), first: dates[0], last: dates[dates.length - 1],
      person: { name: p.name, nid: p.nid, nidLast4: p.nidLast4, card: p.card, cardOnly: !p.nid, useType: p.useType },
      cards: [...new Set(l.map(i => i.card).filter(Boolean))], invoices: l,
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code, "en", { numeric: true }));
  return { rows, total: sumOf(rows, (r) => r.total), count: done.length };
}
export const codeInvoices = (all, code) => all.filter(i => i.kind === "settled" && (i.code || "") === code)
  .sort((a, b) => b.date.localeCompare(a.date));

// ---------------------------------------------------------------------------
// Recharges and the daily statement, from the wallet's entries and statement.
// ---------------------------------------------------------------------------
export function rechargesView(entries, from, to) {
  const opening = (entries || []).find(e => e.entry_type === "opening_balance") || null;
  // adjustments that correct the opening balance (069) count with it on the opening card
  const corrections = (entries || []).filter(e => e.entry_type === "adjustment" && e.opening_correction);
  const correction = cents(sumOf(corrections, (e) => Number(e.amount))) / 1000;
  const list = (entries || []).filter(e => e.entry_type === "recharge" && e.entry_date >= from && e.entry_date <= to)
    .map(e => ({ ...e, amount: Number(e.amount) })).sort((a, b) => a.entry_date.localeCompare(b.entry_date) || String(a.created_at).localeCompare(String(b.created_at)));
  const months = [...groupBy(list, e => e.entry_date.slice(0, 7))].map(([month, l]) => ({ month, rows: l, total: sumOf(l, (e) => e.amount) }));
  const adjustments = (entries || []).filter(e => e.entry_type === "adjustment" && e.entry_date >= from && e.entry_date <= to).map(e => ({ ...e, amount: Number(e.amount) }));
  return { opening: opening && { amount: Number(opening.amount), date: opening.entry_date, correction, corrections: corrections.length,
      total: (cents(opening.amount) + cents(correction)) / 1000 }, months, list,
    total: sumOf(list, (e) => e.amount), count: list.length, adjustments, adjustmentsTotal: sumOf(adjustments, (e) => e.amount) };
}

// One row per day from..to (up to lastDay): opening, recharges (+ adjustments), spent, closing.
export function dailyStatement(statement, from, to, lastDayShown) {
  const rows = (statement || []).slice().sort((a, b) => (a.row_date < b.row_date ? -1 : a.row_date > b.row_date ? 1 : 0));
  const end = lastDayShown && lastDayShown < to ? lastDayShown : to;
  const out = [];
  let i = 0; let balance = null;
  while (i < rows.length && rows[i].row_date < from) { balance = Number(rows[i].running_balance); i++; }
  for (let d = from; d <= end; d = addDays(d, 1)) {
    const day = { date: d, opening: balance ?? 0, recharges: 0, adjustments: 0, spent: 0, fuel: 0, services: 0, invoices: 0, serviceCount: 0, started: balance != null };
    while (i < rows.length && rows[i].row_date === d) {
      const r = rows[i]; const inn = cents(r.money_in); const outv = cents(r.money_out);
      if (r.row_kind === "opening_balance") { day.opening = cents(day.opening) / 1000 + (inn - outv) / 1000; day.started = true; }
      else if (r.row_kind === "recharge") day.recharges += inn;
      else if (r.row_kind === "adjustment") day.adjustments += inn - outv;
      else if (r.row_kind === "invoices") { day.fuel += outv; day.invoices += Number(r.invoice_count || 0); }
      else if (r.row_kind === "services") { day.services += outv; day.serviceCount += 1; }
      balance = Number(r.running_balance); i++;
    }
    if (!day.started) continue; // before the opening balance
    // money sums in thousandths (service invoices have 3 decimals); shown amounts keep them
    for (const k of ["recharges", "adjustments", "fuel", "services"]) day[k] = day[k] / 1000;
    day.spent = (cents(day.fuel) + cents(day.services)) / 1000;
    day.opening = cents(day.opening) / 1000;
    day.closing = (cents(day.opening) + cents(day.recharges) + cents(day.adjustments) - cents(day.spent)) / 1000;
    out.push(day);
  }
  return out;
}

// What needs a look, most important first.
export function attentionItems({ lastCheck, advances, all }) {
  const items = [];
  const diff = lastCheck ? Number(lastCheck.difference) : 0;
  if (lastCheck && diff !== 0) items.push({ key: "recon", tone: "bad", to: "checks", amount: Math.abs(diff), date: lastCheck.checked_on });
  if (advances.total.overdue > 0) items.push({ key: "overdue", tone: "bad", to: "advances?show=overdue", amount: advances.total.overdue, n: advances.total.overduePeople });
  if (advances.total.waiting > 0) items.push({ key: "waiting", tone: "warn", to: "advances?use=DA%20Use", n: advances.total.waiting });
  const noCost = all.filter(i => i.noCost).length;
  if (noCost) items.push({ key: "noCost", tone: "warn", to: "/fuel-invoice/invoices", n: noCost });
  const noCode = all.filter(i => i.kind === "settled" && !i.code);
  if (noCode.length) items.push({ key: "noCode", tone: "warn", to: "/fuel-invoice/invoices", n: noCode.length, amount: sumOf(noCode) });
  const late = all.filter(i => i.settledLate);
  if (late.length) items.push({ key: "settledLate", tone: "warn", to: "settlements", n: late.length, codes: new Set(late.map(i => codeKey(i.code))).size });
  const codeNotAdded = all.filter(i => i.code && i.kind !== "settled");
  if (codeNotAdded.length) items.push({ key: "codeNotAdded", tone: "warn", to: "/fuel-invoice/invoices", n: codeNotAdded.length, amount: sumOf(codeNotAdded) });
  const unclass = all.filter(i => i.kind === "unclassified");
  if (unclass.length) items.push({ key: "unclassified", tone: "warn", to: "/fuel-invoice/invoices", n: unclass.length, amount: sumOf(unclass) });
  return items;
}

// ---------------------------------------------------------------------------
// Accounting statement.  Only "Not Required" is company cost; every advance (Being
// Processed, waiting, SUP Use, Added) is a receivable from the day it was fuelled until
// the day it was settled.  A settlement whose date is only estimated (none set, none in the
// status history) is never open on any day: it counts in Issued and in "settled before
// tracking" of the period of its invoice, so it never moves the advances balance.  Once a
// real date is set it is open until that date and settled in that date's period.
// ---------------------------------------------------------------------------
const openOn = (i, d) => isAdvance(i.kind) && !i.estimated && i.date <= d && !(i.settledOn && i.settledOn <= d);
// What was owed at the end of day d.
export const advancesOpenOn = (all, d) => sumOf(all.filter(i => openOn(i, d)));
const sameCents = (a, b) => cents(a) === cents(b);
// The wallet's balance at the end of day d, as the statement keeps it (null: before the opening).
function statementBalanceOn(statement, d) {
  let bal = null; let last = "";
  for (const r of statement || []) if (r.row_date <= d && r.row_date >= last) { bal = Number(r.running_balance); last = r.row_date; }
  return bal;
}

// Settled in from..to, split: tracked (a known date in the range) and before tracking started
// (date estimated; by the invoice's own date).
export function settledInRange(all, from, to) {
  const done = all.filter(i => settledIn(i, from, to));
  return { tracked: done.filter(i => !i.estimated), before: done.filter(i => i.estimated) };
}

// The three equations, each with ok when it closes.
export function accountingView({ all, statement, from, to, loadedTo }) {
  const ps = periodSummary(statement, from, to, loadedTo);
  const list = inRange(all, from, to);
  const company = sumOf(list.filter(i => i.kind === "company"));
  const issued = sumOf(list.filter(i => isAdvance(i.kind)));
  const unclassified = sumOf(list.filter(i => i.kind === "unclassified"));
  const { tracked, before } = settledInRange(all, from, to);
  const settled = sumOf(tracked); const settledBefore = sumOf(before);
  const start = advancesOpenOn(all, addDays(from, -1)); const end = advancesOpenOn(all, to);
  const recharges = money(ps.recharged + ps.adjustments);
  const walletClosing = statementBalanceOn(statement, to) ?? 0;
  const calcClosing = (cents(ps.opening) + cents(recharges) - cents(ps.spent)) / 1000;
  // Total Spent = fuel (company cost + advances) + service invoices (068, always company cost)
  const companyPlusAdv = (cents(company) + cents(issued) + cents(ps.services)) / 1000;
  const calcEnd = (cents(start) + cents(issued) - cents(settled) - cents(settledBefore)) / 1000;
  return {
    ps, list,
    wallet: { opening: ps.opening, recharges, adjustments: ps.adjustments, spent: ps.spent, fuel: ps.fuel, services: ps.services, closing: walletClosing, calc: calcClosing, ok: sameCents(calcClosing, walletClosing) },
    spent: { total: ps.spent, fuel: ps.fuel, services: ps.services, serviceCount: ps.serviceCount, company, issued, unclassified, invoices: sumOf(list), sum: companyPlusAdv, ok: sameCents(ps.spent, companyPlusAdv) },
    advances: { start, issued, settled, settledBefore, end, calc: calcEnd, ok: sameCents(calcEnd, end),
      settledCount: tracked.length, beforeCount: before.length },
    tracked, before,
  };
}

// Every movement as a row, oldest first, with the wallet's running balance and what is
// owed in advances.  Debit/credit: the wallet's, except settlement rows (Advances Receivable).
// "settledBefore": settled before tracking started (estimated date), its own type and total,
// on the invoice's own date (right after it, so the advances balance does not move).
const LEDGER_ORDER = { opening: 0, recharge: 1, adjustment: 1, company: 2, advance: 2, unclassified: 2, service: 2, settled: 3, settledBefore: 3 };
const isSettlement = (r) => r.type === "settled" || r.type === "settledBefore";
export function walletLedger({ all, statement, from, to, opening, advancesStart }) {
  const rows = [];
  for (const r of statement || []) {
    if (r.row_date < from || r.row_date > to) continue;
    if (r.row_kind === "services") { // a service invoice (068): ref = receipt, payment_reference = plate
      rows.push({ key: `v${r.entry_id}`, date: r.row_date, type: "service", ref: r.request_number || "", plate: r.payment_reference || "",
        serviceType: r.method, provider: r.note, credit: Number(r.money_out || 0) || null, debit: null });
      continue;
    }
    if (r.row_kind !== "recharge" && r.row_kind !== "adjustment") continue;
    const amt = (cents(r.money_in) - cents(r.money_out)) / 1000;
    rows.push({ key: `e${r.entry_id}`, date: r.row_date, type: r.row_kind, ref: r.request_number || r.payment_reference || r.note || "",
      debit: amt > 0 ? amt : null, credit: amt < 0 ? -amt : null });
  }
  for (const i of inRange(all, from, to)) {
    rows.push({ key: `i${i.id}`, date: i.date, type: i.kind === "company" ? "company" : i.kind === "unclassified" ? "unclassified" : "advance",
      ref: i.invoiceNumber || "", inv: i, credit: i.cost || null, debit: null });
  }
  const done = settledInRange(all, from, to);
  for (const [type, list] of [["settled", done.tracked], ["settledBefore", done.before]]) for (const i of list) {
    rows.push({ key: `s${i.id}`, date: type === "settledBefore" ? i.date : i.settledOn, type, ref: i.invoiceNumber || "", code: i.code, inv: i, credit: i.cost || null, debit: null });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || LEDGER_ORDER[a.type] - LEDGER_ORDER[b.type] || String(a.ref).localeCompare(String(b.ref)));
  let bal = cents(opening); let adv = cents(advancesStart);
  const out = [{ key: "opening", date: from, type: "opening", ref: "", debit: null, credit: null, balance: bal / 1000, advances: adv / 1000 }];
  for (const r of rows) {
    if (isSettlement(r)) adv -= cents(r.credit);
    else {
      bal += cents(r.debit) - cents(r.credit);
      if (r.type === "advance") adv += cents(r.credit);
    }
    out.push({ ...r, balance: bal / 1000, advances: adv / 1000 });
  }
  const wallet = out.filter(r => !isSettlement(r));
  return { rows: out, debit: sumOf(wallet, (r) => r.debit), credit: sumOf(wallet, (r) => r.credit), settled: sumOf(out.filter(r => r.type === "settled"), (r) => r.credit),
    settledBefore: sumOf(out.filter(r => r.type === "settledBefore"), (r) => r.credit),
    closing: bal / 1000, advancesEnd: adv / 1000 };
}

// Company cost (Not Required only) per project, per card (SUP Use / DA Use / other) and
// the other branches; per day and per active driver (an NID that fuelled in the range).
export function companyCostView(list, days) {
  const comp = list.filter(i => i.kind === "company");
  const projects = [...groupBy(comp.filter(i => i.cls === "project"), i => i.branch)]
    .map(([branch, l]) => ({ branch, count: l.length, total: sumOf(l) })).sort((a, b) => b.total - a.total || a.branch.localeCompare(b.branch));
  const cards = [...groupBy(comp.filter(i => i.cls === "card"), i => i.branch)].map(([card, l]) => {
    const sup = sumOf(l.filter(i => i.useType === "SUP Use")); const da = sumOf(l.filter(i => i.useType === "DA Use"));
    return { card, count: l.length, sup, da, other: sumOf(l.filter(i => i.useType !== "SUP Use" && i.useType !== "DA Use")), total: sumOf(l) };
  }).sort((a, b) => cardNumber(a.card) - cardNumber(b.card));
  const other = [...groupBy(comp.filter(i => i.cls === "other"), i => i.branch)]
    .map(([branch, l]) => ({ branch, count: l.length, total: sumOf(l) })).sort((a, b) => b.total - a.total);
  const total = sumOf(comp);
  const drivers = new Set(list.filter(i => i.nid).map(i => i.nid)).size;
  return {
    projects, cards, other, total, count: comp.length,
    projectTotal: sumOf(projects, (p) => p.total), otherTotal: sumOf(other, (p) => p.total),
    cardTotals: { sup: sumOf(cards, (c) => c.sup), da: sumOf(cards, (c) => c.da), other: sumOf(cards, (c) => c.other), total: sumOf(cards, (c) => c.total) },
    days, perDay: days ? money(total / days) : null, drivers, perDriver: drivers ? money(total / drivers) : null,
  };
}

// Who owed what at the end of asOf, aged by fuelling date: 0–15, 16–30, 31–60, 60+ days.
export const AGING = [["d0", 0, 15], ["d16", 16, 30], ["d31", 31, 60], ["d61", 61, Infinity]];
export function advancesAging(all, asOf) {
  const open = all.filter(i => openOn(i, asOf));
  const lastSettled = new Map();
  for (const i of all) {
    if (i.kind !== "settled" || !i.settledOn || i.settledOn > asOf) continue;
    const prev = lastSettled.get(i.personKey);
    if (!prev || i.settledOn > prev.date) lastSettled.set(i.personKey, { date: i.settledOn, estimated: i.estimated });
  }
  const people = [...groupBy(open, i => i.personKey)].map(([key, l]) => {
    const row = { key, name: l.find(i => i.nid && i.name)?.name || null, nid: l[0].nid, nidLast4: l[0].nidLast4, cardOnly: !l[0].nid,
      card: [...groupBy(l, i => i.card || "")].sort((a, b) => b[1].length - a[1].length)[0][0], count: l.length, open: sumOf(l),
      oldestDays: Math.max(...l.map(i => daysBetween(i.date, asOf))), lastSettled: lastSettled.get(key) || null };
    for (const [k, lo, hi] of AGING) row[k] = sumOf(l.filter(i => { const a = daysBetween(i.date, asOf); return a >= lo && a <= hi; }));
    return row;
  }).sort((a, b) => b.open - a.open);
  const total = { open: sumOf(people, (p) => p.open), count: open.length, people: people.length };
  for (const [k] of AGING) total[k] = sumOf(people, (p) => p[k]);
  return { people, total, asOf };
}

// ---------------------------------------------------------------------------
// Ledger grouped by day, week (Sunday to Saturday) or month: one row per group with
// what came in and went out and the balances at its end.  The groups add up to the
// ledger's own totals.
// ---------------------------------------------------------------------------
export const LEDGER_GROUPINGS = ["day", "week", "month"];
export const weekStart = (d) => addDays(d, -new Date(`${d}T00:00:00Z`).getUTCDay());
export function groupLedger(ledger, by = "day") {
  const keyOf = (d) => (by === "month" ? d.slice(0, 7) : by === "week" ? weekStart(d) : d);
  const groups = new Map();
  for (const r of ledger.rows) {
    if (r.type === "opening") continue;
    const k = keyOf(r.date);
    if (!groups.has(k)) groups.set(k, { key: k, from: r.date, to: r.date, rows: [] });
    const g = groups.get(k);
    g.rows.push(r);
    if (r.date < g.from) g.from = r.date;
    if (r.date > g.to) g.to = r.date;
  }
  const of = (rows, ...types) => rows.filter(r => types.includes(r.type));
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key)).map(g => {
    const last = g.rows[g.rows.length - 1];
    return {
      ...g,
      recharges: sumOf(of(g.rows, "recharge", "adjustment"), (r) => (r.debit || 0) - (r.credit || 0)),
      company: sumOf(of(g.rows, "company"), (r) => r.credit),
      services: sumOf(of(g.rows, "service"), (r) => r.credit),
      issued: sumOf(of(g.rows, "advance"), (r) => r.credit),
      unclassified: sumOf(of(g.rows, "unclassified"), (r) => r.credit),
      settled: sumOf(of(g.rows, "settled"), (r) => r.credit),
      settledBefore: sumOf(of(g.rows, "settledBefore"), (r) => r.credit),
      invoices: of(g.rows, "company", "advance", "unclassified").length,
      balance: last.balance, advBalance: last.advances,
    };
  });
}
// Totals of the groups (equal to the ledger's).
export function groupTotals(groups) {
  const t = {};
  for (const k of ["recharges", "company", "services", "issued", "unclassified", "settled", "settledBefore"]) t[k] = sumOf(groups, (g) => g[k]);
  t.invoices = groups.reduce((n, g) => n + g.invoices, 0);
  return t;
}

// What one group is made of: recharges, company cost by project/other and by card,
// new advances per person, settlements per deduction code.
export function groupDetail(g) {
  const inv = (...types) => g.rows.filter(r => types.includes(r.type)).map(r => r.inv);
  const recharges = g.rows.filter(r => r.type === "recharge" || r.type === "adjustment")
    .map(r => ({ key: r.key, date: r.date, type: r.type, ref: r.ref, amount: money((r.debit || 0) - (r.credit || 0)) }));
  const company = companyCostView(inv("company"), 0);
  const people = [...groupBy(inv("advance"), i => i.personKey)].map(([key, l]) => ({
    key, name: l.find(i => i.nid && i.name)?.name || null, nidLast4: l[0].nidLast4, nid: l[0].nid, cardOnly: !l[0].nid, card: l[0].card,
    count: l.length, total: sumOf(l),
  })).sort((a, b) => b.total - a.total);
  const settlements = [...groupBy(g.rows.filter(isSettlement), r => `${r.type}|${r.inv.code || ""}`)].map(([k, l]) => ({
    key: k, code: l[0].inv.code || "", before: l[0].type === "settledBefore", count: l.length,
    people: new Set(l.map(r => r.inv.personKey)).size, total: sumOf(l, (r) => r.credit),
  })).sort((a, b) => Number(a.before) - Number(b.before) || b.total - a.total);
  const services = g.rows.filter(r => r.type === "service")
    .map(r => ({ key: r.key, date: r.date, ref: r.ref, plate: r.plate, serviceType: r.serviceType, amount: r.credit }));
  return { recharges, company, services, people, settlements, unclassified: inv("unclassified") };
}
