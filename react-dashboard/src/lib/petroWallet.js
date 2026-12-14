// PetroApp Wallet (migration 066).  The balance, statement and rules live in the
// database; this file calls its functions, maps its error codes to messages, and reads
// the PetroApp "Recharge Requests" Excel into rows the database can import.
import { sb } from "./supabase";
import { fmtMoney, isNotInstalled } from "./wallet";

export { fmtMoney, isNotInstalled };

export const PROVIDER = "PetroApp";
// Window event the wallet page fires after it (re)loads, so the bell re-checks.
export const PETRO_WALLET_CHANGED = "petro-wallet-changed";
export const ENTRY_TYPES = ["opening_balance", "recharge", "adjustment"];
export const ROW_KINDS = [...ENTRY_TYPES, "invoices", "services"];

// Every PETRO_WALLET_* code the database can raise.  The page shows petroWallet.errors.<CODE>.
export const ERROR_CODES = [
  "PETRO_WALLET_ADMIN_ONLY", "PETRO_WALLET_NO_ACCESS", "PETRO_WALLET_BAD_TYPE", "PETRO_WALLET_DATE_REQUIRED",
  "PETRO_WALLET_FUTURE_DATE", "PETRO_WALLET_AMOUNT_REQUIRED", "PETRO_WALLET_AMOUNT_MAX_TWO_DECIMALS",
  "PETRO_WALLET_OPENING_ALREADY_SET", "PETRO_WALLET_AMOUNT_MUST_NOT_BE_NEGATIVE", "PETRO_WALLET_NO_OPENING_BALANCE",
  "PETRO_WALLET_BEFORE_OPENING", "PETRO_WALLET_AMOUNT_MUST_BE_POSITIVE", "PETRO_WALLET_REQUEST_NUMBER_REQUIRED",
  "PETRO_WALLET_AMOUNT_MUST_NOT_BE_ZERO", "PETRO_WALLET_REASON_REQUIRED", "PETRO_WALLET_DUPLICATE_REQUEST_NUMBER",
  "PETRO_WALLET_IMPORT_EMPTY", "PETRO_WALLET_IMPORT_ROW_INVALID", "PETRO_WALLET_THRESHOLD_INVALID",
  "PETRO_WALLET_APP_BALANCE_REQUIRED", "PETRO_WALLET_APPEND_ONLY", "PETRO_WALLET_BAD_RANGE", "PETRO_WALLET_PROJECT_TOO_LONG",
  // editing a recharge (069)
  "PETRO_WALLET_ONLY_RECHARGE_EDITABLE", "PETRO_WALLET_EDIT_NOTHING_CHANGED", "PETRO_WALLET_EDIT_BAD_FIELD",
  "PETRO_WALLET_ENTRY_NOT_FOUND", "PETRO_WALLET_NOT_OPENING_CORRECTION",
  // settlement dates per deduction code (070)
  "PETRO_WALLET_CODE_REQUIRED", "PETRO_WALLET_CODE_RANGE_PREFIX", "PETRO_WALLET_CODE_RANGE_ORDER", "PETRO_WALLET_CODE_RANGE_TOO_BIG",
  "PETRO_WALLET_SETTLEMENT_NO_CODES", "PETRO_WALLET_SETTLEMENT_BEFORE_INVOICE",
  // the settlement sheet import (071)
  "PETRO_WALLET_SETTLE_PERIOD_INVALID", "PETRO_WALLET_SETTLE_BEFORE_DECEMBER", "PETRO_WALLET_SETTLE_DATE_BEFORE_PERIOD_END",
  "PETRO_WALLET_SETTLE_NO_ROWS", "PETRO_WALLET_SETTLE_CODE_FORMAT", "PETRO_WALLET_SETTLE_DUPLICATE_INVOICE", "PETRO_WALLET_SETTLE_CODE_DUPLICATE",
  "PETRO_WALLET_SETTLE_NID_TWO_CODES", "PETRO_WALLET_SETTLE_CODE_USED", "PETRO_WALLET_SETTLE_INVOICE_CHANGED",
  // service invoices (068)
  "PETRO_SERVICE_RECEIPT_REQUIRED", "PETRO_SERVICE_BAD_VALUE", "PETRO_SERVICE_BAD_TYPE", "PETRO_SERVICE_VEHICLE_REQUIRED",
  "PETRO_SERVICE_VEHICLE_NOT_FOUND", "PETRO_SERVICE_ODOMETER_REQUIRED", "PETRO_SERVICE_PROJECT_REQUIRED", "PETRO_SERVICE_DUPLICATE_RECEIPT",
  "PETRO_SERVICE_NO_LINES", "PETRO_SERVICE_LINE_INVALID", "PETRO_SERVICE_LINE_TOTAL_MISMATCH", "PETRO_SERVICE_REVERSE_NOT_ADJUSTMENT",
  "PETRO_SERVICE_REVERSE_ALREADY", "PETRO_SERVICE_REVERSE_AMOUNT_MISMATCH", "PETRO_SERVICE_OIL_ONLY_FOR_OIL_CHANGE",
  "PETRO_SERVICE_OIL_INTERVAL_REQUIRED", "PETRO_SERVICE_OIL_NEAR_DUPLICATE", "PETRO_SERVICE_OIL_DUPLICATE", "PETRO_SERVICE_OIL_NOT_FOUND",
  "PETRO_SERVICE_OIL_ALREADY_LINKED", "PETRO_SERVICE_NOT_FOUND", "PETRO_SERVICE_ALREADY_VOIDED", "PETRO_SERVICE_PDF_ALREADY_ATTACHED",
];

