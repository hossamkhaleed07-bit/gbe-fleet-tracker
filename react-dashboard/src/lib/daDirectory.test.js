import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  buildDirectoryWorkbook, buildMissingWorkbook, cleanNid, daDirectoryError, missingList, naInvoices, nidValid, normName, oddNids, parseDirectoryRows,
  partnerChanges, planDirectoryImport, supervisorsByCard,
} from "./daDirectory";

async function rowsOf(wb) {
  const back = new ExcelJS.Workbook(); await back.xlsx.load(await wb.xlsx.writeBuffer());
  const rows = [];
  back.worksheets[0].eachRow({ includeEmpty: true }, (r, n) => { rows[n - 1] = r.values.slice(1); });
  return { back, rows: [...rows].map(r => r || []) };
}

const directory = [
  { national_id: "2000000001", english_name: "Known Driver", arabic_name: "سواق معروف", created_at: "2026-09-29T10:00:00Z" },
  { national_id: "‎2000000002", english_name: "Hidden Mark", arabic_name: "علامة", created_at: "2026-09-29T10:00:00Z" },
  { national_id: "ABC-1234567", english_name: "Odd Id", arabic_name: "غريب", created_at: "2026-09-29T10:00:00Z" },
];
const inv = (o) => ({ data_source: "PetroApp", da_name: "N/A", status: "Being Processed", use_type: "DA Use", deduction_code: null, cost: 40, entry_date: "2026-12-05", internal_number: "GBE-CRD-35", ...o });
const invoices = [
  inv({ nid: "2553805140", cost: 60 }),
  inv({ nid: " 2553805140", cost: 25.5, status: "Added", deduction_code: "GBE-FD-LON-1", entry_date: "2026-11-10" }),
  inv({ nid: "2553805140", data_source: "Aldrees", cost: 10, internal_number: "ALD-7" }),
  inv({ nid: "2178003725", cost: 100, use_type: "JDL Vehicle", status: "Not Required" }),
  inv({ nid: "2000000001", da_name: "Known Driver" }),
];

describe("rules", () => {
  it("a new NID is 10 digits; names are trimmed", () => {
    expect(nidValid("2553805140")).toBe(true);
    expect(nidValid(" 2553805140 ")).toBe(true);
    expect(nidValid("255380514")).toBe(false);
    expect(nidValid("‎2553805140")).toBe(false);
    expect(normName("  New   Driver ")).toBe("New Driver");
  });

  it("error codes from the database", () => {
    expect(daDirectoryError({ message: "DA_DIRECTORY_NID_EXISTS", hint: "2000000001" })).toEqual({ key: "DA_DIRECTORY_NID_EXISTS", value: "2000000001" });
    expect(daDirectoryError({ message: "Could not find the function public.da_directory_save(...) in the schema cache" })).toEqual({ key: "NOT_INSTALLED", value: "" });
    expect(daDirectoryError({ message: "other" })).toBeNull();
  });
});

describe("the Missing list", () => {
  it("one row per NID: invoices, amount, open advances, cards, sources, dates", () => {
    const m = missingList(invoices, directory);
    expect(m.map(x => x.nid)).toEqual(["2553805140", "2178003725"]);
    expect(m[0]).toEqual({ nid: "2553805140", valid: true, inDirectory: false, invoices: 3, total: 95.5, open: { invoices: 1, total: 60 },
      cards: ["ALD-7", "GBE-CRD-35"], sources: ["Aldrees", "PetroApp"], first: "2026-11-10", last: "2026-12-05" });
    expect(m[1]).toMatchObject({ invoices: 1, total: 100, open: { invoices: 0, total: 0 } });
    expect(naInvoices(m, " 2553805140 ")).toBe(3);
    expect(naInvoices(m, "2999999999")).toBe(0);
  });

  it("flags an NID that is in the directory but still N/A on invoices", () => {
    expect(missingList([inv({ nid: "2000000001" })], directory)[0].inDirectory).toBe(true);
  });

  it("odd NIDs of the directory, hidden characters shown; the clean 10-digit NID offered", () => {
    expect(oddNids(directory).map(d => [d.shown, d.clean, d.cleanExists])).toEqual([["[U+200E]2000000002", "2000000002", false], ["ABC-1234567", null, false]]);
    expect(oddNids([...directory, { national_id: "2000000002", english_name: "Hidden Mark" }])[0].cleanExists).toBe(true);
    expect(cleanNid(" ‎2000000002‏ ")).toBe("2000000002");
  });

  it("the supervisor of a card: the latest SUP Use name, by card number or branch", () => {
    expect(supervisorsByCard([
      { internal_number: "GBE-CRD-35", branch: "FDP", da_name: "Old Sup", entry_date: "2026-10-01" },
      { internal_number: "GBE-CRD-35", branch: "FDP", da_name: "Nasser Supervisor", entry_date: "2026-12-01" },
      { internal_number: "GBE-CRD-22", branch: "GBE-CRD-22", da_name: "N/A", entry_date: "2026-12-02" }])).toEqual({ "GBE-CRD-35": "Nasser Supervisor", FDP: "Nasser Supervisor" });
  });
});

