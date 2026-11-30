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