export function petroWalletError(error) {
  if (!error) return null;
  if (isNotInstalled(error)) return { key: "petroWallet.errors.NOT_INSTALLED", vars: {} };
  const msg = `${error.message || ""} ${error.details || ""}`;
  // the first code in the message is the real reason (an import row wraps it)
  const found = ERROR_CODES.map(c => [c, msg.indexOf(c)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]);
  if (!found.length) return null;
  const code = found[0][0];
  const row = msg.match(/PETRO_WALLET_IMPORT_ROW_INVALID row (\d+)/)?.[1] ?? null;
  return { key: `petroWallet.errors.${code}`, vars: { value: error.hint ?? "" }, row };
}

export function petroWalletErrorMessage(t, error) {
  const e = petroWalletError(error);
  if (!e) return error?.message || t("petroWallet.errors.UNKNOWN");
  const text = t(e.key, e.vars);
  return e.row ? t("petroWallet.import.rowError", { row: e.row, reason: text.replace(/[.。]\s*$/, "") }) : text;
}

// ---------------------------------------------------------------------------
// Database calls
// ---------------------------------------------------------------------------

export async function loadPetroWallet() {
  const [s, st] = await Promise.all([
    sb.rpc("petroapp_wallet_summary", { p_provider: PROVIDER }),
    sb.rpc("petroapp_wallet_statement", { p_provider: PROVIDER }),
  ]);
  const error = s.error || st.error;
  if (error) return { error };
  return { summary: s.data, statement: st.data || [] };
}

export const loadSummary = () => sb.rpc("petroapp_wallet_summary", { p_provider: PROVIDER });

export const loadDayInvoices = (date) => sb.rpc("petroapp_wallet_day_invoices", { p_date: date, p_provider: PROVIDER });

export const loadChecks = () => sb.from("petroapp_wallet_checks")
  .select("id,checked_on,app_balance,system_balance,difference,invoices_loaded_to,note,created_by_email,created_at")
  .eq("provider", PROVIDER).order("created_at", { ascending: false }).limit(20);

export const loadRequestNumbers = async () => {
  const { data, error } = await sb.from("petroapp_wallet_entries").select("request_number")
    .eq("provider", PROVIDER).not("request_number", "is", null);
  return { data: (data || []).map(r => r.request_number), error };
};

