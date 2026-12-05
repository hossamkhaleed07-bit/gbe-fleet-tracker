// "Fuel & Invoice Management" module — field definitions and small helpers.
// Standalone from the rest of the app's fuel/attendance business logic on
// purpose (a completely separate module per the request that created it).
//
// Column order, the Cost/Amount/VAT formula, and the DA Name lookup all
// match the real source file ("Fuels Master Sheet 2026.xlsx", "September"
// sheet) inspected for this module — not guessed.

// Column order is significant — it's the exact order in the source sheet,
// and both the Entries and Data Base pages render columns in this order.
// "Batch" (18th field) exists in the real sheet after Remarks even though
// it wasn't in the original 17-field spec — added once the real file was
// inspected, currently unused/empty in every real row.
export const FUEL_INVOICE_FIELDS = [
  { key: "data_source", label: "Data Source", type: "select" },
  { key: "invoice_number", label: "Invoice Number", type: "text" },
  { key: "internal_number", label: "Internal number", type: "text" },
  { key: "fuel_type", label: "Type of fuel", type: "select" },
  { key: "cost", label: "Cost", type: "currency" },
  { key: "amount", label: "Amount", type: "computed" },
  { key: "vat", label: "VAT", type: "computed" },
  { key: "user_name", label: "User Name", type: "text" },
  { key: "entry_date", label: "Date", type: "date" },
  { key: "card_type", label: "Card Type", type: "select" },
  { key: "status", label: "Status", type: "select" },
  { key: "use_type", label: "Use type", type: "select" },
  { key: "branch", label: "Branch", type: "select" },
  { key: "nid", label: "NID", type: "text" },
  { key: "da_name", label: "DA Name", type: "lookup" },
  { key: "deduction_code", label: "Deduction code", type: "text" },
  { key: "remarks", label: "Remarks", type: "longtext" },
  { key: "batch", label: "Batch", type: "text" },
];

export const SELECT_FIELD_KEYS = FUEL_INVOICE_FIELDS.filter(f => f.type === "select").map(f => f.key);

// The exact 17-column order of the original source sheet (everything
// except "Batch", the 18th field discovered only once the real file was
// inspected, which isn't part of her copy range) — bulk paste maps pasted
// columns positionally against this list, starting from whichever column
// the paste's anchor cell is in.
export const PASTE_FIELD_ORDER = FUEL_INVOICE_FIELDS.filter(f => f.key !== "batch").map(f => f.key);

// Accepts the sheet's own DD/M/YYYY display format (confirmed from the real
// file — see 047's seed migration) as well as ISO, since a pasted Date
// column could come from either depending on the cell's own format.
export function parsePastedDate(raw) {
  const s = (raw || "").toString().trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) {
    let [, d, mo, y] = m;
    if (y.length === 2) y = "20" + y;
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return null;
}

