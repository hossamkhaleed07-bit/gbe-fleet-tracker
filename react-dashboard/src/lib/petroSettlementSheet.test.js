import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  buildSettlementSheet, defaultPeriod, groupOf, importPayload, makePeriod, periodWarnings, planSettlementImport, readSettlementSheet,
  selectionItems, settlementFingerprint, settlementPeriods, settlementSelection,
} from "./petroSettlementSheet";

let n = 0;
const inv = (o) => ({ id: `id-${++n}`, data_source: "PetroApp", invoice_number: String(120000000 + n), internal_number: "GBE-CRD-35", fuel_type: "91",
  cost: 40, amount: 34.783, vat: 5.217, user_name: "SUP - x", card_type: "Supervisor", status: "Being Processed", use_type: "DA Use",
  branch: "GBE-CRD-35", nid: "2000000001", da_name: "Driver One", deduction_code: null, ...o });

// December: two drivers on cards, an FDP driver, an LMS driver, a supervisor, one without NID,
// one of 16 Dec, an open one from October, one settled, one company cost.
const rows = [
  inv({ entry_date: "2026-12-02", nid: "2000000001", da_name: "Driver One", cost: 40 }),
  inv({ entry_date: "2026-12-15", nid: "2000000001", da_name: "Driver One", cost: 29.866 }),
  inv({ entry_date: "2026-12-03", nid: "2000000002", da_name: "Driver Two", cost: 60 }),
  inv({ entry_date: "2026-12-05", nid: "2000000003", da_name: "Fdp Driver", use_type: "FDP use", branch: "FDP", card_type: "Driver FDP", cost: 20 }),
  inv({ entry_date: "2026-12-06", nid: "2000000004", da_name: "Lms Driver", branch: "LMS", card_type: "DA Use", cost: 30 }),
  inv({ entry_date: "2026-12-07", nid: "2000000005", da_name: "Sup One", use_type: "SUP Use", cost: 70 }),
  inv({ entry_date: "2026-12-08", nid: null, da_name: null, cost: 15 }),
  inv({ entry_date: "2026-12-16", nid: "2000000002", da_name: "Driver Two", cost: 25 }),
  inv({ entry_date: "2026-10-10", nid: "2000000002", da_name: "Driver Two", cost: 11 }),
  inv({ entry_date: "2026-12-04", nid: "2000000001", status: "Added", deduction_code: "GBE-FD-LON-100", cost: 99 }),
  inv({ entry_date: "2026-12-04", nid: "2000000001", status: "Not Required", cost: 88 }),
  inv({ entry_date: "2026-12-04", nid: "2000000009", use_type: "LH use", branch: "ADM", cost: 77 }),
];
const FIRST = makePeriod("first_half", "2026-12");
const END = makePeriod("month_end", "2026-12");

describe("periods", () => {
  it("1-15 and 16-end + supervisors for the whole month", () => {
    expect(FIRST).toMatchObject({ from: "2026-12-01", to: "2026-12-15", supFrom: null, label: "1–15 December 2026" });
    expect(END).toMatchObject({ from: "2026-12-16", to: "2026-12-31", supFrom: "2026-12-01", supTo: "2026-12-31", label: "16–31 December 2026 + supervisors 1–31" });
    expect(makePeriod("month_end", "2027-02").to).toBe("2027-02-28");
  });

  it("from December only; the default is the latest closed half-month", () => {
    expect(settlementPeriods("2026-12-14").map(p => p.key)).toEqual(["first_half:2026-12"]);
    expect(defaultPeriod(settlementPeriods("2026-12-14")).key).toBe("first_half:2026-12");
    expect(defaultPeriod(settlementPeriods("2026-12-16")).key).toBe("first_half:2026-12");
    expect(defaultPeriod(settlementPeriods("2026-12-31")).key).toBe("first_half:2026-12");
    expect(defaultPeriod(settlementPeriods("2027-01-02")).key).toBe("month_end:2026-12");
    expect(settlementPeriods("2027-01-17").map(p => p.key)).toEqual(["month_end:2027-01", "first_half:2027-01", "month_end:2026-12", "first_half:2026-12"]);
    expect(settlementPeriods("2026-11-20").map(p => p.key)).toEqual(["first_half:2026-12"]);
  });

  it("warns when the period is not closed or invoices are not loaded to its end", () => {
    expect(periodWarnings(FIRST, "2026-12-14", "2026-12-13")).toEqual([
      { key: "notClosed", to: "2026-12-15" }, { key: "loadedTo", loadedTo: "2026-12-13", from: "2026-12-14", to: "2026-12-15" }]);
    expect(periodWarnings(FIRST, "2026-12-17", "2026-12-14")).toEqual([{ key: "loadedTo", loadedTo: "2026-12-14", from: "2026-12-15", to: "2026-12-15" }]);
    expect(periodWarnings(FIRST, "2026-12-17", "2026-12-16")).toEqual([]);
  });
});

