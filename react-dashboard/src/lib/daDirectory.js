// DA Directory (072): public.fuel_invoice_da_directory, NID -> English name, used by the invoice
// trigger (054) to fill DA Name ('N/A' when the NID is not in it).  Loaders, the "Missing" list
// (NIDs on invoices with 'N/A'), the Excel import plan and the export.  Pure functions are
// tested in daDirectory.test.js.
import { sb } from "./supabase";
import { cacheSet } from "./fuelInvoiceCache";
import { cellText } from "./petroWallet";
import { isSettleable } from "./petroSettlementSheet";

export const DA_DIRECTORY_CHANGED = "da-directory-changed";
const PAGE = 1000;
const s = (v) => String(v ?? "").trim();
const k3 = (v) => Math.round(Number(v || 0) * 1000);

export const normNid = (v) => s(v);
// without hidden characters (a left-to-right mark, spaces): what an NID typed with one should be
export const cleanNid = (v) => String(v ?? "").replace(/[\p{Cf}\s]/gu, "");
export const PARTNER_FIELDS = [
  ["saee_id", "Saee"], ["imile_lms_id", "iMile LMS"], ["imile_adm_id", "iMile ADM"], ["jnt_id", "J&T"], ["noon_id", "Noon"],
  ["ajex_id", "Ajex"], ["naqel_id", "Naqel"], ["landmark_id", "Landmark"], ["jdl_id", "JDL"],
];
const PARTNER_KEYS = PARTNER_FIELDS.map(([k]) => k);
export const nidValid = (v) => /^[0-9]{10}$/.test(normNid(v));
export const normName = (v) => s(v).replace(/\s+/g, " ");

export const ERROR_CODES = [
  "DA_DIRECTORY_ADMIN_ONLY", "DA_DIRECTORY_BAD_MODE", "DA_DIRECTORY_NAME_REQUIRED", "DA_DIRECTORY_NID_INVALID", "DA_DIRECTORY_NID_EXISTS",
  "DA_DIRECTORY_NID_NOT_FOUND", "DA_DIRECTORY_NOTHING_CHANGED", "DA_DIRECTORY_COLUMN_REQUIRED", "DA_DIRECTORY_IMPORT_EMPTY",
  "DA_DIRECTORY_IMPORT_DUPLICATE", "DA_DIRECTORY_APPEND_ONLY", "DA_DIRECTORY_ARABIC_REQUIRED",
];
// -> { key, value } for the message, or null
export function daDirectoryError(error) {
  if (!error) return null;
  const msg = `${error.message || ""} ${error.details || ""}`;
  if (/da_directory_(save|import|rules)/.test(msg) && /schema cache|does not exist|Could not find/i.test(msg)) return { key: "NOT_INSTALLED", value: "" };
  const code = ERROR_CODES.map(c => [c, msg.indexOf(c)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1])[0]?.[0];
  return code ? { key: code, value: error.hint ?? "" } : null;
}

// ---------------------------------------------------------------------------
// Loaders and saving
// ---------------------------------------------------------------------------
async function pages(query) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query().range(from, from + PAGE - 1);
    if (error) return { error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return { data: rows };
}
export const loadDirectory = () => pages(() => sb.from("fuel_invoice_da_directory")
  .select(`national_id,english_name,arabic_name,${PARTNER_KEYS.join(",")},created_at`).order("national_id"));
// The supervisor of each card: the name on its latest SUP Use invoice.  -> { card: name }
export async function loadSupervisors() {
  const r = await pages(() => sb.from("fuel_invoice_records").select("internal_number,branch,da_name,entry_date")
    .eq("use_type", "SUP Use").order("entry_date", { ascending: false }).order("id"));
  return r.error ? { data: {}, error: r.error } : { data: supervisorsByCard(r.data) };
}
export function supervisorsByCard(rows) {
  const out = {};
  for (const r of [...(rows || [])].sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date)))) {
    const name = s(r.da_name);
    if (!name || name === "N/A") continue;
    for (const card of new Set([s(r.internal_number), s(r.branch)].filter(Boolean))) if (!(card in out)) out[card] = name;
  }
  return out;
}
// What the page must ask for (072).  Before 072: nothing extra.
export async function loadRules() {
  const { data, error } = await sb.rpc("da_directory_rules");
  return { arabicRequired: !error && !!data?.arabic_required, installed: !error };
}
// Every invoice whose DA Name is 'N/A' (any data source).
export const loadMissingInvoices = () => pages(() => sb.from("fuel_invoice_records")
  .select("id,data_source,invoice_number,internal_number,entry_date,cost,status,use_type,branch,card_type,nid,da_name,deduction_code")
  .eq("da_name", "N/A").order("id"));