describe("import", () => {
  it("finds the columns (any case), skips empty rows", () => {
    const r = parseDirectoryRows([["National ID", "English Name", "Arabic Name"], ["2553805140", " New  Driver ", "سواق"], [], [2178003725, "Another", ""]]);
    expect(r.rows).toEqual([{ row: 2, nid: "2553805140", english: "New Driver", arabic: "سواق" }, { row: 4, nid: "2178003725", english: "Another", arabic: "" }]);
    expect(parseDirectoryRows([["NID", "Name"], ["1", "x"]]).rows).toHaveLength(1);
    expect(parseDirectoryRows([["Phone", "Name"]])).toEqual({ error: "columnsMissing" });
  });

  it("new / changed / same / invalid; only new and changed are sent", () => {
    const rows = parseDirectoryRows([["NID", "Name", "Arabic Name"],
      ["2553805140", "New Driver", ""], ["2000000001", "Known Driver Full", ""], ["2000000001x", "", ""],
      ["‎2000000002", "Hidden Mark", ""], ["123", "Too Short", ""], ["2178003725", "", ""], ["2519244624", "A", ""], ["2519244624", "B", ""]]).rows;
    const p = planDirectoryImport(rows, directory);
    expect(p.rows.map(r => [r.nid, r.status, r.reason])).toEqual([
      ["2553805140", "new", null], ["2000000001", "changed", null], ["2000000001x", "skipped", null],
      ["‎2000000002", "same", null], ["123", "invalid", "nid"], ["2178003725", "skipped", null],
      ["2519244624", "invalid", "duplicate"], ["2519244624", "invalid", "duplicate"]]);
    expect(p.counts).toEqual({ new: 1, changed: 1, same: 1, skipped: 2, invalid: 3 });
    expect(p.send).toEqual([{ national_id: "2553805140", english_name: "New Driver", arabic_name: null }, { national_id: "2000000001", english_name: "Known Driver Full", arabic_name: null }]);
    expect(p.rows[1].old.english).toBe("Known Driver");
  });

  it("an Arabic name only, without the English one, is invalid", () => {
    expect(planDirectoryImport([{ row: 2, nid: "2553805140", english: "", arabic: "سواق" }], directory).rows[0].reason).toBe("name");
  });

  it("when the table requires the Arabic name, a new NID without it is invalid (an edit is not)", () => {
    const rows = [{ row: 2, nid: "2553805140", english: "New", arabic: "" }, { row: 3, nid: "2000000001", english: "Known Driver Full", arabic: "" }];
    expect(planDirectoryImport(rows, directory, { arabicRequired: true }).rows.map(r => [r.status, r.reason])).toEqual([["invalid", "arabic"], ["changed", null]]);
    expect(planDirectoryImport(rows, directory).rows[0].status).toBe("new");
  });

  it("an Arabic name that differs counts as changed", () => {
    const p = planDirectoryImport([{ row: 2, nid: "2000000001", english: "Known Driver", arabic: "اسم تاني" }], directory);
    expect(p.rows[0].status).toBe("changed");
  });
});

describe("partner IDs", () => {
  it("an Add sends the ones filled in; an Edit sends the ones that changed (empty clears)", () => {
    expect(partnerChanges({ jdl_id: " J1 ", noon_id: "" }, null, "add")).toEqual({ jdl_id: "J1" });
    expect(partnerChanges({}, null, "add")).toBeNull();
    const row = { jnt_id: "J-1", noon_id: "N-1" };
    expect(partnerChanges({ jnt_id: "J-1", noon_id: "", ajex_id: "A" }, row, "edit")).toEqual({ noon_id: "", ajex_id: "A" });
    expect(partnerChanges({ jnt_id: "J-1", noon_id: "N-1" }, row, "edit")).toBeNull();
  });
});

describe("export missing", () => {
  it("one row per NID that can be added, with card, supervisor, names empty; Import reads it back as is", async () => {
    const missing = missingList([...invoices, inv({ nid: "12345" }), inv({ nid: "2000000001" })], directory);
    const { back, rows } = await rowsOf(buildMissingWorkbook(ExcelJS, missing, { "GBE-CRD-35": "Nasser Supervisor" }));
    expect(back.worksheets.map(w => w.name)).toEqual(["Missing"]);
    expect(rows[0]).toEqual(["NID", "Data Source", "Card", "Supervisor", "Invoices", "Amount", "English Name", "Arabic Name"]);
    expect(rows.slice(1).map(r => r.slice(0, 6))).toEqual([
      ["2553805140", "Aldrees, PetroApp", "ALD-7, GBE-CRD-35", "Nasser Supervisor", 3, 95.5], ["2178003725", "PetroApp", "GBE-CRD-35", "Nasser Supervisor", 1, 100]]);
    const empty = planDirectoryImport(parseDirectoryRows(rows).rows, directory);
    expect(empty.counts).toEqual({ new: 0, changed: 0, same: 0, skipped: 2, invalid: 0 });
    rows[1][6] = "New Driver";
    const filled = planDirectoryImport(parseDirectoryRows(rows).rows, directory);
    expect(filled.send).toEqual([{ national_id: "2553805140", english_name: "New Driver", arabic_name: null }]);
  });
});

describe("export", () => {
  it("DA Directory, Missing and Info sheets; NIDs as text, real dates", async () => {
    const wb = buildDirectoryWorkbook(ExcelJS, directory, missingList(invoices, directory), { at: "2026-12-15 10:00 (Riyadh)", by: "admin@gbe.sa" });
    const back = new ExcelJS.Workbook(); await back.xlsx.load(await wb.xlsx.writeBuffer());
    expect(back.worksheets.map(w => w.name)).toEqual(["DA Directory", "Missing", "Info"]);
    const d = back.getWorksheet("DA Directory");
    expect(d.getRow(1).values.slice(1)).toEqual(["NID", "English Name", "Arabic Name", "Saee ID", "iMile LMS ID", "iMile ADM ID", "J&T ID", "Noon ID",
      "Ajex ID", "Naqel ID", "Landmark ID", "JDL ID", "Added"]);
    expect(d.getCell("A2").value).toBe("2000000001");
    expect(d.getCell("M2").value).toEqual(new Date("2026-09-29T00:00:00Z"));
    expect(back.getWorksheet("Missing").getCell("B2").value).toBe(3);
  });
});