describe("what a settlement takes", () => {
  it("1-15: drivers of 1-15 only, no SUP Use, no NID apart, older listed", () => {
    const sel = settlementSelection(rows, FIRST);
    expect(sel.groups.map(g => [g.name, g.people.length, g.invoices, g.total])).toEqual([["DA", 2, 3, 129.866], ["FDP", 1, 1, 20], ["LMS", 1, 1, 30]]);
    expect(sel.groups.some(g => g.name === "SUP")).toBe(false);
    expect(sel.missingNid.map(r => r.cost)).toEqual([15]);
    expect(sel.older.map(r => r.entry_date)).toEqual(["2026-10-10"]);
    expect(sel.totals.drivers).toEqual({ people: 4, invoices: 5, total: 179.866 });
    expect(sel.totals.supervisors).toEqual({ people: 0, invoices: 0, total: 0 });
  });

  it("month end: drivers of 16-31 and SUP Use for the whole month", () => {
    const sel = settlementSelection(rows, END);
    expect(sel.groups.map(g => [g.name, g.invoices, g.total])).toEqual([["DA", 1, 25], ["SUP", 1, 70]]);
    expect(sel.older.map(r => r.entry_date)).toEqual(["2026-10-10", "2026-12-02", "2026-12-03", "2026-12-05", "2026-12-06", "2026-12-08", "2026-12-15"]);
  });

  it("groups: cards -> DA, FDP use -> FDP, DA Use on a project -> the project", () => {
    expect(groupOf({ use_type: "DA Use", branch: "gbe-crd-4 " })).toBe("DA");
    expect(groupOf({ use_type: "DA Use", branch: "Supervisor" })).toBe("DA");
    expect(groupOf({ use_type: "FDP use", branch: "FDP" })).toBe("FDP");
    expect(groupOf({ use_type: "DA Use", branch: "LMS" })).toBe("LMS");
    expect(groupOf({ use_type: "SUP Use", branch: "GBE-CRD-4" })).toBe("SUP");
  });
});

async function workbook(period = FIRST, list = rows) {
  const sel = settlementSelection(list, period);
  const fingerprint = await settlementFingerprint(selectionItems(sel));
  const wb = buildSettlementSheet(ExcelJS, sel, { period, exportId: "exp-1", fingerprint, at: "2026-12-16 09:00", by: "admin@gbe.sa", loadedTo: "2026-12-15" });
  return { sel, wb, fingerprint };
}
// Fill Related Code on a Summary sheet, as payroll would: nid -> code.
function fill(wb, group, codes) {
  const ws = wb.getWorksheet(`Summary For ${group}`);
  ws.eachRow((row, i) => { if (i > 1 && codes[row.getCell(1).value] !== undefined) row.getCell(5).value = codes[row.getCell(1).value]; });
}
const roundTrip = async (wb) => readSettlementSheet(ExcelJS, await wb.xlsx.writeBuffer());