export const addEntry = ({ type, amount, date, requestNumber, paymentReference, method, note }) =>
  sb.rpc("petroapp_wallet_add_entry", {
    p_type: type, p_amount: amount, p_date: date, p_request_number: requestNumber || null,
    p_payment_reference: paymentReference || null, p_method: method || null, p_note: note || null, p_provider: PROVIDER,
  });

export const importRecharges = (rows) => sb.rpc("petroapp_wallet_import_recharges", {
  p_rows: rows.map(r => ({
    request_number: r.request_number, amount: r.amount, entry_date: r.entry_date,
    payment_reference: r.payment_reference || null, method: r.method || null, note: r.note || null,
  })),
  p_provider: PROVIDER,
});

// Edit a recharge (069): only the changed fields, and the reason (required).
export const editRecharge = (entryId, changes, reason) =>
  sb.rpc("petroapp_wallet_edit_recharge", { p_entry_id: entryId, p_changes: changes, p_reason: reason });

// An adjustment on the opening date that corrects the opening balance (069).
export const addOpeningCorrection = (amount, note) =>
  sb.rpc("petroapp_wallet_add_opening_correction", { p_amount: amount, p_note: note, p_provider: PROVIDER });

// The real settlement date of one deduction code, or of a range of codes (070).  toCode empty:
// one code.  Returns { set, unchanged, missing }.
export const setSettlementDate = (fromCode, toCode, date, note) =>
  sb.rpc("petroapp_wallet_set_settlement_date", { p_from_code: fromCode, p_to_code: toCode || null, p_date: date, p_note: note || null, p_provider: PROVIDER });

// Import a filled settlement sheet (071): the whole batch at once, admins only.
export const importSettlement = (batch) => sb.rpc("petroapp_wallet_import_settlement", { p_batch: batch, p_provider: PROVIDER });
export const saveCheck = (appBalance, note) => sb.rpc("petroapp_wallet_save_check", { p_app_balance: appBalance, p_note: note || null, p_provider: PROVIDER });

// ---------------------------------------------------------------------------
// Service invoices (068): oil changes and other PetroApp services
// ---------------------------------------------------------------------------
export const SERVICE_TYPES = ["oil_change", "other"];
export const SERVICE_PDF_BUCKET = "petroapp-service-invoices";

// The invoice, its lines, the reversing adjustment (optional) and the oil change (optional), in one call.
export const addServiceInvoice = ({ invoice, lines, reverseEntryId, reverseNote, oil }) =>
  sb.rpc("petroapp_service_invoice_add", {
    p_invoice: invoice, p_lines: lines, p_reverse_entry_id: reverseEntryId || null,
    p_reverse_note: reverseNote || null, p_oil: oil || null, p_provider: PROVIDER,
  });
export const voidServiceInvoice = (id, reason) => sb.rpc("petroapp_service_invoice_void", { p_id: id, p_reason: reason });
export const attachServicePdf = (id, path) => sb.rpc("petroapp_service_invoice_attach_pdf", { p_id: id, p_path: path });
export const serviceOilMatches = (plate, date, odometer) =>
  sb.rpc("petroapp_service_oil_matches", { p_plate: plate, p_date: date, p_odometer: odometer });

// Uploads the receipt PDF and attaches it to the invoice.
export async function uploadServicePdf(invoiceId, receipt, file) {
  const ext = (file.name.split(".").pop() || "pdf").toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
  const path = `${String(receipt).replace(/[^\w-]+/g, "_")}/${invoiceId}.${ext}`;
  const up = await sb.storage.from(SERVICE_PDF_BUCKET).upload(path, file, { contentType: file.type || undefined });
  if (up.error) return { error: up.error };
  return attachServicePdf(invoiceId, path);
}
export const servicePdfUrl = (path) => sb.storage.from(SERVICE_PDF_BUCKET).createSignedUrl(path, 300);

