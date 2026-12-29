// Supervisor Settlements (077-080): what supervisors proposed for the PetroApp invoices of their
// cards, for an admin to approve, return or close; the invoices nobody has sent, to look at; and
// the supervisors and their cards.  Every write goes through 077's functions.  Pure functions are tested in
// supervisorSettlements.test.js.
import { sb } from "./supabase";
import { SUPERVISOR_CARDS, branchLabel } from "./invoiceProject";
import { halfStart } from "./petroWalletData";
import { SETTLEMENTS_CHANGED, WAITING } from "./supervisorPending";

export { fmtAt, nidDigits, nidOk } from "./settlementFormat";

const PAGE = 1000;
const s = (v) => String(v ?? "").trim();
const cents = (v) => Math.round(Number(v || 0) * 1000);
export const sumCost = (rows, get = (r) => r.cost) => rows.reduce((n, r) => n + cents(get(r)), 0) / 1000 || 0;

export const ERROR_CODES = [
  "SUP_PORTAL_ADMIN_ONLY", "SUP_PORTAL_SETTLEMENT_NOT_FOUND", "SUP_PORTAL_CHANGED_RELOAD", "SUP_PORTAL_INVOICE_DELETED", "SUP_PORTAL_INVOICE_SETTLED",
  "SUP_PORTAL_INVOICE_CHANGED", "SUP_PORTAL_COMMENT_REQUIRED", "SUP_PORTAL_SUPERVISOR_NOT_FOUND", "SUP_PORTAL_NAME_REQUIRED", "SUP_PORTAL_NID_INVALID",
  "SUP_PORTAL_NID_USED", "SUP_PORTAL_CARD_INVALID", "SUP_PORTAL_CARD_DATES_INVALID", "SUP_PORTAL_CARD_NOT_FOUND", "SUP_PORTAL_CARD_TAKEN",
  "SUP_PORTAL_CARD_SAME_HOLDER", "SUP_PORTAL_ACCOUNT_REQUIRED", "SUP_PORTAL_ALREADY_LINKED", "ACCOUNTS_NOT_DEPLOYED", "ACCOUNTS_FAILED",
];
// -> the key under supervisorSettlements.errors, with the database's hint, or null
export function settlementError(error) {
  if (!error) return null;
  const msg = `${error.message || ""} ${error.details || ""}`;
  if (/supervisor_/.test(msg) && /schema cache|does not exist|Could not find/i.test(msg)) return { key: "NOT_INSTALLED", value: "" };
  const code = ERROR_CODES.find(c => new RegExp(`\\b${c}\\b`).test(msg));
  return { key: code || "UNKNOWN", value: error.hint ?? "" };
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------
async function pages(query) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query().range(from, from + PAGE - 1);
    if (error) return { data: [], error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return { data: rows, error: null };
  }
}
export const loadReview = () => pages(() => sb.rpc("supervisor_admin_review", {}).order("submitted_at").order("settlement_id"));
// 078: every supervisor-card invoice from the start date that nobody sent, in one answer
export const loadUnsent = async () => { const { data, error } = await sb.rpc("supervisor_admin_unsent"); return { data: data || [], error }; };
// 080: approved ones whose use type, NID or cost was changed afterwards, in one answer
export const loadChanged = async () => { const { data, error } = await sb.rpc("supervisor_admin_changed"); return { data: data || [], error }; };
// Unsent first: an invoice sent in between is then in both, and mergeRows() keeps the sent one.
export async function loadAll() {
  const u = await loadUnsent();
  const [r, c] = u.error ? [u, u] : await Promise.all([loadReview(), loadChanged()]);
  const error = r.error || c.error;
  return { data: error ? [] : mergeRows(withChanges(r.data, c.data), u.data), error };
}
// -> row.changed = { fields, sent, now };  the status stays approved
export function withChanges(review, changed) {
  const by = new Map(changed.map(c => [c.invoice_id, c]));
  return review.map(r => (r.status === "approved" && by.has(r.invoice_id) ? { ...r, changed: by.get(r.invoice_id) } : r));
}
// the first invoice date of the portal: a setting, changed on live without a release
export const loadStartDate = async () => {
  const { data, error } = await sb.from("supervisor_portal_settings").select("start_date").single();
  return { data: data?.start_date || "", error };
};
// 079: each supervisor's fuel total for the calendar month of a day; one with no invoices has no row
export const loadMonth = (month) => sb.rpc("supervisor_admin_month", { p_month: month });
// the months to choose from, newest first: from the first card held to today's
export function monthsOf(cards, today) {
  const first = cards.reduce((d, c) => (c.valid_from < d ? c.valid_from : d), today).slice(0, 7), months = [];
  for (let y = +today.slice(0, 4), m = +today.slice(5, 7); ; m -= 1) {
    if (m === 0) { m = 12; y -= 1; }
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym < first) return months;
    months.push(`${ym}-01`);
  }
}
export const loadExceptions = () => pages(() => sb.rpc("supervisor_admin_exceptions", {}).order("entry_date").order("invoice_id"));
export const loadSupervisors = () => pages(() => sb.from("supervisors")
  .select("id,full_name,nid,user_id,is_active,must_change_password,password_set_at,created_at").order("full_name").order("id"));
