// PetroApp Wallet page logic: reading the Recharge Requests Excel (Approved only, no
// duplicates), dates and amounts, error messages, statement helpers, the bell note, and
// that every text exists in Arabic and English.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { translate } from "./i18n";
import { PETRO_WALLET_I18N } from "./i18nPetroWallet";
import {
  ENTRY_TYPES, ERROR_CODES, HEADER_ALIASES, ROW_KINDS, filterStatement, findColumns, lowBalanceNote, parseAmount, parseDate,
  parseRechargeRows, petroWalletErrorMessage, planImport, statementTotals,
  balanceSeries, clampRange, comparePeriods, fmtDate, fmtWhole, monthParts, outstandingView, periodOf, periodSummary, sortMapping, sortPeople, walletPeriods,
} from "./petroWallet";

const t = (key, vars) => translate("en", key, vars);

describe("parseAmount", () => {
  it.each([
    [1500, 1500], [1500.456, 1500.46], ["1,250.50", 1250.5], ["SAR 300", 300], ["300 SAR", 300],
    ["١٢٣٫٥", 123.5], [" 75 ", 75], ["-20", -20],
  ])("%j -> %j", (v, out) => expect(parseAmount(v)).toBe(out));
  it.each([[null], [""], ["abc"], ["12a"], [Number.NaN]])("%j -> null", (v) => expect(parseAmount(v)).toBeNull());
});

describe("parseDate", () => {
  it("Excel date cells (UTC parts are the date shown)", () => {
    expect(parseDate(new Date(Date.UTC(2026, 10, 5, 23, 30)))).toBe("2026-11-05");
  });
  it("Excel serial numbers", () => expect(parseDate(46331)).toBe("2026-11-05"));
  it.each([
    ["2026-11-05", "2026-11-05"], ["2026/11/05 10:22", "2026-11-05"], ["2026-11-05T08:00:00Z", "2026-11-05"],
    ["05/11/2026", "2026-11-05"], ["5-11-2026 14:00", "2026-11-05"], ["31.12.2026", "2026-12-31"],
  ])("%s -> %s (text with the year last is day first)", (v, out) => expect(parseDate(v)).toBe(out));
  it.each([["2026-02-30"], ["31/31/2026"], ["yesterday"], [""], [null], [5]])("%j -> null", (v) => expect(parseDate(v)).toBeNull());
});

