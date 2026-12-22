// PetroApp Wallet pages: date presets, Branch classes, who pays, the cost tables adding
// up to Spent, card people, advances, settlements, recharges and the daily statement.
import { describe, expect, it } from "vitest";
import {
  advancesView, attentionItems, branchClass, branchLabel, cardPeople, codeInvoices, costView, dailyStatement, invoiceKind, personView,
  prepareInvoices, presetRange, rechargesView, settlementsView, shortHash, walletRange,
} from "./petroWalletData";

describe("date presets", () => {
  it("first half of a month", () => {
    expect(presetRange("cur-half", "2026-12-06")).toEqual({ from: "2026-12-01", to: "2026-12-15" });
    expect(presetRange("prev-half", "2026-12-06")).toEqual({ from: "2026-11-16", to: "2026-11-30" });
    expect(presetRange("cur-month", "2026-12-06")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(presetRange("prev-month", "2026-12-06")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });
  it("second half; January's previous month is December; February's end", () => {
    expect(presetRange("cur-half", "2027-02-20")).toEqual({ from: "2027-02-16", to: "2027-02-28" });
    expect(presetRange("prev-half", "2027-02-20")).toEqual({ from: "2027-02-01", to: "2027-02-15" });
    expect(presetRange("prev-month", "2027-01-03")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(presetRange("prev-half", "2027-01-03")).toEqual({ from: "2026-12-16", to: "2026-12-31" });
  });
  it("custom is sorted; an unknown preset is the current half", () => {
    expect(presetRange("custom", "2026-12-06", { from: "2026-11-20", to: "2026-11-02" })).toEqual({ from: "2026-11-02", to: "2026-11-20" });
    expect(presetRange("nope", "2026-12-16")).toEqual({ from: "2026-12-16", to: "2026-12-31" });
  });
  it("a range before the opening date starts at the opening date", () => {
    expect(walletRange({ from: "2026-10-16", to: "2026-11-30" }, "2026-11-01")).toEqual({ from: "2026-11-01", to: "2026-11-30", cut: true, asked: "2026-10-16" });
    expect(walletRange({ from: "2026-11-16", to: "2026-11-30" }, "2026-11-01")).toEqual({ from: "2026-11-16", to: "2026-11-30", cut: false });
  });
});

describe("classifying", () => {
  it.each([
    ["GBE-CRD-23", "card"], ["gbe-crd-4 ", "card"], ["GBE-CRD-1", "card"],
    ["Supervisor", "other"], ["management", "other"], ["G B E-2", "card"], ["G  B E-2", "card"], ["", "other"], [null, "other"],
    ["FDP", "project"], ["JDL Van", "project"], ["LMS", "project"], ["ADM", "project"], ["LH", "project"], ["GBE-CRD", "project"], ["GBE-CRD-4A", "project"],
  ])("Branch %j -> %s", (b, cls) => expect(branchClass(b)).toBe(cls));

  it("one spelling per card, project names kept as written", () => {
    expect(branchLabel(" gbe-crd-4")).toBe("GBE-CRD-4");
    expect(branchLabel("JDL  Van ")).toBe("JDL Van");
  });

  it.each([
    ["Not Required", "FDP use", null, "company"], ["Added", "DA Use", "1", "settled"], ["Being Processed", "SUP Use", null, "outstanding"],
    ["", "DA Use", "", "waiting"], ["", "DA Use", "123", "unclassified"], [null, "SUP Use", null, "outstanding"], ["", "GBE Vehicle", null, "unclassified"],
    ["Rejected?", "DA Use", "1", "unclassified"],
  ])("status %j, %j, NID %j -> %s", (s, u, n, kind) => expect(invoiceKind(s, u, n)).toBe(kind));
});

// Fake invoices (made-up NIDs).
const RAW = [
  { id: "a1", entry_date: "2026-11-02", cost: 100, status: "Not Required", use_type: "FDP use", branch: "FDP" },
  { id: "a2", entry_date: "2026-11-03", cost: 50, status: "Being Processed", use_type: "DA Use", branch: "FDP", card_type: "GBE-CRD-9", nid: "2590000011", da_name: "Ali K." },
  { id: "b1", entry_date: "2026-11-04", cost: 80, status: "Being Processed", use_type: "SUP Use", branch: "GBE-CRD-23", card_type: "GBE-CRD-23" },
  { id: "b2", entry_date: "2026-11-05", cost: 40, status: "Added", use_type: "DA Use", branch: "gbe-crd-23", nid: "2590000022", da_name: "Sami R.", deduction_code: "GBE-FD-LON-0001", updated_at: "2026-11-20T10:00:00Z" },
  { id: "b3", entry_date: "2026-11-06", cost: 60, status: "Being Processed", use_type: "DA Use", branch: "GBE-CRD-23", nid: "2590000022", da_name: "Sami R." },
  { id: "b4", entry_date: "2026-11-06", cost: 30, status: "Not Required", use_type: "GBE Vehicle", branch: "GBE-CRD-23" },
  { id: "c1", entry_date: "2026-11-07", cost: 20, status: "Not Required", use_type: "Management Use", branch: "Management" },
  { id: "c2", entry_date: "2026-11-07", cost: null, status: "Not Required", use_type: "GBE Vehicle", branch: "" },
  { id: "c3", entry_date: "2026-11-08", cost: 15, status: "", use_type: "GBE Vehicle", branch: "G B E-2" },
  { id: "old", entry_date: "2026-09-20", cost: 70, status: "Being Processed", use_type: "LH use", branch: "LH", card_type: "GBE-CRD-30", nid: "2590000033" },
  { id: "d1", entry_date: "2026-12-02", cost: 25, status: "", use_type: "DA Use", branch: "GBE-CRD-23" },
];
const HISTORY = [
  { invoice_id: "b2", changed_at: "2026-12-01T21:30:00Z", old_status: "Being Processed", new_status: "Added" }, // 2 Dec in Riyadh
];
const ALL = prepareInvoices(RAW, HISTORY);
const NOV = ALL.filter(i => i.date >= "2026-11-01" && i.date <= "2026-11-30");

describe("prepared invoices", () => {
  it("settlement date from the history (Riyadh day), otherwise estimated (not the last edit)", () => {
    const b2 = ALL.find(i => i.id === "b2");
    expect(b2).toMatchObject({ kind: "settled", settledOn: "2026-12-02", estimated: false, dateSource: "status", branch: "GBE-CRD-23", card: "GBE-CRD-23" });
    // last edit 20 Nov is ignored: end of the half-month of the invoice (5 Nov)
    expect(prepareInvoices([RAW[3]])[0]).toMatchObject({ settledOn: "2026-11-15", estimated: true, dateSource: "estimate" });
  });
  it("the person: the NID, otherwise the card; the link id is never the NID", () => {
    const a2 = ALL.find(i => i.id === "a2");
    expect(a2.personKey).toBe("nid:2590000011");
    expect(a2.nidLast4).toBe("0011");
    expect(a2.person).not.toContain("2590000011");
    expect(ALL.find(i => i.id === "b1").personKey).toBe("card:GBE-CRD-23");
    expect(shortHash("nid:1")).toBe(shortHash("nid:1"));
  });
  it("no cost counts as zero and is flagged", () => {
    expect(ALL.find(i => i.id === "c2")).toMatchObject({ cost: 0, noCost: true });
  });
});

describe("cost tables", () => {
  const v = costView(NOV);
  it("projects + cards + other = every invoice in the range", () => {
    expect(v.projectTotals.total + v.cardTotals.total + v.other.total).toBe(v.grand.total);
    expect(v.grand.total).toBe(NOV.reduce((n, i) => n + i.cost, 0));
    expect(v.grand.count).toBe(NOV.length);
  });
  it("each project and card is its own row, card spellings merged", () => {
    expect(v.projects.map(p => [p.branch, p.total, p.company, p.advances])).toEqual([["FDP", 150, 100, 50]]);
    expect(v.cards.map(c => [c.card, c.total, c.unclassified])).toEqual([["GBE-CRD-2", 15, 15], ["GBE-CRD-23", 210, 0]]);   // "G B E-2" is GBE-CRD-2
    expect(v.cards[1]).toMatchObject({ card: "GBE-CRD-23", total: 210, sup: 80, da: 100, otherUse: 30, open: 140, settled: 40, count: 4 });
  });
  it("other: Supervisor, Management and empty", () => {
    expect(v.other.branches.map(b => b.branch).sort()).toEqual(["", "Management"]);
    expect(v.other).toMatchObject({ total: 20, company: 20, unclassified: 0, advances: 0 });
  });
  it("a card's people: supervisor first, then drivers, then other use", () => {
    const rows = cardPeople(NOV, "GBE-CRD-23");
    expect(rows.map(r => [r.type, r.role || r.useType, r.total, r.open, r.settled])).toEqual([
      ["person", "supervisor", 80, 80, 0], ["person", "driver", 100, 60, 40], ["use", "GBE Vehicle", 30, 0, 0],
    ]);
    expect(rows[1]).toMatchObject({ name: "Sami R.", nidLast4: "0022" });
  });
  it("DA Use with no NID is its own row, never the supervisor's", () => {
    const rows = cardPeople(ALL.filter(i => i.date >= "2026-12-01"), "GBE-CRD-23");
    expect(rows.map(r => [r.type, r.total, r.open])).toEqual([["noNid", 25, 25]]);
  });
});

describe("advances", () => {
  const v = advancesView(ALL, "2026-12-06");
  it("every open advance, any date; overdue before the current half-month", () => {
    expect(v.periodStart).toBe("2026-12-01");
    expect(v.total).toMatchObject({ open: 285, overdue: 260, people: 4, count: 5, waiting: 1 });
    const sami = v.people.find(p => p.nidLast4 === "0022");
    expect(sami).toMatchObject({ open: 60, overdue: 60, card: "GBE-CRD-23", lastSettled: { date: "2026-12-02", estimated: false } });
    const old = v.people.find(p => p.nidLast4 === "0033");
    expect(old).toMatchObject({ open: 70, oldestDays: 77, card: "GBE-CRD-30" });
  });
  it("aging by month, oldest first", () => {
    expect(v.months.map(m => [m.month, m.sar])).toEqual([["2026-09", 70], ["2026-11", 190], ["2026-12", 25]]);
  });
  it("filters by card and use type", () => {
    expect(advancesView(ALL, "2026-12-06", { card: "GBE-CRD-30" }).total.open).toBe(70);
    expect(advancesView(ALL, "2026-12-06", { useType: "SUP Use" }).people.map(p => p.key)).toEqual(["card:GBE-CRD-23"]);
  });
  it("a person's statement, any date", () => {
    const p = personView(ALL, ALL.find(i => i.id === "b2").person);
    expect(p).toMatchObject({ consumed: 100, open: 60, settled: 40, count: 2, name: "Sami R." });
    expect(personView(ALL, "nobody")).toBeNull();
  });
});

describe("settlements", () => {
  it("per deduction code, by settlement date in the range", () => {
    expect(settlementsView(ALL, "2026-11-16", "2026-11-30").rows).toEqual([]);
    const v = settlementsView(ALL, "2026-12-01", "2026-12-15");
    expect(v.rows).toMatchObject([{ code: "GBE-FD-LON-0001", date: "2026-12-02", estimated: false, source: "status", people: 1, count: 1, total: 40,
      first: "2026-11-05", last: "2026-11-05", person: { name: "Sami R.", nidLast4: "0022", card: "GBE-CRD-23" }, cards: ["GBE-CRD-23"] }]);
    expect(codeInvoices(ALL, "GBE-FD-LON-0001").map(i => i.id)).toEqual(["b2"]);
  });
});

describe("recharges and the daily statement", () => {
  const entries = [
    { id: "o", entry_type: "opening_balance", amount: "1000", entry_date: "2026-11-01" },
    { id: "r1", entry_type: "recharge", amount: "500", entry_date: "2026-11-10", request_number: "R1", created_at: "1" },
    { id: "r2", entry_type: "recharge", amount: "300.5", entry_date: "2026-12-01", request_number: "R2", created_at: "2" },
    { id: "j", entry_type: "adjustment", amount: "-20", entry_date: "2026-11-12", note: "x" },
  ];
  it("recharges per month, grand total, the wallet's opening balance", () => {
    const v = rechargesView(entries, "2026-11-01", "2026-12-15");
    expect(v.opening).toEqual({ amount: 1000, date: "2026-11-01", correction: 0, corrections: 0, total: 1000 });
    expect(v.months.map(m => [m.month, m.total])).toEqual([["2026-11", 500], ["2026-12", 300.5]]);
    expect(v).toMatchObject({ total: 800.5, count: 2, adjustmentsTotal: -20 });
  });
  it("one row per day from the opening balance; each closing is the next opening", () => {
    const st = [
      { row_date: "2026-11-01", row_kind: "opening_balance", money_in: 1000, money_out: 0, running_balance: 1000 },
      { row_date: "2026-11-01", row_kind: "invoices", money_in: 0, money_out: 100, invoice_count: 3, running_balance: 900 },
      { row_date: "2026-11-03", row_kind: "recharge", money_in: 500, money_out: 0, running_balance: 1400 },
      { row_date: "2026-11-03", row_kind: "invoices", money_in: 0, money_out: 50, invoice_count: 1, running_balance: 1350 },
    ];
    const days = dailyStatement(st, "2026-10-30", "2026-11-04", "2026-11-04");
    expect(days.map(d => [d.date, d.opening, d.recharges, d.spent, d.closing])).toEqual([
      ["2026-11-01", 1000, 0, 100, 900], ["2026-11-02", 900, 0, 0, 900], ["2026-11-03", 900, 500, 50, 1350], ["2026-11-04", 1350, 0, 0, 1350],
    ]);
    expect(dailyStatement(st, "2026-11-03", "2026-11-03")[0]).toMatchObject({ opening: 900, closing: 1350, invoices: 1 });
  });
});

describe("needs your attention", () => {
  it("most important first", () => {
    const items = attentionItems({ lastCheck: { difference: "-12.5", checked_on: "2026-12-05" }, advances: advancesView(ALL, "2026-12-06"), all: ALL });
    expect(items.map(i => i.key)).toEqual(["recon", "overdue", "waiting", "noCost", "unclassified"]);
    expect(items[0]).toMatchObject({ to: "checks", amount: 12.5 });
  });
});
