// Supervisor Settlements (077): what supervisors proposed for the PetroApp invoices of their
// cards, for an admin to approve, return or close; and the supervisors and their cards.
// Every write goes through 077's functions.  Pure functions are tested in
// supervisorSettlements.test.js.
import { sb } from "./supabase";
import { SUPERVISOR_CARDS, branchLabel } from "./invoiceProject";
import { halfStart } from "./petroWalletData";
import { SETTLEMENTS_CHANGED, WAITING } from "./supervisorPending";

export const START_DATE = "2026-12-29";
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
export const loadUnclassified = () => pages(() => sb.from("fuel_invoice_records").select("id,entry_date,cost,internal_number,branch")
  .eq("data_source", "PetroApp").gte("entry_date", START_DATE).or("status.is.null,status.eq.").order("id"));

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
// the settlement's own invoice values: the invoice may be deleted, its copy stays
export const invoiceOf = (r) => r.invoice || r.original || {};
export const riyadhDay = (at) => (at ? new Date(new Date(at).getTime() + 3 * 3600000).toISOString().slice(0, 10) : "");

export function filterReview(rows, { q = "", status = "waiting", supervisor = "", card = "", date = "" } = {}) {
  const find = s(q).replace(/^#/, "").toLowerCase();
  return rows.filter(r =>
    (status === "all" || (status === "waiting" ? isWaiting(r) : r.status === status))
    && (!supervisor || r.supervisor_id === supervisor)
    && (!card || r.card === card)
    && (!date || riyadhDay(r.submitted_at) === date)
    && (!find || [invoiceOf(r).invoice_number, r.proposed_nid, invoiceOf(r).nid].some(v => s(v).toLowerCase().includes(find))));
}
export const reviewOptions = (rows) => ({
  supervisors: [...new Map(rows.map(r => [r.supervisor_id, r.supervisor_name]))].sort((a, b) => a[1].localeCompare(b[1])),
  cards: [...new Set(rows.map(r => r.card))].sort((a, b) => cardNo(a) - cardNo(b)),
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
export function cardDifferences(cards, exceptions, day) {
  // before the start date a card that will be held then counts as held
  const on = day < START_DATE ? START_DATE : day;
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
export const nidDigits = (v) => s(v).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/\D/g, "");
export const nidOk = (v) => nidDigits(v).length === 10;

// "30 ديسمبر 10:12 ص" (Riyadh time, Latin digits as everywhere in the app)
export function fmtAt(at, lang) {
  if (!at) return "—";
  const part = (options) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { ...options, timeZone: "Asia/Riyadh" }).format(new Date(at));
  return `${part({ day: "numeric", month: "long" })} ${part({ hour: "numeric", minute: "2-digit", hour12: true })}`;
}