export const loadCards = () => pages(() => sb.from("supervisor_cards")
  .select("id,supervisor_id,card_no,valid_from,valid_to,created_at").order("card_no").order("valid_from", { ascending: false }));
export const loadAccountLog = () => sb.from("supervisor_account_log")
  .select("id,supervisor_id,action,details,at,by_email").order("id", { ascending: false }).limit(50);
export const loadHistory = (invoiceId) => sb.from("supervisor_settlement_history")
  .select("id,action,version,proposed_use_type,proposed_nid,note,at,by_supervisor,by_email").eq("invoice_id", invoiceId).order("id");
// PetroApp invoices with no Status since the start date: not an advance yet, whoever completes them
export const loadUnclassified = (startDate) => pages(() => sb.from("fuel_invoice_records").select("id,entry_date,cost,internal_number,branch")
  .eq("data_source", "PetroApp").gte("entry_date", startDate).or("status.is.null,status.eq.").order("id"));

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
const changed = (r) => { if (!r.error) window.dispatchEvent(new Event(SETTLEMENTS_CHANGED)); return r; };
export const approve = (r) => sb.rpc("supervisor_admin_approve", { p_settlement: r.settlement_id, p_version: r.version }).then(changed);
export const returnToSupervisor = (r, comment) =>
  sb.rpc("supervisor_admin_return", { p_settlement: r.settlement_id, p_version: r.version, p_comment: comment }).then(changed);
export const closeSettlement = (r, comment) =>
  sb.rpc("supervisor_admin_close", { p_settlement: r.settlement_id, p_version: r.version, p_comment: comment }).then(changed);

export const saveSupervisor = (id, name, nid) => sb.rpc("supervisor_admin_save", { p_id: id || null, p_full_name: name, p_nid: nid });
export const setCard = ({ id, supervisorId, cardNo, from, to }) =>
  sb.rpc("supervisor_admin_set_card", { p_id: id || null, p_supervisor: supervisorId, p_card_no: cardNo, p_from: from || null, p_to: to || null });
export const moveCard = (cardNo, supervisorId, from) =>
  sb.rpc("supervisor_admin_move_card", { p_card_no: cardNo, p_to_supervisor: supervisorId, p_from: from || null });