// Strips currency symbols/thousands separators a pasted numeric cell might
// carry (e.g. "1,234.50" or "SAR 100") down to a plain parseable number.
export function parsePastedNumber(raw) {
  const s = (raw ?? "").toString().replace(/[^\d.-]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function emptyFuelInvoiceForm() {
  const form = {};
  for (const f of FUEL_INVOICE_FIELDS) form[f.key] = "";
  return form;
}

// Source sheet's own formula: Cost is VAT-inclusive; Amount is the net
// pre-VAT amount backed out at Saudi Arabia's 15% VAT rate, VAT is the
// remainder — confirmed from the actual workbook (=Cost/1.15, =Cost-Amount
// on every row), not assumed. Kept as a single helper so both the modal
// (on save) and any future recompute always agree.
export function computeAmountVat(cost) {
  const c = Number(cost);
  if (!Number.isFinite(c)) return { amount: null, vat: null };
  const amount = c / 1.15;
  return { amount, vat: c - amount };
}

// No company-specific option lists were provided for most select fields
// (Type of fuel / Card Type / Branch) — rather than invent business
// categories, each field's picklist is whatever distinct values already
// exist in the table, growing as someone types a new one ("+ Add new
// value"), same idea as Airtable's own "create option". Data Source /
// Status / Use type DO have a real, fixed, exhaustive set of values found
// in the source sheet, though — see FIXED_OPTIONS below.
export function distinctValues(records, key) {
  const seen = new Set(FIXED_OPTIONS[key] || []);
  for (const r of records) {
    const v = (r[key] || "").toString().trim();
    if (v) seen.add(v);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

// Exact values found in the real sheet for these 3 fields (Data Source: 2,
// Status: 3, Use type: 7) — seeded so the dropdown always offers the full
// real set even before any record using a given value has been loaded/typed.
export const FIXED_OPTIONS = {
  data_source: ["PetroApp", "Futurehub"],
  status: ["Added", "Being Processed", "Not Required"],
  use_type: ["DA Use", "FDP use", "GBE Vehicle", "JDL Vehicle", "LH use", "Management Use", "SUP Use"],
};

// Deterministic color per string (stable hash → one of the app's existing 6
// badge hues) — the fallback used for select fields with no fixed palette
// (Type of fuel / Card Type / Branch), so the same typed value always
// renders the same color everywhere even though its option list can grow.
const COLOR_KEYS = ["c-blue", "c-green", "c-purple", "c-orange", "c-cyan", "c-pink"];
export function stringColorKey(value) {
  const v = (value || "").toString();
  if (!v) return null;
  let hash = 0;
  for (let i = 0; i < v.length; i++) hash = (hash * 31 + v.charCodeAt(i)) >>> 0;
  return COLOR_KEYS[hash % COLOR_KEYS.length];
}

// Explicit color per value for Data Source / Status / Use type, matching
// (as closely as the app's existing 6-hue design-system palette allows) the
// colors already used for these dropdowns in the source Google Sheet
// screenshot — a best-effort approximation using the app's own tokens
// rather than introducing brand-new arbitrary hex colors. Anything not
// listed here (a newly-typed value, or any other select field) falls back
// to the generic hash above.
const FIXED_COLORS = {
  data_source: { PetroApp: "c-purple", Futurehub: "c-pink" },
  status: { "Being Processed": "c-orange", Added: "c-green" }, // "Not Required" intentionally left neutral/gray, not one of the 6 hues
  use_type: {
    "LH use": "c-purple", "FDP use": "c-blue", "GBE Vehicle": "c-green",
    "JDL Vehicle": "c-orange", "DA Use": "c-pink",
  },
};
export function fieldColorKey(fieldKey, value) {
  if (!value) return null;
  const fixed = FIXED_COLORS[fieldKey]?.[value];
  if (fixed) return fixed;
  if (fieldKey === "status" && value === "Not Required") return "neutral";
  return stringColorKey(value);
}

export function money(v) {
  return v == null || v === "" ? "—" : `${Number(v).toFixed(2)} SAR`;
}

// Thousands-grouped variant used only for the grid's Total Cost summary bar
// (a large running total is much easier to read with grouping — the
// per-cell `money()` above is left exactly as-is since it isn't part of
// this request).
export function moneyGrouped(v) {
  const n = Number(v) || 0;
  return `SAR ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Manual per-row highlight (right-click the row number → pick a color).
// Reuses the app's existing 7 badge hues (see dashboard-base.css --c-*-bg/
// ink tokens) instead of introducing new arbitrary colors, so it reads as
// part of the same design system as every other colored pill in the app.
export const ROW_COLOR_OPTIONS = [
  { key: "red", label: "Red" },
  { key: "orange", label: "Orange" },
  { key: "green", label: "Green" },
  { key: "cyan", label: "Cyan" },
  { key: "blue", label: "Blue" },
  { key: "purple", label: "Purple" },
  { key: "pink", label: "Pink" },
];

// ---- Invoices: required fields, the unique key and database-computed columns ----

// A row is only saved to the database once it has all four (migration 054
// enforces the first three with CHECK constraints, 067 the status).
export const REQUIRED_FIELD_KEYS = ["data_source", "invoice_number", "entry_date", "status"];

// The only statuses an invoice can have (067: required, no default).
export const STATUS_OPTIONS = FIXED_OPTIONS.status;

// A pasted or typed status in its exact stored spelling: case and extra spaces
// do not matter ("added ", "BEING  PROCESSED"). Anything else comes back as it
// was, so the row shows as incomplete instead of being saved with a wrong value.
export function normalizeStatus(value) {
  const v = String(value ?? "").trim();
  if (!v) return null;
  const folded = v.replace(/\s+/g, " ").toLowerCase();
  return STATUS_OPTIONS.find(s => s.toLowerCase() === folded) ?? v;
}

// Status filter value meaning "no status, or not one of the three".
export const NO_STATUS_FILTER = "__no_status__";

export function hasValidStatus(row) {
  return STATUS_OPTIONS.includes(row?.status);
}

// Does a row pass a select filter? NO_STATUS_FILTER on the status column
// matches rows without a valid status.
export function matchesFieldFilter(row, key, value) {
  if (!value) return true;
  if (key === "status" && value === NO_STATUS_FILTER) return !hasValidStatus(row);
  return (row?.[key] || "") === value;
}

// Right-click -> Set status: the same rows with the status set. A row that
// already has that status, or a blank row nobody has typed in yet, comes back
// as the same object, so nothing is saved for it.
export function withStatus(rows, status) {
  if (!STATUS_OPTIONS.includes(status)) throw new Error(`Unknown status: ${status}`);
  return rows.map(r => (!r || r.status === status || (!r.id && isBlankRow(r)) ? r : { ...r, status }));
}

// Columns the DATABASE computes. They come back from select("*") but must never
// be sent on insert/update (Postgres rejects a value for a generated column).
export const GENERATED_COLUMNS = ["invoice_month"];

// Required fields that are empty. A status that is not one of the three counts
// as missing too (the database would refuse it).
export function missingRequiredFields(row) {
  return REQUIRED_FIELD_KEYS.filter(k => {
    if (k === "status") return !hasValidStatus(row);
    const v = row?.[k];
    return v === null || v === undefined || String(v).trim() === "";
  });
}

// Fields a user types (everything except the derived ones).
const TYPED_KEYS = FUEL_INVOICE_FIELDS
  .filter(f => !["computed", "lookup"].includes(f.type) && f.key !== "batch")
  .map(f => f.key);

export function isBlankRow(row) {
  return TYPED_KEYS.every(k => {
    const v = row?.[k];
    return v === null || v === undefined || String(v).trim() === "";
  });
}

// Same identity the database's unique key uses: data source + invoice number +
// month of the invoice date. Used to tell which pasted rows were added and which
// were skipped as duplicates, and to avoid showing a just-inserted row twice.
export function invoiceKey(row) {
  const src = String(row?.data_source ?? "").trim();
  const inv = String(row?.invoice_number ?? "").trim();
  const month = String(row?.entry_date ?? "").slice(0, 7);
  return `${src}|${inv}|${month}`;
}
