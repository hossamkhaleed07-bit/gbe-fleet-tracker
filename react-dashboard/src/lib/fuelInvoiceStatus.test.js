// Invoices: status is required (067). The grid's rules for it: which rows are
// incomplete, how a pasted status is read, the "No status" filter and the
// right-click "Set status".  Synthetic rows only.
import { describe, expect, it } from "vitest";
import {
  REQUIRED_FIELD_KEYS, STATUS_OPTIONS, NO_STATUS_FILTER,
  missingRequiredFields, normalizeStatus, hasValidStatus, matchesFieldFilter, withStatus,
} from "./fuelInvoice";
import { makeSelectDsgColumn } from "../components/fuelInvoiceDsgColumns";
import { translations } from "./i18n";

const full = { data_source: "PetroApp", invoice_number: "INV-1", entry_date: "2026-12-01", status: "Added" };

describe("status is a required field", () => {
  it("is required with data source, invoice number and date", () => {
    expect(REQUIRED_FIELD_KEYS).toEqual(["data_source", "invoice_number", "entry_date", "status"]);
    expect(STATUS_OPTIONS).toEqual(["Added", "Being Processed", "Not Required"]);
  });

  it("a row with no status, or a status that is not one of the three, is incomplete", () => {
    expect(missingRequiredFields(full)).toEqual([]);
    expect(missingRequiredFields({ ...full, status: null })).toEqual(["status"]);
    expect(missingRequiredFields({ ...full, status: "  " })).toEqual(["status"]);
    expect(missingRequiredFields({ ...full, status: "Pending" })).toEqual(["status"]);
    expect(missingRequiredFields({ ...full, status: "added" })).toEqual(["status"]);
    expect(missingRequiredFields({})).toEqual(REQUIRED_FIELD_KEYS);
  });
});

describe("a pasted status", () => {
  it("is read whatever its case or spaces", () => {
    expect(normalizeStatus("added")).toBe("Added");
    expect(normalizeStatus("  BEING   processed ")).toBe("Being Processed");
    expect(normalizeStatus("not required")).toBe("Not Required");
  });

  it("anything else stays as typed (the row stays incomplete); empty is null", () => {
    expect(normalizeStatus("Pending")).toBe("Pending");
    expect(normalizeStatus("")).toBeNull();
    expect(normalizeStatus("   ")).toBeNull();
    expect(normalizeStatus(null)).toBeNull();
  });

  it("the Status column uses it when pasting; other select columns only trim", () => {
    const status = makeSelectDsgColumn("status", () => STATUS_OPTIONS, normalizeStatus);
    expect(status.pasteValue({ value: "added " })).toBe("Added");
    const branch = makeSelectDsgColumn("branch", () => []);
    expect(branch.pasteValue({ value: " added " })).toBe("added");
    expect(branch.pasteValue({ value: "  " })).toBeNull();
  });
});

describe("the No status filter", () => {
  const rows = [
    { id: 1, status: "Added" },
    { id: 2, status: null },
    { id: 3, status: "" },
    { id: 4, status: "Pending" },
    { id: 5, status: "Being Processed" },
  ];

  it("finds the invoices without a valid status", () => {
    expect(rows.filter(r => matchesFieldFilter(r, "status", NO_STATUS_FILTER)).map(r => r.id)).toEqual([2, 3, 4]);
    expect(rows.filter(r => !hasValidStatus(r)).map(r => r.id)).toEqual([2, 3, 4]);
  });

  it("a normal value still matches exactly, and no filter matches everything", () => {
    expect(rows.filter(r => matchesFieldFilter(r, "status", "Added")).map(r => r.id)).toEqual([1]);
    expect(rows.filter(r => matchesFieldFilter(r, "status", "")).length).toBe(5);
    expect(matchesFieldFilter({ branch: "FDP" }, "branch", "FDP")).toBe(true);
    expect(matchesFieldFilter({ branch: NO_STATUS_FILTER }, "branch", NO_STATUS_FILTER)).toBe(true); // only Status has the special value
  });
});

describe("right-click Set status", () => {
  it("sets the status on every selected row", () => {
    const rows = [{ id: 1, status: null }, { id: 2, status: "Being Processed" }, { __tempId: "t1", invoice_number: "X" }];
    const out = withStatus(rows, "Added");
    expect(out.map(r => r.status)).toEqual(["Added", "Added", "Added"]);
    expect(rows[0].status).toBeNull(); // the input is not changed
  });

  it("leaves rows that already have it, and blank new rows, as the same object (nothing to save)", () => {
    const same = { id: 1, status: "Added" };
    const blank = { __tempId: "t2" };
    const out = withStatus([same, blank], "Added");
    expect(out[0]).toBe(same);
    expect(out[1]).toBe(blank);
  });

  it("only accepts the three statuses", () => {
    expect(() => withStatus([{ id: 1 }], "Pending")).toThrow(/Unknown status/);
  });
});

describe("messages", () => {
  it("both languages name the status as required and have the No status filter", () => {
    const ar = translations.ar.fuelInvoice;
    const en = translations.en.fuelInvoice;
    expect(ar.requiredFields).toContain("الحالة");
    expect(ar.requiredSavedRows).toContain("الحالة");
    expect(ar.incompleteHint).toContain("الحالة");
    expect(en.requiredFields).toContain("status");
    expect(en.requiredSavedRows).toContain("status");
    expect(en.incompleteHint).toContain("status");
    expect(ar.noStatusFilter).toContain("{n}");
    expect(en.noStatusFilter).toContain("{n}");
  });
});