// The vehicles for the form, with what the oil change needs (interval: the vehicle's, else its model's).
export async function loadServiceVehicles() {
  const [v, d] = await Promise.all([
    sb.from("vehicles").select("vehicle_plate,model,project,oil_interval_km").order("vehicle_plate"),
    sb.from("oil_model_defaults").select("model,interval_km"),
  ]);
  if (v.error) return { error: v.error };
  const byModel = new Map((d.data || []).map(r => [String(r.model).trim().toLowerCase(), r.interval_km]));
  return { data: (v.data || []).map(r => ({ ...r, interval: r.oil_interval_km || byModel.get(String(r.model || "").trim().toLowerCase()) || null })) };
}

// "121.140" / "1,234.5" -> a number with at most 3 decimals; anything else -> null.
export function parseAmount3(v) {
  if (v == null || String(v).trim() === "") return null;
  const s = String(v).trim().replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/٫/g, ".").replace(/[٬,\s]/g, "");
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  return Number(s);
}

// Checks the form's lines (as typed) like the database does; sums in thousandths.
// Each line: before VAT + VAT = total (the total is worked out when left empty).  Empty rows are skipped.
export function serviceLinesCheck(lines) {
  const out = []; const errors = [];
  let sub = 0; let vat = 0;
  const empty = (x) => String(x ?? "").trim() === "";
  lines.forEach((l, i) => {
    // a row with no description and no amount is empty (the quantity starts at 1)
    if (empty(l.description) && [l.before_vat, l.vat, l.total].every(empty)) return;
    const q = parseAmount3(l.quantity); const b = parseAmount3(l.before_vat);
    const v = empty(l.vat) ? 0 : parseAmount3(l.vat);
    const typed = empty(l.total) ? null : parseAmount3(l.total);
    if (empty(l.description) || q == null || q <= 0 || b == null || v == null || (!empty(l.total) && typed == null)) {
      errors.push({ line: i + 1, code: "PETRO_SERVICE_LINE_INVALID" }); return;
    }
    const k = Math.round(b * 1000) + Math.round(v * 1000);
    if (typed != null && Math.round(typed * 1000) !== k) { errors.push({ line: i + 1, code: "PETRO_SERVICE_LINE_TOTAL_MISMATCH" }); return; }
    sub += Math.round(b * 1000); vat += Math.round(v * 1000);
    out.push({ description: String(l.description).trim(), quantity: q, before_vat: b, vat: v, total: k / 1000 });
  });
  return { lines: out, errors, subtotal: sub / 1000, vat: vat / 1000, total: (sub + vat) / 1000 };
}

// Adjustments this invoice may replace: negative, not reversed yet and not a reversal, whose
// amount is minus the invoice total to the halala (as the database checks).  Same date first.
export function reversibleAdjustments(entries, total, date) {
  const reversed = new Set((entries || []).map(e => e.reverses_entry_id).filter(Boolean));
  return (entries || []).filter(e => e.entry_type === "adjustment" && !e.reverses_entry_id && !reversed.has(e.id)
    && Number(e.amount) < 0 && total > 0 && Math.round(Math.abs(-Number(e.amount) - total) * 1000) <= 10)
    .sort((a, b) => Number(b.entry_date === date) - Number(a.entry_date === date) || String(b.entry_date).localeCompare(String(a.entry_date)));
}

export const setThreshold = (days) => sb.rpc("petroapp_wallet_set_threshold", { p_days: days, p_provider: PROVIDER });

// ---------------------------------------------------------------------------
// Numbers and dates
// ---------------------------------------------------------------------------

// "1,234.50", "SAR 1 234.5", "١٢٣٫٥" -> number; anything else -> null
export function parseAmount(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (v == null) return null;
  let s = String(v).trim()
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/٫/g, ".").replace(/[٬,\s]/g, "")
    .replace(/^(SAR|SR|ر\.?س\.?)/i, "").replace(/(SAR|SR|ر\.?س\.?)$/i, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100) / 100;
}

const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
};

