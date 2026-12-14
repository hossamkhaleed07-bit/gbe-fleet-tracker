// Editing a recharge (069), the page side: which fields the dialog sends, the "redo the check"
// warning, the opening card with its correction, and the Excel "Edit History" sheet.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { checksAfter, historyByEntry, rechargeChanges, rechargesView } from "./petroWalletData";
import { addEditHistorySheet, editHistoryRows, riyadhStamp } from "./petroWalletEditHistory";
import { ERROR_CODES } from "./petroWallet";

const RECHARGE = { id: "r1", entry_type: "recharge", amount: 2500, entry_date: "2026-12-01", request_number: "1254304", payment_reference: "PI1DTG0Y6HCR", method: "Al Rajhi bank" };
const same = { amount: 2500, entry_date: "2026-12-01", request_number: "1254304", payment_reference: "PI1DTG0Y6HCR", method: "Al Rajhi bank" };

describe("rechargeChanges: only what really changed", () => {
  it("nothing when the form is the same (spaces and cents ignored)", () => {
    expect(rechargeChanges(RECHARGE, same)).toEqual({});
    expect(rechargeChanges(RECHARGE, { ...same, amount: 2500.001, request_number: " 1254304 ", method: "Al Rajhi bank  " })).toEqual({});
  });
  it("the changed fields, tidied", () => {
    expect(rechargeChanges(RECHARGE, { ...same, amount: 2600.5, entry_date: "2026-11-30", payment_reference: " PI-NEW " }))
      .toEqual({ amount: 2600.5, entry_date: "2026-11-30", payment_reference: "PI-NEW" });
    expect(rechargeChanges({ ...RECHARGE, method: null }, { ...same, method: "" })).toEqual({});
    expect(rechargeChanges(RECHARGE, { ...same, method: "" })).toEqual({ method: "" });
  });
});

describe("checksAfter: which reconciliation checks an edit affects", () => {
  const checks = [{ checked_on: "2026-12-05" }, { checked_on: "2026-11-20" }, { checked_on: "2026-12-14" }];
  it("on or after the earlier of the old and new date", () => {
    expect(checksAfter(checks, "2026-12-01", "2026-12-01")).toEqual({ count: 2, first: "2026-12-05" });
    expect(checksAfter(checks, "2026-12-01", "2026-11-15")).toEqual({ count: 3, first: "2026-11-20" });
    expect(checksAfter(checks, "2026-12-15")).toEqual({ count: 0, first: null });
    expect(checksAfter([], "2026-12-01")).toEqual({ count: 0, first: null });
  });
});

describe("opening card", () => {
  const entries = [
    { id: "o", entry_type: "opening_balance", amount: "18245.95", entry_date: "2026-11-01" },
    { id: "c", entry_type: "adjustment", amount: "399.26", entry_date: "2026-11-01", opening_correction: true },
    { id: "f", entry_type: "adjustment", amount: "-34.50", entry_date: "2026-11-01", opening_correction: false },
  ];
  it("adds the marked correction only: 18,245.95 + 399.26 = 18,645.21", () => {
    expect(rechargesView(entries, "2026-12-01", "2026-12-15").opening)
      .toMatchObject({ amount: 18245.95, correction: 399.26, corrections: 1, total: 18645.21, date: "2026-11-01" });
  });
  it("before 069 (no flag): the opening alone", () => {
    expect(rechargesView(entries.map(({ opening_correction, ...e }) => e), "2026-12-01", "2026-12-15").opening)
      .toMatchObject({ amount: 18245.95, correction: 0, total: 18245.95 });
  });
});

describe("Edit History sheet", () => {
  const entries = [RECHARGE, { id: "r0", entry_type: "recharge", amount: 32318, entry_date: "2026-11-08", request_number: "1195493" }];
  const history = [
    { id: 1, entry_id: "r0", changed_at: "2026-12-14T09:00:00Z", changed_by_email: "SQL: postgres", field: "created_by_email", old_value: "hossam@gbe.sa", new_value: "hossam@gbe.sa.com", reason: "069: mistyped email" },
    { id: 2, entry_id: "r1", changed_at: "2026-12-15T21:30:00Z", changed_by_email: "admin@gbe.sa", field: "amount", old_value: "2500.00", new_value: "2600.00", reason: "PetroApp shows 2,600" },
    { id: 3, entry_id: "r0", changed_at: "2026-11-10T08:00:00Z", changed_by_email: "admin@gbe.sa", field: "method", old_value: null, new_value: "SADAD", reason: "x" },
  ];
  it("Riyadh time; rows made in the period or of an entry dated in it", () => {
    expect(riyadhStamp("2026-12-15T21:30:00Z")).toBe("2026-12-16 00:30");
    const rows = editHistoryRows(history, entries, "2026-12-01", "2026-12-15");
    // id 1: made on 14 Dec; id 2: made on 16 Dec (Riyadh) but its recharge is dated 1 Dec; id 3: neither
    expect(rows.map(r => [r.changedAt, r.request, r.field, r.oldValue, r.newValue])).toEqual([
      ["2026-12-14 12:00", "1195493", "Added By", "hossam@gbe.sa", "hossam@gbe.sa.com"],
      ["2026-12-16 00:30", "1254304", "Amount", "2500.00", "2600.00"],
    ]);
    expect(historyByEntry(history).get("r0").map(h => h.id)).toEqual([1, 3]);
  });
  it("is written with its header, or says there were no edits", async () => {
    const wb = new ExcelJS.Workbook();
    addEditHistorySheet(wb, editHistoryRows(history, entries, "2026-12-01", "2026-12-15"), { from: "2026-12-01", to: "2026-12-15", at: "now", by: "me" });
    const ws = wb.getWorksheet("Edit History");
    expect(ws.getRow(6).values.slice(1)).toEqual(["Changed At (Riyadh)", "Changed By", "Entry Type", "Entry Date", "Request Number", "Field", "Old Value", "New Value", "Reason"]);
    expect(ws.getRow(8).values.slice(1)).toEqual(["2026-12-16 00:30", "admin@gbe.sa", "Recharge", "2026-12-01", "1254304", "Amount", "2500.00", "2600.00", "PetroApp shows 2,600"]);
    const empty = new ExcelJS.Workbook();
    addEditHistorySheet(empty, [], { from: "2026-12-01", to: "2026-12-15", at: "now" });
    expect(empty.getWorksheet("Edit History").getCell("A7").value).toBe("No edits in this period.");
  });
});

it("every new database code has a message", () => {
  for (const c of ["PETRO_WALLET_ONLY_RECHARGE_EDITABLE", "PETRO_WALLET_EDIT_NOTHING_CHANGED", "PETRO_WALLET_EDIT_BAD_FIELD", "PETRO_WALLET_ENTRY_NOT_FOUND", "PETRO_WALLET_NOT_OPENING_CORRECTION"]) {
    expect(ERROR_CODES).toContain(c);
  }
});