// The Edge Function supervisor-accounts (it holds the server key; this page never does).
//   action: "create" | "reset" -> { password } shown once;  "deactivate" | "activate" -> {}
export async function accountAction(action, supervisorId) {
  const { data, error } = await sb.functions.invoke("supervisor-accounts", { body: { action, supervisor_id: supervisorId } });
  if (!error) return { data, error: null };
  return { data: null, error: await functionError(error) };
}
// FunctionsHttpError carries the Response; no answer at all, or 404, means it is not deployed.
export async function functionError(error) {
  const res = error?.context;
  if (typeof res?.status !== "number" || res.status === 404) return { message: "ACCOUNTS_NOT_DEPLOYED" };
  try {
    const body = await res.json();
    if (ERROR_CODES.includes(body?.error)) return { message: body.error };
  } catch { /* not JSON */ }
  return { message: "ACCOUNTS_FAILED" };
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------
export const isWaiting = (r) => WAITING.includes(r.status);
export const NO_FILTERS = { q: "", status: "all", supervisor: "", card: "", from: "", to: "" };
// In the order an admin deals with them.  hidden: no supervisor sees it.
export const GROUPS = ["waiting", "hidden", "returned", "not_sent", "approved", "office", "closed"];
// The Status filter: the groups, and "changed", which is a part of the approved.
export const STATUS_CHOICES = GROUPS.flatMap(g => (g === "approved" ? [g, "changed"] : [g]));
export const PILL = { submitted: "blue", resubmitted: "purple", returned: "red", approved: "green", closed: "grey", not_sent: "orange", hidden: "red", office: "grey" };
export const groupOf = (r) => (isWaiting(r) ? "waiting" : r.status);
const FINISHED = ["approved", "office", "closed"];

// submitted ones (077) and unsent ones (078) as one list, waiting first
export function mergeRows(review, unsent) {
  const sent = new Set(review.map(r => r.invoice_id));
  const rows = [...review, ...unsent.filter(u => !sent.has(u.invoice_id)).map(({ state, ...u }) => ({ ...u, status: state, flags: [] }))];
  const day = (r) => s(invoiceOf(r).entry_date);
  return rows.map((r, i) => ({ r, i, g: GROUPS.indexOf(groupOf(r)) })).sort((a, b) => a.g - b.g
    || (isWaiting(a.r) ? a.i - b.i                              // as loaded: the longest waiting first
      : (FINISHED.includes(a.r.status) ? -1 : 1) * day(a.r).localeCompare(day(b.r)))      // to do: oldest first;  finished: newest first
    || a.i - b.i).map(x => x.r);
}
// -> { state: found, name } | missing | no_name | none
export function driverOf(r) {
  if (!r.settlement_id) return r.driver_name ? { state: "found", name: r.driver_name } : { state: "none" };
  if (r.proposed_use_type === "SUP Use") return { state: "found", name: r.supervisor_name };
  return r.directory_state === "found" ? { state: "found", name: r.directory_name } : { state: r.directory_state };
}
// the settlement's own invoice values: the invoice may be deleted, its copy stays
export const invoiceOf = (r) => r.invoice || r.original || {};

export function filterRows(rows, filters = {}) {
  const { q, status, supervisor, card, from, to } = { ...NO_FILTERS, ...filters };
  const find = s(q).replace(/^#/, "").toLowerCase();
  return rows.filter(r =>
    (status === "all" || (status === "changed" ? !!r.changed : groupOf(r) === status))
    && (!supervisor || r.supervisor_id === supervisor)
    && (!card || r.card === card)
    && (!from || invoiceOf(r).entry_date >= from) && (!to || invoiceOf(r).entry_date <= to)
    && (!find || [invoiceOf(r).invoice_number, r.proposed_nid, invoiceOf(r).nid, driverOf(r).name].some(v => s(v).toLowerCase().includes(find))));
}
// how many of each status the other filters leave
export function statusCounts(rows, filters) {
  const n = { all: 0, ...Object.fromEntries(STATUS_CHOICES.map(g => [g, 0])) };
  for (const r of filterRows(rows, { ...filters, status: "all" })) { n.all += 1; n[groupOf(r)] += 1; if (r.changed) n.changed += 1; }
  return n;
}
// Not sent yet, by supervisor, for the chosen invoice dates; the most first.
export function unsentBySupervisor(rows, { from = "", to = "" } = {}) {
  const m = new Map();
  for (const r of filterRows(rows, { status: "not_sent", from, to })) {
    if (!m.has(r.supervisor_id)) m.set(r.supervisor_id, { id: r.supervisor_id, name: r.supervisor_name, active: r.supervisor_active, list: [] });
    m.get(r.supervisor_id).list.push(r);
  }
  return [...m.values()].map(({ list, ...x }) => ({ ...x, invoices: list.length, total: sumCost(list, r => r.invoice.cost) }))
    .sort((a, b) => b.invoices - a.invoices || b.total - a.total || a.name.localeCompare(b.name));
}
export const reviewOptions = (rows) => ({
  supervisors: [...new Map(rows.filter(r => r.supervisor_id).map(r => [r.supervisor_id, r.supervisor_name]))].sort((a, b) => a[1].localeCompare(b[1])),
  cards: [...new Set(rows.map(r => r.card).filter(Boolean))].sort((a, b) => cardNo(a) - cardNo(b)),
});
// Why approval would be refused, so the button says it first; null = it can be approved.
export function approvalBlock(r) {
  if (r.flags.includes("invoice_deleted")) return "deleted";
  const i = r.invoice || {};
  if (s(i.status) === "Added" || s(i.deduction_code)) return "settled";
  if (r.changed_fields?.length) return "changed";
  return null;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------
// "GBE-CRD-9", "gbe-crd -9", 9 -> 9;  not a card code -> null
export function cardNo(v) {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  const m = /^GBE-CRD-0*([1-9]\d{0,8})$/.exec(branchLabel(v)) || /^([1-9]\d{0,8})$/.exec(s(v));
  return m ? Number(m[1]) : null;
}
export const cardCode = (n) => `GBE-CRD-${n}`;
export const heldOn = (c, day) => c.valid_from <= day && (!c.valid_to || c.valid_to >= day);
const LISTED = new Set(SUPERVISOR_CARDS.map(cardNo));
const PROJECT_CARDS = new Set([1, 2]);
// "project": a project manager's card;  "unlisted": the project reports do not know it
export const cardMark = (n) => (PROJECT_CARDS.has(n) ? "project" : LISTED.has(n) ? null : "unlisted");

// supervisor_cards decides who sees an invoice; SUPERVISOR_CARDS is for the project reports.
// Where the two differ, so an admin can fix one of them.
export function cardDifferences(cards, exceptions, day, startDate = "") {
  // before the start date a card that will be held then counts as held
  const on = day < startDate ? startDate : day;
  const held = new Set(cards.filter(c => heldOn(c, on)).map(c => c.card_no));
  const nobody = [...LISTED].filter(n => !held.has(n)).sort((a, b) => a - b);
  const waiting = exceptions.filter(e => e.problem === "no_holder" && nobody.includes(cardNo(e.card)));
  return {
    unlisted: [...held].filter(n => cardMark(n) === "unlisted").sort((a, b) => a - b),
    project: [...held].filter(n => cardMark(n) === "project").sort((a, b) => a - b),
    nobody, nobodyInvoices: waiting.length, nobodyTotal: sumCost(waiting),
  };
}

// Invoices of supervisors' cards that still have no Status, by settlement period (half month).
export function unclassifiedByPeriod(invoices, cards) {
  const known = new Set([...LISTED, ...cards.map(c => c.card_no)].filter(n => !PROJECT_CARDS.has(n)));
  const m = new Map();
  for (const i of invoices) {
    if (!known.has(cardNo(i.internal_number) ?? cardNo(i.branch))) continue;
    const k = halfStart(i.entry_date);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(i);
  }
  return [...m].sort(([a], [b]) => a.localeCompare(b)).map(([from, list]) => ({ from, invoices: list.length, total: sumCost(list) }));
}

export const accountState = (sup) => (!sup.user_id ? "none" : !sup.is_active ? "inactive" : sup.must_change_password ? "first" : "active");