// The change log (072).  Before 072: empty, no error shown.
export async function loadHistory() {
  const r = await pages(() => sb.from("fuel_invoice_da_directory_history")
    .select("id,national_id,change,field,old_value,new_value,invoices_updated,source,file_name,changed_at,changed_by_email").order("id", { ascending: false }));
  return r.error ? { data: [], error: r.error } : r;
}
// partner: { saee_id: "...", ... } (a key there sets the ID, empty clears it; a key left out keeps it)
export const saveName = (nid, english, arabic, mode, partner = null) => sb.rpc("da_directory_save",
  { p_national_id: normNid(nid), p_english_name: normName(english), p_arabic_name: normName(arabic) || null, p_mode: mode, p_partner_ids: partner });
// The partner IDs a save sends: an Add sends only those filled in; an Edit sends the ones that changed.
export function partnerChanges(form, row, mode) {
  const out = {};
  for (const k of PARTNER_KEYS) {
    const v = s(form[k]);
    if (mode === "add" ? v : v !== s(row?.[k])) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}
export const importNames = (rows, fileName) => sb.rpc("da_directory_import", { p_rows: rows, p_file_name: fileName || null });

// After a save: the app's saved copy of the directory gets the new rows, and every open
// lookup (the invoice form's DA Name) reloads.
export async function refreshDirectoryCache(rows) {
  const map = {};
  for (const r of rows || []) map[r.national_id] = r.english_name;
  if (Object.keys(map).length) await cacheSet("da-directory", map);
  window.dispatchEvent(new Event(DA_DIRECTORY_CHANGED));
}

// ---------------------------------------------------------------------------
// The "Missing" list
// ---------------------------------------------------------------------------
// invoices: rows with DA Name 'N/A'; directory: rows of the directory.
//   [{ nid, valid, inDirectory, invoices, total, open: { invoices, total }, cards, sources, first, last }]
//   sorted by open advances, then amount.
export function missingList(invoices, directory) {
  const known = new Set((directory || []).map(d => normNid(d.national_id)));
  const m = new Map();
  for (const r of invoices || []) {
    const nid = normNid(r.nid);
    if (!nid || s(r.da_name) !== "N/A") continue;
    if (!m.has(nid)) m.set(nid, { nid, n: 0, k: 0, on: 0, ok: 0, cards: new Set(), sources: new Set(), first: r.entry_date, last: r.entry_date });
    const x = m.get(nid);
    x.n += 1; x.k += k3(r.cost);
    if (isSettleable(r)) { x.on += 1; x.ok += k3(r.cost); }
    const card = s(r.internal_number) || s(r.branch);
    if (card) x.cards.add(card);
    if (s(r.data_source)) x.sources.add(s(r.data_source));
    if (r.entry_date < x.first) x.first = r.entry_date;
    if (r.entry_date > x.last) x.last = r.entry_date;
  }
  return [...m.values()].map(x => ({
    nid: x.nid, valid: nidValid(x.nid), inDirectory: known.has(x.nid), invoices: x.n, total: x.k / 1000 || 0,
    open: { invoices: x.on, total: x.ok / 1000 || 0 }, cards: [...x.cards].sort(), sources: [...x.sources].sort(), first: x.first, last: x.last,
  })).sort((a, b) => b.open.total - a.open.total || b.total - a.total || a.nid.localeCompare(b.nid));
}

// The NIDs of the directory that a new row could not have (not 10 digits, hidden characters).
//   clean: the 10-digit NID without its hidden characters (null if that is not 10 digits);
//   cleanExists: that clean NID is already a row of its own.
export function oddNids(directory) {
  const known = new Set((directory || []).map(d => normNid(d.national_id)));
  return (directory || []).filter(d => !nidValid(d.national_id)).map(d => {
    const c = cleanNid(d.national_id);
    const clean = /^[0-9]{10}$/.test(c) ? c : null;
    return { ...d, clean, cleanExists: !!clean && known.has(clean),
      shown: [...String(d.national_id)].map(ch => (/[0-9A-Za-z-]/.test(ch) ? ch : `[U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`)).join("") };
  });
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
const HEADERS = {
  nid: ["nid", "national id", "national_id", "nationalid", "id number", "iqama", "رقم الهوية", "الهوية"],
  english: ["name", "english name", "english_name", "da name", "driver name", "الاسم", "الاسم بالانجليزي", "الاسم بالإنجليزي"],
  arabic: ["arabic name", "arabic_name", "الاسم بالعربي", "الاسم العربي"],
};
const headerKey = (v) => s(cellText(v)).toLowerCase().replace(/\s+/g, " ");

// rows: arrays of cell values (first row the header).  -> { error } | { rows: [{ row, nid, english, arabic }] }
export function parseDirectoryRows(rows) {
  const head = (rows?.[0] || []).map(headerKey);
  const col = (names) => head.findIndex(h => names.includes(h));
  const c = { nid: col(HEADERS.nid), english: col(HEADERS.english), arabic: col(HEADERS.arabic) };
  if (c.nid < 0 || c.english < 0) return { error: "columnsMissing" };
  const out = [];
  rows.slice(1).forEach((r, i) => {
    const nid = normNid(cellText(r?.[c.nid]));
    const english = normName(cellText(r?.[c.english]));
    const arabic = c.arabic >= 0 ? normName(cellText(r?.[c.arabic])) : "";
    if (!nid && !english && !arabic) return;
    out.push({ row: i + 2, nid, english, arabic });
  });
  return { rows: out };
}

// rows from parseDirectoryRows; directory rows.  Each row gets
//   status: new | changed | same | skipped (no name filled in: a row of "Export missing" left
//   empty) | invalid, reason (invalid): nid | name | arabic | duplicate, old (changed)
// send: what da_directory_import receives (new and changed only).
// opts.arabicRequired: the table requires the Arabic name (a new NID without it is invalid).
export function planDirectoryImport(rows, directory, opts = {}) {
  const byNid = new Map((directory || []).map(d => [normNid(d.national_id), d]));
  const blank = (r) => !r.english && !r.arabic;
  const count = new Map();
  for (const r of rows) if (!blank(r)) count.set(r.nid, (count.get(r.nid) || 0) + 1);
  const out = rows.map(r => {
    const cur = byNid.get(r.nid);
    let status; let reason = null;
    if (blank(r)) status = "skipped";
    else if (count.get(r.nid) > 1) { status = "invalid"; reason = "duplicate"; }
    else if (!r.english || r.english === "N/A") { status = "invalid"; reason = "name"; }
    else if (!cur && !nidValid(r.nid)) { status = "invalid"; reason = "nid"; }
    else if (!cur && opts.arabicRequired && !r.arabic) { status = "invalid"; reason = "arabic"; }
    else if (!cur) status = "new";
    else if (normName(cur.english_name) !== r.english || (r.arabic && normName(cur.arabic_name) !== r.arabic)) status = "changed";
    else status = "same";
    return { ...r, status, reason, old: cur ? { english: cur.english_name, arabic: cur.arabic_name } : null };
  });
  const by = (st) => out.filter(r => r.status === st).length;
  return {
    rows: out, counts: { new: by("new"), changed: by("changed"), same: by("same"), skipped: by("skipped"), invalid: by("invalid") },
    send: out.filter(r => r.status === "new" || r.status === "changed").map(r => ({ national_id: r.nid, english_name: r.english, arabic_name: r.arabic || null })),
  };
}

// How many "N/A" invoices of this NID a save would name.
export const naInvoices = (missing, nid) => (missing || []).find(x => x.nid === normNid(nid))?.invoices || 0;

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
// "Export missing": one row per NID of the Missing list, names empty, in the columns Import
// reads back (NID, English Name, Arabic Name; the others are ignored by Import).
export const MISSING_COLUMNS = [["NID", "nid", 14], ["Data Source", "sources", 18], ["Card", "cards", 26], ["Supervisor", "supervisor", 26],
  ["Invoices", "n", 10], ["Amount", "total", 12], ["English Name", "english", 34], ["Arabic Name", "arabic", 30]];
export function buildMissingWorkbook(ExcelJS, missing, supByCard) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics";
  const ws = wb.addWorksheet("Missing", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = MISSING_COLUMNS.map(([header, key, width]) => ({ header, key, width }));
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4D3D" } };
  for (const m of missing.filter(x => x.valid && !x.inDirectory)) {
    const sups = [...new Set(m.cards.map(c => supByCard?.[c]).filter(Boolean))];
    const r = ws.addRow({ nid: m.nid, sources: m.sources.join(", "), cards: m.cards.join(", "), supervisor: sups.join(", "),
      n: m.invoices, total: m.total, english: "", arabic: "" });
    r.getCell(1).numFmt = "@"; r.getCell(6).numFmt = "#,##0.00";
    r.getCell(7).fill = r.getCell(8).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF7D6" } };
  }
  return wb;
}
export const missingFileName = (day) => `GBE_DA_Missing_Names_${day}.xlsx`;

export function buildDirectoryWorkbook(ExcelJS, directory, missing, meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "GBE Logistics";
  const head = (ws, cols) => {
    ws.columns = cols.map(([header, key, width]) => ({ header, key, width }));
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4D3D" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };
  const ws = wb.addWorksheet("DA Directory");
  head(ws, [["NID", "nid", 14], ["English Name", "english", 40], ["Arabic Name", "arabic", 36], ...PARTNER_FIELDS.map(([k, l]) => [`${l} ID`, k, 13]), ["Added", "added", 12]]);
  const addedCol = 4 + PARTNER_FIELDS.length;
  for (const d of directory) {
    const r = ws.addRow({ nid: d.national_id, english: d.english_name, arabic: d.arabic_name || "", ...Object.fromEntries(PARTNER_KEYS.map(k => [k, d[k] || ""])),
      added: d.created_at ? new Date(`${String(d.created_at).slice(0, 10)}T00:00:00Z`) : null });
    r.getCell(1).numFmt = "@"; r.getCell(addedCol).numFmt = "yyyy-mm-dd";
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(directory.length + 1, 1), column: addedCol } };
  const w2 = wb.addWorksheet("Missing");
  head(w2, [["NID", "nid", 14], ["Invoices", "n", 10], ["Amount", "total", 12], ["Open advances", "openN", 14], ["Open amount", "openT", 13],
    ["Cards", "cards", 30], ["Data sources", "sources", 18], ["First invoice", "first", 13], ["Last invoice", "last", 13]]);
  for (const m of missing) {
    const r = w2.addRow({ nid: m.nid, n: m.invoices, total: m.total, openN: m.open.invoices, openT: m.open.total, cards: m.cards.join(", "),
      sources: m.sources.join(", "), first: new Date(`${m.first}T00:00:00Z`), last: new Date(`${m.last}T00:00:00Z`) });
    r.getCell(1).numFmt = "@"; r.getCell(3).numFmt = "#,##0.00"; r.getCell(5).numFmt = "#,##0.00"; r.getCell(8).numFmt = "yyyy-mm-dd"; r.getCell(9).numFmt = "yyyy-mm-dd";
  }
  const w3 = wb.addWorksheet("Info");
  w3.getColumn(1).width = 18; w3.getColumn(2).width = 50;
  [["Exported at", meta.at], ["Exported by", meta.by || ""], ["Rows", directory.length], ["Missing NIDs", missing.length]].forEach(([a, b], i) => {
    w3.getCell(i + 1, 1).value = a; w3.getCell(i + 1, 1).font = { bold: true }; w3.getCell(i + 1, 2).value = b;
  });
  return wb;
}
export const directoryFileName = (day) => `GBE_DA_Directory_${day}.xlsx`;