describe("Recharge Requests Excel", () => {
  const sheet = [
    ["PetroApp — Recharge Requests"],
    [],
    ["Request No.", "Amount (SAR)", "Payment Method", "Reference", "Status", "Created At"],
    ["RQ-1001", 5000, "Bank transfer", "TRX-1", "Approved", new Date(Date.UTC(2026, 10, 3, 9, 0))],
    ["RQ-1002", "2,500.00", "SADAD", "", "approved", "04/11/2026"],
    ["RQ-1003", 900, "Card", "TRX-3", "Rejected", "2026-11-04"],
    ["RQ-1004", 700, "Card", "TRX-4", "Pending", "2026-11-04"],
    ["RQ-1005", "abc", "Card", "", "Approved", "2026-11-05"],
    ["", 100, "", "", "Approved", "not a date"],
    [null, null, null, null, null, null],
    ["RQ-1001", 5000, "Bank transfer", "TRX-1", { richText: [{ text: "Appr" }, { text: "oved" }] }, "2026-11-03"],
  ];

  it("finds the header below a title, maps the columns, keeps Approved only", () => {
    const r = parseRechargeRows(sheet);
    expect(r.ok).toBe(true);
    expect(r.columns).toEqual({
      request_number: "Request No.", amount: "Amount (SAR)", status: "Status", entry_date: "Created At",
      payment_reference: "Reference", method: "Payment Method",
    });
    expect(r.approved.map(x => [x.request_number, x.amount, x.entry_date, x.payment_reference, x.method])).toEqual([
      ["RQ-1001", 5000, "2026-11-03", "TRX-1", "Bank transfer"],
      ["RQ-1002", 2500, "2026-11-04", null, "SADAD"],
      ["RQ-1001", 5000, "2026-11-03", "TRX-1", "Bank transfer"],
    ]);
    expect(r.notApproved).toBe(2);
    expect(r.statuses).toEqual({ Rejected: 1, Pending: 1 });
    expect(r.invalid.map(x => [x.sheetRow, x.reasons])).toEqual([
      [8, ["amount"]],
      [9, ["request_number", "entry_date"]],
    ]);
  });

  it("Arabic headers and Arabic 'approved'", () => {
    const r = parseRechargeRows([
      ["رقم الطلب", "المبلغ", "الحالة", "التاريخ"],
      ["٧٧", "١٠٠", "مقبول", "2026-11-05"],
    ]);
    expect(r.ok).toBe(true);
    expect(r.approved).toHaveLength(1);
    expect(r.approved[0].amount).toBe(100);
  });

  it("a header does not steal another field's column (Request Date is not the request number)", () => {
    expect(findColumns(["Request Date", "Request ID", "Recharge Amount", "Request Status"]))
      .toEqual({ request_number: 1, amount: 2, status: 3, entry_date: 0 });
  });

  it("says which required columns are missing", () => {
    const r = parseRechargeRows([["Ref", "Value", "State"], ["1", 2, "Approved"]]);
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(["request_number", "status", "entry_date"]);
    expect(r.headers).toEqual(["Ref", "Value", "State"]);
  });

  it("aliases are already normalized (lower case, letters and digits only)", () => {
    for (const list of Object.values(HEADER_ALIASES)) for (const a of list) expect(a).toBe(a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
  });

  it("planImport: new, already in the wallet (any case/spaces), repeated in the file", () => {
    const rows = parseRechargeRows(sheet).approved;
    const p = planImport(rows, [" rq-1002 "]);
    expect(p.toAdd.map(r => r.request_number)).toEqual(["RQ-1001"]);
    expect(p.alreadyIn.map(r => r.request_number)).toEqual(["RQ-1002"]);
    expect(p.repeated.map(r => r.request_number)).toEqual(["RQ-1001"]);
    expect(p.total).toBe(5000);
    expect(planImport(rows, []).total).toBe(7500);
  });
});

describe("statement helpers", () => {
  const rows = [
    { row_date: "2026-11-01", row_kind: "opening_balance", money_in: "1000", money_out: "0", running_balance: "1000" },
    { row_date: "2026-11-02", row_kind: "invoices", money_in: "0", money_out: "150.25", running_balance: "849.75" },
    { row_date: "2026-11-03", row_kind: "recharge", money_in: "500", money_out: "0", running_balance: "1349.75" },
  ];
  it("filters by date, newest first, keeps the database running balance", () => {
    const f = filterStatement(rows, "2026-11-02", "2026-11-03");
    expect(f.map(r => [r.row_date, r.running_balance])).toEqual([["2026-11-03", "1349.75"], ["2026-11-02", "849.75"]]);
    expect(filterStatement(rows, "", "")).toHaveLength(3);
    expect(statementTotals(f)).toEqual({ moneyIn: 500, moneyOut: 150.25 });
  });
});

describe("bell note", () => {
  it("only when low; the key changes per day and per days left", () => {
    expect(lowBalanceNote(null)).toBeNull();
    expect(lowBalanceNote({ has_opening: false })).toBeNull();
    expect(lowBalanceNote({ has_opening: true, is_low: false })).toBeNull();
    const n = lowBalanceNote({ has_opening: true, is_low: true, today: "2026-11-30", days_left: 3.5, balance: "700", low_days_threshold: 5 });
    expect(n).toMatchObject({ key: "2026-11-30:3.5", daysLeft: 3.5, balance: 700, threshold: 5 });
    expect(lowBalanceNote({ has_opening: true, is_low: true, today: "2026-11-30", days_left: null, balance: "-5" }).key).toBe("2026-11-30:x");
  });
});

describe("error messages", () => {
  it("maps a database code, with its value", () => {
    expect(petroWalletErrorMessage(t, { message: "PETRO_WALLET_DUPLICATE_REQUEST_NUMBER", hint: "RQ-1" })).toBe("Request number RQ-1 is already in.");
  });
  it("an import row error names the row and the real reason", () => {
    expect(petroWalletErrorMessage(t, { message: "PETRO_WALLET_BEFORE_OPENING (PETRO_WALLET_IMPORT_ROW_INVALID row 2)", hint: "2026-11-01" }))
      .toBe("Recharge #2 in the list: The date is before the opening balance (2026-11-01). Nothing was saved.");
    expect(petroWalletErrorMessage(t, { message: "PETRO_WALLET_IMPORT_ROW_INVALID row 5", hint: "" }))
      .toBe("Recharge #5 in the list: Bad data (amount or date). Nothing was saved.");
  });
  it("066 not run yet", () => {
    expect(petroWalletErrorMessage(t, { code: "PGRST202", message: "Could not find the function" })).toBe("The PetroApp wallet is not set up yet (066).");
  });
  it("every PETRO_WALLET_* code raised by the migration is known", () => {
    const sql = readFileSync(fileURLToPath(new URL("../../supabase/migrations/066_petroapp_wallet.sql", import.meta.url)), "utf8");
    const raised = new Set([...sql.matchAll(/raise exception '(PETRO_WALLET_[A-Z_]+)/g)].map(m => m[1]));
    expect(raised.size).toBeGreaterThan(15);
    expect([...raised].filter(c => !ERROR_CODES.includes(c))).toEqual([]);
  });
});

describe("translations", () => {
  const leaves = (obj, prefix = "") => Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? leaves(v, `${prefix}${k}.`) : [`${prefix}${k}`]);

  it("Arabic and English have exactly the same keys, none empty, same {placeholders}", () => {
    expect(leaves(PETRO_WALLET_I18N.ar).sort()).toEqual(leaves(PETRO_WALLET_I18N.en).sort());
    for (const key of leaves(PETRO_WALLET_I18N.en)) {
      const vars = (lang) => [...translate(lang, `petroWallet.${key}`).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
      for (const lang of ["ar", "en"]) expect(translate(lang, `petroWallet.${key}`).trim(), `${lang} ${key}`).not.toBe("");
      expect(vars("ar"), key).toEqual(vars("en"));
    }
  });

  it("every literal t(\"petroWallet.…\") key in the code exists, and every key built from data", () => {
    const SRC = fileURLToPath(new URL("..", import.meta.url));
    const files = (dir) => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; });
    const used = new Set();
    for (const p of files(SRC).filter(p => /\.jsx?$/.test(p) && !p.endsWith(".test.js"))) {
      for (const m of readFileSync(p, "utf8").matchAll(/\bt\(\s*["'`](petroWallet\.[A-Za-z0-9_.]+)["'`]/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(60);
    const built = [
      ...ERROR_CODES.map(c => `petroWallet.errors.${c}`),
      ...ROW_KINDS.map(k => `petroWallet.kind.${k}`),
      ...ENTRY_TYPES.flatMap(k => ["title", "help", "saved"].map(s => `petroWallet.dialog.${s}.${k}`)),
      ...Object.keys(HEADER_ALIASES).map(f => `petroWallet.import.fields.${f}`),
      ...["opening", "recharged", "spent", "balance", "avg", "daysLeft"].map(k => `petroWallet.kpi.${k}`),
    ];
    const missing = [...used, ...built].filter(k => ["ar", "en"].some(lang => translate(lang, k) === k));
    expect(missing).toEqual([]);
  });
});

describe("overview helpers", () => {
  it("half-month and month periods from the opening month to today, newest first", () => {
    const p = walletPeriods("2026-10-05", "2026-11-20");
    expect(p.map(x => x.key)).toEqual(["h:2026-11-16", "h:2026-11-01", "m:2026-11-01", "h:2026-10-16", "h:2026-10-01", "m:2026-10-01"]);
    expect(p.find(x => x.key === "h:2026-11-16").to).toBe("2026-11-30");
    expect(walletPeriods("2026-02-01", "2026-02-20")[0].to).toBe("2026-02-28");
  });

  it("the period a date falls in: the 15th is in the first half, the 16th in the second", () => {
    expect(periodOf("2026-11-15")).toBe("h:2026-11-01");
    expect(periodOf("2026-11-16")).toBe("h:2026-11-16");
  });

  it("end-of-day balance for every day, carried over days with no rows, and the recharges", () => {
    const st = [
      { row_date: "2026-11-01", row_kind: "opening_balance", running_balance: 100 },
      { row_date: "2026-11-02", row_kind: "invoices", running_balance: 80 },
      { row_date: "2026-11-04", row_kind: "recharge", running_balance: 180, money_in: 100, request_number: "R1" },
      { row_date: "2026-11-04", row_kind: "invoices", running_balance: 170 },
    ];
    const s = balanceSeries(st, "2026-11-02", "2026-11-04");
    expect(s.points).toEqual([{ date: "2026-11-02", balance: 80 }, { date: "2026-11-03", balance: 80 }, { date: "2026-11-04", balance: 170 }]);
    expect(s.recharges).toEqual([{ date: "2026-11-04", amount: 100, request: "R1" }]);
  });

  it("settlement rows: overdue first, then the most still owed", () => {
    const rows = [
      { key: "a", status: "settled", remaining: 0, fuel: 9 }, { key: "b", status: "waiting", remaining: 5, fuel: 5 },
      { key: "c", status: "overdue", remaining: 1, fuel: 1 }, { key: "d", status: "waiting", remaining: 7, fuel: 7 },
    ];
    expect(sortPeople(rows).map(r => r.key)).toEqual(["c", "d", "b", "a"]);
  });

  it("one date format with Latin digits, whole riyals on cards", () => {
    expect(fmtDate("2026-11-27", "en")).toBe("27 Nov 2026");
    expect(fmtDate("2026-11-27", "ar")).toMatch(/^27 .+ 2026$/);
    expect(fmtWhole(12345.67)).toBe("‎12,346");
  });
});

describe("period summary", () => {
  // opening 1,000 on 1 Nov; invoices 100 a day; a recharge of 500 on 3 Nov; an adjustment of -10 on 4 Nov
  const st = [
    { row_date: "2026-11-01", row_kind: "opening_balance", money_in: 1000, money_out: 0, running_balance: 1000 },
    { row_date: "2026-11-01", row_kind: "invoices", money_in: 0, money_out: 100, running_balance: 900, invoice_count: 2 },
    { row_date: "2026-11-02", row_kind: "invoices", money_in: 0, money_out: 100, running_balance: 800, invoice_count: 1 },
    { row_date: "2026-11-03", row_kind: "recharge", money_in: 500, money_out: 0, running_balance: 1300 },
    { row_date: "2026-11-03", row_kind: "invoices", money_in: 0, money_out: 100, running_balance: 1200, invoice_count: 3 },
    { row_date: "2026-11-04", row_kind: "adjustment", money_in: 0, money_out: 10, running_balance: 1190 },
    { row_date: "2026-11-04", row_kind: "invoices", money_in: 0, money_out: 100, running_balance: 1090, invoice_count: 1 },
  ];

  it("a range starting on the opening day opens with the opening balance", () => {
    expect(periodSummary(st, "2026-11-01", "2026-11-02", "2026-11-04")).toMatchObject({ opening: 1000, recharged: 0, spent: 200, closing: 800, invoices: 3, days: 2, avg: 100 });
  });

  it("a later range opens with the balance at the end of the day before, and closes on the running balance", () => {
    const p = periodSummary(st, "2026-11-03", "2026-11-04", "2026-11-04");
    expect(p).toMatchObject({ opening: 800, recharged: 500, adjustments: -10, spent: 200, closing: 1090 });
    expect(p.closing).toBe(st[st.length - 1].running_balance);
  });

  it("a range past the last loaded invoice counts days only up to it", () => {
    expect(periodSummary(st, "2026-11-03", "2026-11-15", "2026-11-04")).toMatchObject({ days: 2, avg: 100, partial: true, closing: 1090 });
  });

  it("each period's closing is the next one's opening", () => {
    const periods = walletPeriods("2026-11-01", "2026-12-05");
    const rows = comparePeriods(st, periods, "half", 3, "2026-11-04");
    expect(rows.map(r => r.key)).toEqual(["h:2026-11-01", "h:2026-11-16", "h:2026-12-01"]);
    for (let i = 1; i < rows.length; i++) expect(rows[i].opening).toBe(rows[i - 1].closing);
  });

  it("custom ranges stay between the opening date and today, in order", () => {
    expect(clampRange("2026-10-01", "2026-12-31", "2026-11-01", "2026-12-05")).toEqual({ from: "2026-11-01", to: "2026-12-05" });
    expect(clampRange("2026-11-20", "2026-11-10", "2026-11-01", "2026-12-05")).toEqual({ from: "2026-11-10", to: "2026-11-20" });
  });
});

describe("outstanding advances and branch mapping", () => {
  // as petroapp_cost_split sends them: month x use type rows plus the subtotals (null = every)
  const rows = [
    { month: "2026-10", use_type: null, count: 1, sar: "70", waiting: 0, people: 1, oldest_days: 61 },
    { month: "2026-10", use_type: "SUP Use", count: 1, sar: "70", waiting: 0, people: 1, oldest_days: 61 },
    { month: "2026-09", use_type: null, count: 3, sar: "160", waiting: 0, people: 2, oldest_days: 86 },
    { month: "2026-09", use_type: "DA Use", count: 2, sar: "150", waiting: 0, people: 2, oldest_days: 86 },
    { month: "2026-09", use_type: "SUP Use", count: 1, sar: "10", waiting: 0, people: 1, oldest_days: 70 },
    { month: null, use_type: null, count: 4, sar: "230", waiting: 0, people: 2, oldest_days: 86 },
    { month: null, use_type: "DA Use", count: 2, sar: "150", waiting: 0, people: 2, oldest_days: 86 },
    { month: null, use_type: "SUP Use", count: 2, sar: "80", waiting: 0, people: 1, oldest_days: 70 },
  ];

  it("all use types: the month subtotals oldest first, people counted once", () => {
    const v = outstandingView(rows);
    expect(v.months.map(m => [m.month, m.sar, m.people])).toEqual([["2026-09", 160, 2], ["2026-10", 70, 1]]);
    expect(v.total).toMatchObject({ count: 4, sar: 230, people: 2 });
    expect(v.useTypes).toEqual([{ useType: "DA Use", count: 2, sar: 150 }, { useType: "SUP Use", count: 2, sar: 80 }]);
  });

  it("one use type: only its rows and its own total", () => {
    const v = outstandingView(rows, "SUP Use");
    expect(v.months.map(m => [m.month, m.sar])).toEqual([["2026-09", 10], ["2026-10", 70]]);
    expect(v.total).toMatchObject({ count: 2, sar: 80, people: 1 });
    expect(outstandingView([], "SUP Use")).toEqual({ months: [], total: null, useTypes: [] });
    expect(monthParts("2026-09")).toEqual({ y: 2026, m: 9 });
  });

  it("branch mapping: unmapped first, then the most invoices", () => {
    const m = [
      { branch: "FDP", project: "FDP", invoices: 900 }, { branch: "GBE-CRD-4", project: null, invoices: 3 },
      { branch: "", project: null, invoices: 12 }, { branch: "LMS", project: "LMS", invoices: 50 },
    ];
    expect(sortMapping(m).map(r => r.branch)).toEqual(["", "GBE-CRD-4", "FDP", "LMS"]);
  });
});