// A date cell -> "YYYY-MM-DD", or null.  Excel dates arrive as Date objects holding the
// shown date and time as if they were UTC, so the UTC parts are the date in the sheet.
// Text with slashes or dashes and the year last is read day first (Saudi format).
export function parseDate(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : ymd(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  if (typeof v === "number") {
    if (v < 20000 || v > 80000) return null; // an Excel serial day number, roughly 1954-2119
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ ,T].*)?$/);
  if (m) return ymd(+m[3], +m[2], +m[1]);
  return null;
}

// ---------------------------------------------------------------------------
// The PetroApp "Recharge Requests" Excel
// ---------------------------------------------------------------------------

// Header names each field may have in the export (compared lower-case, letters and
// digits only).  Check against a real file; add a name here if a column is not found.
export const HEADER_ALIASES = {
  request_number: ["requestnumber", "requestno", "request", "requestid", "rechargerequestnumber", "rechargerequestid", "rechargeid", "rechargenumber", "id", "رقمالطلب"],
  amount: ["amount", "rechargeamount", "amountsar", "requestedamount", "value", "total", "totalamount", "المبلغ", "القيمة"],
  status: ["status", "requeststatus", "rechargestatus", "الحالة"],
  entry_date: ["date", "requestdate", "createdat", "createddate", "creationdate", "approvaldate", "approvedat", "approveddate", "rechargedate", "التاريخ", "تاريخالطلب"],
  payment_reference: ["paymentreference", "reference", "referencenumber", "referenceno", "transactionid", "transactionreference", "bankreference", "المرجع", "رقمالمرجع"],
  method: ["paymentmethod", "method", "paymenttype", "طريقةالدفع"],
};
export const REQUIRED_FIELDS = ["request_number", "amount", "status", "entry_date"];
const APPROVED = new Set(["approved", "مقبول", "معتمد", "تمتالموافقة", "مقبولة", "معتمدة"]);

const norm = (v) => String(v ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function cellText(v) {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if (Array.isArray(v.richText)) return v.richText.map(r => r.text).join("");
    if ("result" in v) return cellText(v.result);
    if ("text" in v) return cellText(v.text);
    return "";
  }
  return String(v);
}
const cellValue = (v) => (v && typeof v === "object" && !(v instanceof Date)
  ? ("result" in v ? cellValue(v.result) : cellText(v)) : v);

// Which column holds each field, from a header row: an exact alias, or for the amount a
// header that starts with "amount" ("Amount (SAR)" -> "amountsar" is already an alias).
export function findColumns(headerRow) {
  const heads = headerRow.map(h => norm(cellText(h)));
  const cols = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const free = (i) => i >= 0 && !Object.values(cols).includes(i);
    let i = heads.findIndex((h, j) => aliases.includes(h) && free(j));
    if (i < 0 && field === "amount") i = heads.findIndex((h, j) => h.startsWith("amount") && free(j));
    if (i >= 0) cols[field] = i;
  }
  return cols;
}

// rows: the sheet as arrays of cell values.  The header is the first of the top 10 rows
// that names every required field.
export function parseRechargeRows(rows) {
  let headerIndex = -1;
  let cols = {};
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const c = findColumns(rows[i] || []);
    if (REQUIRED_FIELDS.every(f => f in c)) { headerIndex = i; cols = c; break; }
  }
  if (headerIndex < 0) {
    const best = (rows[0] || []).map(cellText).filter(Boolean);
    const found = findColumns(rows[0] || []);
    return { ok: false, missing: REQUIRED_FIELDS.filter(f => !(f in found)), headers: best };
  }

  const headers = (rows[headerIndex] || []).map(cellText);
  const approved = [];
  const invalid = [];
  let notApproved = 0;
  const statuses = {};
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const get = (f) => (f in cols ? cellValue(r[cols[f]]) : null);
    if (r.every(v => cellText(v).trim() === "")) continue;
    const statusText = cellText(get("status")).trim();
    if (!APPROVED.has(norm(statusText))) {
      notApproved++;
      statuses[statusText || "—"] = (statuses[statusText || "—"] || 0) + 1; // the statuses that were left out
      continue;
    }
    const row = {
      sheetRow: i + 1,
      request_number: cellText(get("request_number")).trim(),
      amount: parseAmount(get("amount")),
      entry_date: parseDate(get("entry_date")),
      payment_reference: cellText(get("payment_reference")).trim() || null,
      method: cellText(get("method")).trim() || null,
    };
    const reasons = [];
    if (!row.request_number) reasons.push("request_number");
    if (row.amount == null || row.amount <= 0) reasons.push("amount");
    if (!row.entry_date) reasons.push("entry_date");
    if (reasons.length) invalid.push({ ...row, reasons });
    else approved.push(row);
  }
  return {
    ok: true,
    columns: Object.fromEntries(Object.entries(cols).map(([f, i]) => [f, headers[i]])),
    approved, invalid, notApproved, statuses,
  };
}