describe("the workbook", () => {
  it("sheets like the November file, Info first", async () => {
    const { wb } = await workbook();
    expect(wb.worksheets.map(w => w.name)).toEqual(["Info", "Data For DA", "Summary For DA", "Data For FDP", "Summary For FDP",
      "Data For LMS", "Summary For LMS", "Missing NID", "Older open advances"]);
    const d = wb.getWorksheet("Data For DA");
    expect(d.getRow(1).values.slice(1, 17)).toEqual(["Data Source", "Invoice Number", "Internal number", "Type of fuel", "Cost", "Amount", "VAT",
      "User Name", "Date", "Card Type", "Status", "Use type", "Branch", "NID", "DA Name", "Deduction code"]);
    expect(d.getColumn(17).hidden).toBe(true);
  });

  it("real dates, formulas for the code, counts, sums and totals", async () => {
    const { wb } = await workbook();
    const d = wb.getWorksheet("Data For DA");
    expect(d.getCell("I2").value).toEqual(new Date("2026-12-02T00:00:00Z"));
    expect(d.getCell("I2").numFmt).toBe("yyyy-mm-dd");
    expect(d.getCell("N2").value).toBe("2000000001");
    expect(d.getCell("P2").value.formula).toBe("IFERROR(INDEX('Summary For DA'!$E:$E,MATCH(N2,'Summary For DA'!$A:$A,0))&\"\",\"\")");
    expect(d.getCell("A5").value).toBe("Total");
    expect(d.getCell("E5").value).toMatchObject({ formula: "SUM(E2:E4)", result: 129.866 });
    const s = wb.getWorksheet("Summary For DA");
    expect(s.getRow(1).values.slice(1)).toEqual(["NID", "DA Name", "Number of usage", "Sum of Cost", "Related Code"]);
    expect(s.getCell("C2").value).toMatchObject({ formula: "COUNTIF('Data For DA'!$N$2:$N$4,A2)", result: 2 });
    expect(s.getCell("D2").value).toMatchObject({ formula: "SUMIF('Data For DA'!$N$2:$N$4,A2,'Data For DA'!$E$2:$E$4)", result: 69.866 });
    expect(s.getCell("E2").value).toBeNull();
    expect(s.getCell("E2").fill.fgColor.argb).toBe("FFFFFF00");
    expect(s.getCell("A4").value).toBe("Grand Total");
    expect(s.getCell("D4").value).toMatchObject({ formula: "SUM(D2:D3)", result: 129.866 });
  });

  it("Info: type, period, loaded to, who, export id, fingerprint", async () => {
    const { wb, fingerprint } = await workbook();
    const i = wb.getWorksheet("Info");
    const map = {}; i.eachRow(r => { map[r.getCell(1).value] = r.getCell(2).value; });
    expect(map).toMatchObject({ Settlement: "1–15 December 2026", "Settlement type": "first_half", "Drivers from": "2026-12-01", "Drivers to": "2026-12-15",
      "Invoices loaded up to": "2026-12-15", "Exported by": "admin@gbe.sa", "Export ID": "exp-1", Fingerprint: fingerprint });
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it("month end has a SUP sheet", async () => {
    const { wb } = await workbook(END);
    expect(wb.worksheets.map(w => w.name)).toContain("Summary For SUP");
  });
});

describe("reading a filled workbook and the import plan", () => {
  const used = new Set(["GBE-FD-LON-100"]);

  it("a good file: one code per person, a person without a code skipped", async () => {
    const { wb } = await workbook();
    fill(wb, "DA", { "2000000001": "GBE-FD-LON-200", "2000000002": "gbe-fd-lon-201 " });
    fill(wb, "FDP", { "2000000003": "GBE-FD-LON-202" });
    const file = await roundTrip(wb);
    expect(file.info).toMatchObject({ kind: "first_half", from: "2026-12-01", exportId: "exp-1" });
    expect(await settlementFingerprint(file.groups.flatMap(g => g.rows))).toBe(file.info.fingerprint);
    const plan = planSettlementImport(file, rows, used);
    expect(plan.blocked).toBe(false);
    expect(plan.people.find(p => p.nid === "2000000004")).toMatchObject({ status: "noCode", saveCount: 0 });
    expect(plan.people.find(p => p.nid === "2000000001")).toMatchObject({ status: "ok", code: "GBE-FD-LON-200", fileCount: 2, saveCount: 2, saveTotal: 69.866 });
    expect(plan.totals).toEqual({ codes: 3, invoices: 4, total: 149.866, skipped: 1 });
    const payload = importPayload(plan, file, "2026-12-16", "filled.xlsx");
    expect(payload).toMatchObject({ kind: "first_half", period_from: "2026-12-01", period_to: "2026-12-15", settled_on: "2026-12-16", export_id: "exp-1" });
    expect(payload.rows.find(r => r.nid === "2000000002")).toMatchObject({ code: "GBE-FD-LON-201", cost: 60, group: "DA" });
  });

  it("code format, one code for two people, two codes for one person, a code used before: blocked", async () => {
    const { wb } = await workbook();
    fill(wb, "DA", { "2000000001": "GBE-FD-LON-200", "2000000002": "GBE-FD-LON-200" });
    fill(wb, "FDP", { "2000000003": "GBE-LON-7" });
    fill(wb, "LMS", { "2000000004": "GBE-FD-LON-100" });
    let plan = planSettlementImport(await roundTrip(wb), rows, used);
    const st = Object.fromEntries(plan.people.map(p => [p.nid, p.status]));
    expect(st).toEqual({ "2000000001": "codeTwice", "2000000002": "codeTwice", "2000000003": "badFormat", "2000000004": "used" });
    expect(plan.blocked).toBe(true);

    const two = [...rows, inv({ entry_date: "2026-12-09", nid: "2000000001", branch: "LMS", da_name: "Driver One", cost: 5 })];
    const { wb: wb2 } = await workbook(FIRST, two);
    fill(wb2, "DA", { "2000000001": "GBE-FD-LON-300" });
    fill(wb2, "LMS", { "2000000001": "GBE-FD-LON-301" });
    plan = planSettlementImport(await roundTrip(wb2), two, used);
    expect(plan.people.find(p => p.nid === "2000000001")).toMatchObject({ status: "twoCodes", code: "GBE-FD-LON-300 / GBE-FD-LON-301" });
  });

  it("invoices changed since the export are shown and left out; new invoices are listed", async () => {
    const { wb } = await workbook();
    fill(wb, "DA", { "2000000001": "GBE-FD-LON-200", "2000000002": "GBE-FD-LON-201" });
    const file = await roundTrip(wb);
    const [a, b] = settlementSelection(rows, FIRST).groups[0].rows;
    const live = rows.map(r => (r.id === a.id ? { ...r, cost: 41 } : r.id === b.id ? { ...r, status: "Added", deduction_code: "GBE-FD-LON-150" } : r));
    live.push(inv({ entry_date: "2026-12-15", nid: "2000000002", cost: 12 }));
    const plan = planSettlementImport(file, live, used);
    expect(plan.changed.map(c => [c.invoiceNumber, c.reason])).toEqual([[a.invoice_number, "cost"], [b.invoice_number, "status"]]);
    expect(plan.people.find(p => p.nid === "2000000001")).toMatchObject({ status: "ok", fileCount: 2, saveCount: 1, saveTotal: 29.866 });
    expect(plan.people.find(p => p.nid === "2000000002")).toMatchObject({ status: "nothingLeft", fileCount: 1, saveCount: 0 });
    expect(plan.notInFile.map(r => r.cost)).toEqual([12]);
    expect(plan.rows.map(r => r.nid)).toEqual(["2000000001"]);
  });

  it("an edited data row changes the fingerprint", async () => {
    const { wb } = await workbook();
    wb.getWorksheet("Data For DA").getCell("E2").value = 45;
    const file = await roundTrip(wb);
    expect(await settlementFingerprint(file.groups.flatMap(g => g.rows))).not.toBe(file.info.fingerprint);
  });

  it("not a settlement sheet", async () => {
    const wb = new ExcelJS.Workbook(); wb.addWorksheet("Sheet1").getCell("A1").value = "x";
    expect(await roundTrip(wb)).toEqual({ error: "notSettlement" });
  });
});
