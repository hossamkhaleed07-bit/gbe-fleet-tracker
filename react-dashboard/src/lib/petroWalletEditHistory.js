// The "Edit History" sheet of the PetroApp Wallet workbook (069): every change to an entry
// that falls in the period, from the database's edit history.  Kept apart from
// petroWalletExport.js so the export only needs one line to add it.

const GREEN = "FF1F4D3D";  // same as petroWalletExport.js
const HEAD_ROW = 6;
const FIELD_LABEL = {
  amount: "Amount", entry_date: "Date", request_number: "Request Number", payment_reference: "Payment Reference", method: "Payment Method",
  opening_correction: "Opening Balance Correction", created_by: "User", created_by_email: "Added By",
};
const TYPE_LABEL = { opening_balance: "Opening Balance", recharge: "Recharge", adjustment: "Adjustment" };

// "2026-12-14T07:09:32Z" -> "2026-12-14 10:09" (Riyadh, UTC+3)
export const riyadhStamp = (ts) => new Date(new Date(ts).getTime() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ");

// The edits of the period: made in the period (Riyadh day) or of an entry dated in it.
// Oldest first.
export function editHistoryRows(history, entries, from, to) {
  const byId = new Map((entries || []).map(e => [e.id, e]));
  return (history || [])
    .map(h => ({ h, e: byId.get(h.entry_id), day: riyadhStamp(h.changed_at).slice(0, 10) }))
    .filter(({ e, day }) => (day >= from && day <= to) || (e && e.entry_date >= from && e.entry_date <= to))
    .sort((a, b) => String(a.h.changed_at).localeCompare(String(b.h.changed_at)) || Number(a.h.id) - Number(b.h.id))
    .map(({ h, e }) => ({
      changedAt: riyadhStamp(h.changed_at), by: h.changed_by_email || "", type: TYPE_LABEL[e?.entry_type] || "", entryDate: e?.entry_date || "",
      request: e?.request_number || "", field: FIELD_LABEL[h.field] || h.field, oldValue: h.old_value ?? "", newValue: h.new_value ?? "", reason: h.reason,
    }));
}

const COLS = [
  { header: "Changed At (Riyadh)", key: "changedAt", width: 18 }, { header: "Changed By", key: "by", width: 26 },
  { header: "Entry Type", key: "type", width: 13 }, { header: "Entry Date", key: "entryDate", width: 12 },
  { header: "Request Number", key: "request", width: 16 }, { header: "Field", key: "field", width: 18 },
  { header: "Old Value", key: "oldValue", width: 20 }, { header: "New Value", key: "newValue", width: 20 },
  { header: "Reason", key: "reason", width: 60 },
];

// Adds the sheet (same title block as the other sheets).  meta: { from, to, by, at }.
export function addEditHistorySheet(wb, rows, meta) {
  const ws = wb.addWorksheet("Edit History", { views: [{ state: "frozen", ySplit: HEAD_ROW }] });
  ws.getCell("A1").value = "GBE Logistics"; ws.getCell("A1").font = { bold: true, size: 14, color: { argb: GREEN } };
  ws.getCell("A2").value = "Edit History (every change to a wallet entry, with its reason)"; ws.getCell("A2").font = { bold: true, size: 12 };
  ws.getCell("A3").value = `Period: ${meta.from} to ${meta.to}`;
  ws.getCell("A4").value = `Exported: ${meta.at}${meta.by ? ` by ${meta.by}` : ""}`;
  for (const a of ["A3", "A4"]) ws.getCell(a).font = { color: { argb: "FF555555" } };
  COLS.forEach((c, i) => {
    ws.getColumn(i + 1).width = c.width;
    const h = ws.getCell(HEAD_ROW, i + 1);
    h.value = c.header;
    h.font = { bold: true, color: { argb: "FFFFFFFF" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    h.alignment = { vertical: "middle", wrapText: true };
  });
  ws.getRow(HEAD_ROW).height = 30;
  let r = HEAD_ROW;
  for (const row of rows) {
    r += 1;
    COLS.forEach((c, i) => {
      const cell = ws.getCell(r, i + 1);
      cell.value = row[c.key] === "" ? null : row[c.key];
      cell.numFmt = "@";                      // values stay exactly as stored (text)
      if (c.key === "reason") cell.alignment = { wrapText: true, vertical: "top" };
    });
  }
  if (rows.length) ws.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: r, column: COLS.length } };
  else ws.getCell(HEAD_ROW + 1, 1).value = "No edits in this period.";
  return ws;
}