// Splits approved rows into new ones, ones already in the wallet, and repeats in the file.
export function planImport(approved, existingRequestNumbers) {
  const key = (s) => String(s).trim().toLowerCase();
  const existing = new Set(existingRequestNumbers.map(key));
  const seen = new Set();
  const toAdd = [];
  const alreadyIn = [];
  const repeated = [];
  for (const r of approved) {
    const k = key(r.request_number);
    if (existing.has(k)) alreadyIn.push(r);
    else if (seen.has(k)) repeated.push(r);
    else { seen.add(k); toAdd.push(r); }
  }
  const total = toAdd.reduce((s, r) => s + r.amount, 0);
  return { toAdd, alreadyIn, repeated, total: Math.round(total * 100) / 100 };
}

// The sheet with the recharge requests, as arrays of cell values.
export async function readWorkbookRows(file) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const sheets = wb.worksheets.map(ws => {
    const rows = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const vals = row.values; // 1-based
      rows[n - 1] = Array.isArray(vals) ? vals.slice(1) : [];
    });
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    return rows;
  });
  // the first sheet whose header names every required field, else the first sheet
  return sheets.find(rows => parseRechargeRows(rows).ok) || sheets[0] || [];
}

// ---------------------------------------------------------------------------
// Statement helpers
// ---------------------------------------------------------------------------

// Rows between two dates (inclusive), newest first for display.  The running balance
// stays as the database computed it from the opening date.
export function filterStatement(rows, from, to) {
  return rows.filter(r => (!from || r.row_date >= from) && (!to || r.row_date <= to)).slice().reverse();
}

export function statementTotals(rows) {
  const sum = (k) => Math.round(rows.reduce((s, r) => s + Number(r[k] || 0), 0) * 100) / 100;
  return { moneyIn: sum("money_in"), moneyOut: sum("money_out") };
}

