// The portal's data: the supervisor functions of 077-080 and two Edge Functions, nothing else.
// Pure functions are tested in portal.test.js.
import { STORAGE_KEY, sb } from "./client";

const PAGE = 1000;
// -> { data, error }, where error is { code, ... }.  RELOAD: the invoice is not as this page
// shows it any more.
export const RELOAD = ["INVOICE_NOT_FOUND", "FINISHED", "ALREADY_SUBMITTED", "CHANGED_RELOAD", "DONE_BY_OFFICE"];
export function errorOf(error) {
  if (!error) return null;
  const code = /\bSUP_PORTAL_([A-Z_]+)\b/.exec(error.message || "")?.[1];
  if (code) return { code };
  // PostgREST always gives a code; without one the request got no answer
  return { code: error.code ? "FAILED" : "NETWORK" };
}
const rpc = async (name, args) => { const { data, error } = await sb.rpc(name, args); return { data, error: errorOf(error) }; };

export const loadMe = () => rpc("supervisor_portal_me");
// 080: which approved ones the office changed afterwards -> row.changed = { fields, sent, now }
export async function loadInvoices() {
  const [list, changed] = await Promise.all([loadRows(), rpc("supervisor_portal_changed")]);
  const error = list.error || changed.error;
  return error ? { data: null, error } : { data: withChanges(list.data, changed.data), error: null };
}
export function withChanges(rows, changed) {
  const by = new Map(changed.map(c => [c.invoice_id, c]));
  return rows.map(r => (r.state === "approved" && by.has(r.invoice_id) ? { ...r, changed: by.get(r.invoice_id) } : r));
}
async function loadRows() {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.rpc("supervisor_portal_invoices").order("entry_date", { ascending: false }).order("invoice_id").range(from, from + PAGE - 1);
    if (error) return { data: null, error: errorOf(error) };
    rows.push(...data);
    if (data.length < PAGE) return { data: rows, error: null };
  }
}
export const loadHistory = (id) => rpc("supervisor_portal_history", { p_invoice: id });
// his total for this month or the one before (079): totals and counts, no invoices
export const loadMonth = (previous) => rpc("supervisor_portal_month", { p_previous: previous });
// nid null = the one he sent on this invoice.  -> data.state (078), with data.name when found
export const loadDriverName = (id, nid) => rpc("supervisor_portal_driver_name", { p_invoice: id, p_nid: nid });
// -> data.saved, or data.warning when the NID isn't in the driver list (nothing saved then)
export const submit = (invoice, { use, nid, note }, acceptUnknownNid) => rpc("supervisor_portal_submit", {
  p_invoice: invoice.invoice_id, p_use_type: use, p_nid: use === "SUP Use" ? null : nid, p_note: note.trim() || null,
  p_version: invoice.version, p_accept_unknown_nid: acceptUnknownNid });

// Edge Functions answer { error: code, ... }; no answer at all has no status.
export async function functionError(error) {
  const res = error?.context;
  if (typeof res?.status !== "number") return { code: "NETWORK" };
  if (res.status === 404) return { code: "NOT_READY" };
  try {
    const { error: code, ...rest } = await res.json();
    if (typeof code === "string") return { code: code.replace(/^SUP_PORTAL_/, ""), ...rest };
  } catch { /* not JSON */ }
  return { code: "FAILED" };
}
async function openSession(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) return await functionError(error);
  const opened = await sb.auth.setSession(data);
  return opened.error ? { code: name === "supervisor-password" ? "SIGN_IN_AGAIN" : "NETWORK" } : null;
}
// -> null, or the error
export const signIn = (nid, password) => openSession("supervisor-login", { nid, password });
export const changePassword = (current, next) => openSession("supervisor-password", { current_password: current, new_password: next });
// Offline, Supabase keeps the session; on a shared phone "sign out" has to mean it.
export async function signOut() {
  const { error } = await sb.auth.signOut({ scope: "local" });
  if (error) { localStorage.removeItem(STORAGE_KEY); window.location.reload(); }
}

// ---------------------------------------------------------------------------
const KIND = { to_complete: "todo", submitted: "review", resubmitted: "review", returned: "returned", approved: "approved", office: "office", closed: "closed" };
export const kind = (r) => KIND[r.state] || "closed";
export const TABS = ["all", "todo", "review", "returned", "approved"];
const ORDER = ["returned", "todo", "review", "approved", "office", "closed"];
export const counts = (rows) => Object.fromEntries(TABS.map(t => [t, t === "all" ? rows.length : rows.filter(r => kind(r) === t).length]));
export function visible(rows, { tab, q, from, to }) {
  const find = q.trim().replace(/^#/, "").replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).toLowerCase();
  return rows.filter(r => (tab === "all" || kind(r) === tab) && String(r.invoice_number ?? "").toLowerCase().includes(find)
      && (!from || r.entry_date >= from) && (!to || r.entry_date <= to))
    // what needs the supervisor comes first; within a kind the newest first, as loaded
    .sort((a, b) => ORDER.indexOf(kind(a)) - ORDER.indexOf(kind(b)));
}
// cards held now, or from a later date
export const currentCards = (cards, today) => [...new Set(cards.filter(c => !c.to || c.to >= today).map(c => c.card))];
export function firstName(name) {
  const w = String(name ?? "").trim().split(/\s+/);
  return /^(عبد|أبو|ابو|abdul|abd|abu)$/i.test(w[0]) ? w.slice(0, 2).join(" ") : w[0];
}
export const money = (v) => Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtDay = (day, lang, year = true) => (day ? new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB",
  { day: "numeric", month: "long", ...(year && { year: "numeric" }), timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`)) : "—");
export const fmtMonth = (day, lang) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { month: "long", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
// the first day of today's month, or of the one before
export const monthStart = (today, previous = false) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - (previous ? 2 : 1), 1)).toISOString().slice(0, 10);
export const heldInMonth = (cards, month) => cards.some(c => c.from.slice(0, 7) <= month.slice(0, 7) && (!c.to || c.to >= month));
export const fmtTime = (at, lang) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB",
  { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Riyadh" }).format(new Date(at));
export const riyadhToday = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
