import { describe, expect, it, vi } from "vitest";
vi.mock("./client", () => ({ sb: {}, STORAGE_KEY: "k" }));
const D = await import("./data");
const { TEXT, translate } = await import("./i18n");

const row = (state, n, day = "2026-12-30") => ({ state, invoice_number: n, entry_date: day });
const ROWS = [row("approved", "105", "2026-12-31"), row("to_complete", "104"), row("office", "103"), row("resubmitted", "102"), row("submitted", "101"), row("returned", "100", "2026-12-29"), row("closed", "99", "2026-12-29")];
const F = { tab: "all", q: "", from: "", to: "" };
const numbers = (f) => D.visible(ROWS, { ...F, ...f }).map(r => r.invoice_number);

describe("the list", () => {
  it("counts per tab; the office's own work only under All", () => expect(D.counts(ROWS)).toEqual({ all: 7, todo: 1, review: 2, returned: 1, approved: 1 }));
  it("returned first, then to complete", () => expect(numbers({})).toEqual(["100", "104", "102", "101", "105", "103", "99"]));
  it("filters by tab, number (Arabic digits, #) and date", () => {
    expect(numbers({ tab: "review" })).toEqual(["102", "101"]);
    expect(numbers({ q: " #١٠٤" })).toEqual(["104"]);
    expect(numbers({ from: "2026-12-30", to: "2026-12-30", tab: "todo" })).toEqual(["104"]);
    expect(numbers({ to: "2026-12-29" })).toEqual(["100", "99"]);
  });
});
describe("changed after approval", () => {
  it("marks the approved one only; its tab and count stay approved", () => {
    const rows = ROWS.map((r, i) => ({ ...r, invoice_id: `i${i}` })), c = (id) => ({ invoice_id: id, fields: ["nid"], sent: {}, now: {} });
    const marked = D.withChanges(rows, [c("i0"), c("i5"), c("gone")]);
    expect(marked.filter(r => r.changed).map(r => [r.invoice_number, D.kind(r)])).toEqual([["105", "approved"]]);
    expect(D.counts(marked)).toEqual(D.counts(ROWS));
  });
});
describe("small things", () => {
  it("first name", () => expect(["سالم أحمد", "عبد الله علي", "Abdul Rahman X", ""].map(D.firstName)).toEqual(["سالم", "عبد الله", "Abdul Rahman", ""]));
  it("cards held now or later, once", () => expect(D.currentCards([{ card: "GBE-CRD-9", to: null }, { card: "GBE-CRD-9", to: "2027-01-05" }, { card: "GBE-CRD-22", to: "2026-12-30" }], "2026-12-31")).toEqual(["GBE-CRD-9"]));
  it("money and dates", () => {
    expect([D.money(1234.5), D.money(null), D.fmtDay("2026-12-30", "ar"), D.fmtDay("2026-12-30", "en", false)]).toEqual(["1,234.50", "0.00", "30 ديسمبر 2026", "30 December"]);
  });
});
describe("errors", () => {
  it("of the database", () => {
    expect(D.errorOf(null)).toBeNull();
    expect(D.errorOf({ message: "SUP_PORTAL_DONE_BY_OFFICE", code: "P0001" })).toEqual({ code: "DONE_BY_OFFICE" });
    expect(D.errorOf({ message: "canceling statement", code: "57014" })).toEqual({ code: "FAILED" });
    expect(D.errorOf({ message: "TypeError: Failed to fetch", code: "" })).toEqual({ code: "NETWORK" });
  });
  it("of an Edge Function", async () => {
    const http = (status, body) => ({ context: new Response(body, { status }) });
    expect(await D.functionError(new Error("no answer"))).toEqual({ code: "NETWORK" });
    expect(await D.functionError(http(404, "{}"))).toEqual({ code: "NOT_READY" });
    expect(await D.functionError(http(429, '{"error":"LOCKED","locked_until":"x"}'))).toEqual({ code: "LOCKED", locked_until: "x" });
    expect(await D.functionError(http(403, '{"error":"SUP_PORTAL_NO_ACCESS"}'))).toEqual({ code: "NO_ACCESS" });
    expect(await D.functionError(http(502, "<html>"))).toEqual({ code: "FAILED" });
  });
});
describe("the month's total", () => {
  it("this month and the one before, across a new year", () => {
    expect([D.monthStart("2026-12-28"), D.monthStart("2026-12-28", true), D.monthStart("2027-01-31", true)]).toEqual(["2026-12-01", "2026-11-01", "2026-12-01"]);
    expect([D.fmtMonth("2026-12-01", "ar"), D.fmtMonth("2026-12-01", "en")]).toEqual(["ديسمبر", "December"]);
  });
  it("whether he held a card in that month, so that no card isn't shown as zero", () => {
    const cards = [{ card: "GBE-CRD-9", from: "2026-12-15", to: "2027-01-10" }];
    expect(["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"].map(m => D.heldInMonth(cards, m))).toEqual([false, true, true, false]);
  });
});
describe("words", () => {
  const keys = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [p + k] : keys(v, `${p}${k}.`)));
  it("the same in both languages, and one for every error the supervisor can meet", async () => {
    expect(keys(TEXT.ar)).toEqual(keys(TEXT.en));
    for (const code of [...D.RELOAD, "NO_ACCESS", "NID_INVALID", "NOTE_TOO_LONG", "LOGIN_FAILED", "LOCKED", "TRY_LATER", "CURRENT_WRONG", "SIGN_IN_AGAIN"]) expect(TEXT.ar.error[code], code).toBeTruthy();
    expect(translate("ar", "list.hello", { name: "سالم" })).toBe("مرحبًا سالم");
  });
});