// Today in Riyadh, YYYY-MM-DD.
export function riyadhToday(date = new Date()) {
  const d = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Riyadh" }));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// The bell: one low-balance note per day at most, keyed by date and rounded days left.
export function lowBalanceNote(summary) {
  if (!summary?.has_opening || !summary.is_low) return null;
  return {
    key: `${summary.today}:${summary.days_left ?? "x"}`,
    balance: Number(summary.balance),
    daysLeft: summary.days_left == null ? null : Number(summary.days_left),
    threshold: summary.low_days_threshold,
    loadedTo: summary.invoices_loaded_to,
  };
}

// ---------------------------------------------------------------------------
// Overview: periods, formats, the project cost split, the settlement export
// ---------------------------------------------------------------------------

// The cost split per project / person, the settlements and the outstanding advances.
export const loadCostSplit = (from, to) => sb.rpc("petroapp_cost_split", { p_from: from, p_to: to, p_provider: PROVIDER });

// The advances not settled yet, one row per invoice; useType null = every use type.
export const loadOutstandingInvoices = (useType = null) =>
  sb.rpc("petroapp_outstanding_invoices", { p_use_type: useType, p_provider: PROVIDER });

// The outstanding view for one use type (null = all): the month rows, oldest first, and
// the total.  The database sends every month x use type row plus the subtotals (null =
// "every"), so the people are counted once whichever filter is picked.
export function outstandingView(rows, useType = null) {
  const list = (rows || []).map(r => ({ ...r, count: Number(r.count), sar: Number(r.sar), waiting: Number(r.waiting), people: Number(r.people), oldest_days: Number(r.oldest_days) }));
  const pick = (r) => (useType == null ? r.use_type == null : r.use_type === useType);
  return {
    months: list.filter(r => r.month != null && pick(r)).sort((a, b) => (a.month < b.month ? -1 : 1)),
    total: list.find(r => r.month == null && pick(r)) || null,
    useTypes: list.filter(r => r.month == null && r.use_type != null).sort((a, b) => b.sar - a.sar).map(r => ({ useType: r.use_type, count: r.count, sar: r.sar })),
  };
}

// "2026-09" -> { y: 2026, m: 9 }
export const monthParts = (ym) => ({ y: Number(ym.slice(0, 4)), m: Number(ym.slice(5, 7)) });


const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Half-month periods (1–15, 16–end) and whole months, newest first, from the opening
// date's month up to today.  Each: { key, kind, from, to, y, m, half }.
export function walletPeriods(openingDate, today) {
  if (!openingDate || !today) return [];
  const out = [];
  let y = Number(today.slice(0, 4)); let m = Number(today.slice(5, 7));
  const stopY = Number(openingDate.slice(0, 4)); const stopM = Number(openingDate.slice(5, 7));
  while (y > stopY || (y === stopY && m >= stopM)) {
    const end = lastDay(y, m);
    const halves = [
      { half: 2, from: isoOf(y, m, 16), to: isoOf(y, m, end) },
      { half: 1, from: isoOf(y, m, 1), to: isoOf(y, m, 15) },
    ].filter(h => h.from <= today && h.to >= openingDate);
    for (const h of halves) out.push({ key: `h:${h.from}`, kind: "half", y, m, ...h });
    out.push({ key: `m:${isoOf(y, m, 1)}`, kind: "month", y, m, half: null, from: isoOf(y, m, 1), to: isoOf(y, m, end) });
    m -= 1; if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

// The half-month period a date falls in.
export const periodOf = (date) => (Number(date.slice(8, 10)) <= 15 ? `h:${date.slice(0, 8)}01` : `h:${date.slice(0, 8)}16`);

const dateLocale = (lang) => (lang === "ar" ? "ar-u-nu-latn" : "en-GB");
// "27 Nov 2026" / "27 نوفمبر 2026": one date format everywhere, Latin digits.
export function fmtDate(v, lang) {
  if (!v) return "—";
  return new Date(`${String(v).slice(0, 10)}T00:00:00Z`).toLocaleDateString(dateLocale(lang), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
export function fmtDayMonth(v, lang) {
  return new Date(`${String(v).slice(0, 10)}T00:00:00Z`).toLocaleDateString(dateLocale(lang), { day: "numeric", month: "short", timeZone: "UTC" });
}
export function fmtMonth(y, m, lang) {
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(dateLocale(lang), { month: "long", year: "numeric", timeZone: "UTC" });
}
// Whole riyals for the cards: "12,345".
export function fmtWhole(v) {
  const n = Number(v);
  if (v == null || v === "" || Number.isNaN(n)) return "—";
  return "‎" + Math.round(n).toLocaleString("en-US");
}
export const fmtPct = (part, whole) => (Number(whole) > 0 ? `${Math.round((Number(part) / Number(whole)) * 100)}%` : "—");

// Balance at the end of each day from..to (the statement's running balance), and the
// recharges in that window, for the balance chart.
export function balanceSeries(statement, from, to) {
  const rows = (statement || []).slice().sort((a, b) => (a.row_date < b.row_date ? -1 : a.row_date > b.row_date ? 1 : 0));
  const points = [];
  let i = 0; let last = null;
  for (let d = from; d <= to; d = addOneDay(d)) {
    while (i < rows.length && rows[i].row_date <= d) { last = Number(rows[i].running_balance); i++; }
    if (last != null) points.push({ date: d, balance: last });
  }
  const recharges = rows.filter(r => r.row_kind === "recharge" && r.row_date >= from && r.row_date <= to)
    .map(r => ({ date: r.row_date, amount: Number(r.money_in), request: r.request_number }));
  return { points, recharges };
}
function addOneDay(s) {
  const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export const SETTLEMENT_STATUSES = ["overdue", "waiting", "settled"];
// Overdue first, then the most still owed.
export function sortPeople(people) {
  const rank = { overdue: 0, waiting: 1, settled: 2 };
  return (people || []).slice().sort((a, b) => (rank[a.status] - rank[b.status]) || (b.remaining - a.remaining) || (b.fuel - a.fuel));
}

// One sheet, numbers as numbers (2 decimals), the header row styled like the Invoices export.
export async function downloadXlsx(fileName, sheetName, columns, rows) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = columns.map(c => ({ header: c.header, key: c.key, width: c.width || 16, style: c.money ? { numFmt: "#,##0.00" } : {} }));
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4D3D" } };
  for (const r of rows) ws.addRow(r);
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------
// Period summary: what the wallet held at the start of a date range, what came in,
// what went out, and what it held at the end.  Worked out from the statement, so it
// always agrees with the running balance.
// ---------------------------------------------------------------------------
const money = (n) => Math.round(n * 100) / 100;

// Sums are kept in thousandths (whole numbers): long decimal sums drift, and some costs have 3 decimals.
const cents = (v) => Math.round(Number(v || 0) * 1000);
export function periodSummary(statement, from, to, loadedTo) {
  const rows = (statement || []).slice().sort((a, b) => (a.row_date < b.row_date ? -1 : a.row_date > b.row_date ? 1 : 0));
  let opening = 0; let recharged = 0; let adjustments = 0; let spent = 0; let invoices = 0; let services = 0; let serviceCount = 0;
  for (const r of rows) {
    const inn = cents(r.money_in); const out = cents(r.money_out);
    if (r.row_date < from) { opening = cents(r.running_balance); continue; }
    if (r.row_date > to) break;
    if (r.row_kind === "opening_balance") opening += inn - out; // the wallet starts inside the range
    else if (r.row_kind === "recharge") recharged += inn;
    else if (r.row_kind === "adjustment") adjustments += inn - out;
    else if (r.row_kind === "invoices") { spent += out; invoices += Number(r.invoice_count || 0); }
    else if (r.row_kind === "services") { spent += out; services += out; serviceCount += 1; }
  }
  const end = loadedTo && loadedTo < to ? loadedTo : to;
  const days = end >= from ? Math.round((new Date(`${end}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000) + 1 : 0;
  return {
    from, to, opening: opening / 1000, recharged: recharged / 1000, adjustments: adjustments / 1000, spent: spent / 1000, invoices,
    fuel: (spent - services) / 1000, services: services / 1000, serviceCount,
    closing: (opening + recharged + adjustments - spent) / 1000, days, avg: days ? money(spent / 1000 / days) : null, partial: !!loadedTo && loadedTo < to,
  };
}

// The last n periods of one kind ("half" or "month") up to today, oldest first.
export function comparePeriods(statement, periods, kind, n, loadedTo) {
  return periods.filter(p => p.kind === kind).slice(0, n).reverse()
    .map(p => ({ ...p, ...periodSummary(statement, p.from, p.to, loadedTo) }));
}

// A custom range kept inside opening date .. today, from <= to.
export function clampRange(from, to, openingDate, today) {
  let f = from || openingDate; let tt = to || today;
  if (f < openingDate) f = openingDate;
  if (tt > today) tt = today;
  if (f > tt) [f, tt] = [tt, f];
  return { from: f, to: tt };
}
