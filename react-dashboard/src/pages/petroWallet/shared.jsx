// Pieces every PetroApp Wallet page uses: the wallet data (from the shell), the detail
// page header with its back button and Excel export, money cells, person labels and
// the invoice table.
import { useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import { downloadWalletWorkbook, walletExportModel } from "../../lib/petroWalletExport";
import { editHistoryRows } from "../../lib/petroWalletEditHistory";
import { ArrowLeft, ArrowRight, Download, Pencil } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtDate, fmtMoney } from "../../lib/petroWallet";
import { sumOf } from "../../lib/petroWalletData";
import { SUPERVISOR_GROUP } from "../../lib/invoiceProject";

export const useWallet = () => useOutletContext();

// "Edited" badge of an entry with an edit history (069); opens the history.
export function EditedBadge({ entry }) {
  const { t } = useLang();
  const { history, openDialog } = useWallet();
  const n = (history || []).filter(h => h.entry_id === entry.id).length;
  if (!n) return null;
  return (
    <button type="button" className="pw-pill pw-pill-sm pw-edited" title={t("petroWallet.edit.editedTitle", { n })}
      onClick={(e) => { e.stopPropagation(); openDialog("entryHistory", entry); }}>{t("petroWallet.edit.edited")}</button>
  );
}

// Edit button of a recharge (admins and wallet editors).
export function EditRechargeButton({ entry }) {
  const { t } = useLang();
  const { canEdit, openDialog } = useWallet();
  if (!canEdit || entry?.entry_type !== "recharge") return null;
  return (
    <button type="button" className="pw-icon-btn" title={t("petroWallet.edit.button")} aria-label={`${t("petroWallet.edit.button")} ${entry.request_number || ""}`}
      onClick={(e) => { e.stopPropagation(); openDialog("editRecharge", entry); }}><Pencil size={14} /></button>
  );
}

// The full workbook of the selected period (English, 12 sheets): { run, busy, ready }.
const riyadhNow = () => `${new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ")} (Riyadh)`;
export function useWorkbookExport() {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  async function run() {
    if (!w.all || busy) return;
    setBusy(true);
    try {
      const model = walletExportModel({ all: w.all, statement: w.statement, entries: w.entries, checks: w.checks, summary: w.summary, range: w.range, services: w.services || [] });
      model.editHistory = editHistoryRows(w.history, w.entries, w.range.from, w.range.to);   // the "Edit History" sheet (069)
      await downloadWalletWorkbook(model, { by: w.userEmail, at: riyadhNow(), isAdmin: w.isAdmin });
    } finally { setBusy(false); }
  }
  return { run, busy, ready: !!w.all };
}

export const BASE = "/fuel-invoice/petroapp-wallet";

// "Ahmed A. •••1234", "Supervisor of GBE-CRD-23", or "Not in the driver list •••1234".
export function personLabel(t, p) {
  if (p.cardOnly || (!p.nidLast4 && !p.name)) return t("petroWallet.pg.person.cardSupervisor", { card: p.card || "?" });
  return p.name || t("petroWallet.pg.person.notInDirectory");
}

export function Person({ p }) {
  const { t } = useLang();
  return (
    <div className="pw-person">
      <b><bdi>{personLabel(t, p)}</bdi></b>
      {p.nidLast4 ? <span dir="ltr">•••{p.nidLast4}</span> : null}
    </div>
  );
}

// An invoice someone owes (or owed): it has an NID, or it is SUP Use / DA Use.
export const hasPerson = (i) => !!i.nid || i.useType === "SUP Use" || i.useType === "DA Use";

export const Sar =({ v, strong }) => (strong ? <b>{fmtMoney(v)}</b> : <>{fmtMoney(v)}</>);

// Header of a detail page: back button, title, the range, export.
export function DetailHead({ title, sub, back, onExport, exportDisabled, noRange, children }) {
  const { t, lang } = useLang();
  const { link, range } = useWallet();
  const navigate = useNavigate();
  const Arrow = lang === "ar" ? ArrowRight : ArrowLeft;
  return (
    <div className="pw-detail-head">
      <button type="button" className="pw-back" onClick={() => navigate(link(back ?? ""))}>
        <Arrow size={16} /> {t("petroWallet.pg.back")}
      </button>
      <div className="pw-detail-title">
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      <div className="pw-head-actions">
        {children}
        {range && !noRange && <span className="pw-chip">{fmtDate(range.from, lang)} – {fmtDate(range.to, lang)}</span>}
        {onExport && (
          <button type="button" className="btn pw-export" onClick={onExport} disabled={exportDisabled}>
            <Download size={15} /> {t("petroWallet.pg.export")}
          </button>
        )}
      </div>
    </div>
  );
}

// The Project cell of a cost row: the projects its invoices go to under the shared rule
// (invoiceProject.js), biggest first; the supervisor cards; "not mapped yet" (orange) for invoices it can't place.
export function ProjectCell({ list }) {
  const { t } = useLang();
  const names = (list || []).filter(p => p.project).map(p => (p.project === SUPERVISOR_GROUP ? t("petroWallet.pg.cost.supervisorCards") : p.project));
  const out = (list || []).some(p => !p.project);
  if (!names.length && !out) return <span className="muted">—</span>;
  return (
    <span className="pw-nowrap">
      {names.length > 0 && <bdi dir="ltr">{names.join(" · ")}</bdi>}
      {out && <span className="pw-orange">{names.length ? " · " : ""}{t("petroWallet.pg.cost.notPlaced")}</span>}
    </span>
  );
}

export const Empty = ({ children }) => <div className="wlt-empty">{children}</div>;

// Shown while the invoices are still loading (the wallet itself is already there).
export function InvoicesLoading() {
  const { t } = useLang();
  return <section className="pw-card"><div className="wlt-empty">{t("petroWallet.pg.loadingInvoices")}</div></section>;
}
// A detail page that needs the invoices, before they arrive: its header and a note.
export function WaitForInvoices({ title, back }) {
  return <><DetailHead title={title} back={back} noRange /><InvoicesLoading /></>;
}

// The status of one invoice as the wallet reads it.
export function KindPill({ kind }) {
  const { t } = useLang();
  const tone = kind === "company" ? "ok" : kind === "settled" ? "ok" : kind === "unclassified" ? "bad" : "warn";
  const label = {
    company: t("petroWallet.pg.kind.company"), settled: t("petroWallet.pg.kind.settled"), outstanding: t("petroWallet.pg.kind.outstanding"),
    waiting: t("petroWallet.pg.kind.waiting"), unclassified: t("petroWallet.pg.kind.unclassified"),
  }[kind];
  return <span className={`pw-pill ${tone}`}>{label}</span>;
}

// Invoice rows (prepared by petroWalletData.prepareInvoices).  `show`: extra columns.
export function InvoiceTable({ list, show = [] }) {
  const { t, lang } = useLang();
  const has = (c) => show.includes(c);
  if (!list.length) return <Empty>{t("petroWallet.pg.inv.empty")}</Empty>;
  const total = sumOf(list);
  return (
    <div className="pw-table-wrap">
      <table className="pw-table">
        <thead><tr>
          <th>{t("petroWallet.pg.inv.date")}</th>
          <th>{t("petroWallet.pg.inv.invoice")}</th>
          {has("branch") && <th>{t("petroWallet.pg.inv.branch")}</th>}
          <th>{t("petroWallet.pg.inv.useType")}</th>
          {has("person") && <th>{t("petroWallet.pg.inv.person")}</th>}
          <th>{t("petroWallet.pg.inv.status")}</th>
          {has("code") && <th>{t("petroWallet.pg.inv.code")}</th>}
          {has("settledOn") && <th>{t("petroWallet.pg.inv.settledOn")}</th>}
          <th className="num-cell">{t("petroWallet.pg.inv.cost")}</th>
        </tr></thead>
        <tbody>
          {list.map(i => (
            <tr key={i.id}>
              <td className="pw-nowrap">{fmtDate(i.date, lang)}</td>
              <td className="pw-nowrap" dir="ltr">{i.invoiceNumber || "—"}</td>
              {has("branch") && <td>{i.branch ? <span className="pw-code" dir="ltr">{i.branch}</span> : <span className="muted">{t("petroWallet.pg.cost.emptyBranch")}</span>}</td>}
              <td>{i.useType || <span className="muted">—</span>}</td>
              {has("person") && <td>{hasPerson(i) ? <Person p={i} /> : <span className="muted">—</span>}</td>}
              <td><KindPill kind={i.kind} /></td>
              {has("code") && <td>{i.code ? <span className="pw-code" dir="ltr">{i.code}</span> : "—"}</td>}
              {has("settledOn") && (
                <td className="pw-nowrap">
                  {i.settledOn ? fmtDate(i.settledOn, lang) : "—"}
                  {i.estimated && <span className="pw-pill pw-pill-sm" title={t("petroWallet.pg.estimatedHint")}>{t("petroWallet.pg.estimated")}</span>}
                </td>
              )}
              <td className="num-cell">{i.noCost ? <span className="pw-pill warn">{t("petroWallet.pg.inv.noCost")}</span> : fmtMoney(i.cost)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr>
          <td colSpan={4 + show.length}>{t("petroWallet.pg.total")} · {t("petroWallet.pg.inv.count", { n: list.length.toLocaleString("en-US") })}</td>
          <td className="num-cell">{fmtMoney(total)}</td>
        </tr></tfoot>
      </table>
    </div>
  );
}

// The same invoices as an Excel sheet.
export function exportInvoices(t, fileName, list) {
  const cols = [
    { key: "date", header: t("petroWallet.pg.inv.date"), width: 12 }, { key: "invoice", header: t("petroWallet.pg.inv.invoice"), width: 16 },
    { key: "branch", header: t("petroWallet.pg.inv.branch"), width: 14 }, { key: "card", header: t("petroWallet.pg.inv.card"), width: 14 },
    { key: "useType", header: t("petroWallet.pg.inv.useType"), width: 14 }, { key: "person", header: t("petroWallet.pg.inv.person"), width: 24 },
    { key: "nid", header: "NID", width: 9 }, { key: "status", header: t("petroWallet.pg.inv.status"), width: 16 },
    { key: "code", header: t("petroWallet.pg.inv.code"), width: 20 }, { key: "settledOn", header: t("petroWallet.pg.inv.settledOn"), width: 12 },
    { key: "estimated", header: t("petroWallet.pg.estimated"), width: 10 }, { key: "fuel", header: t("petroWallet.pg.inv.fuel"), width: 12 },
    { key: "cost", header: t("petroWallet.pg.inv.cost"), money: true },
  ];
  const rows = list.map(i => ({
    date: i.date, invoice: i.invoiceNumber || "", branch: i.branch || "", card: i.card || "", useType: i.useType || "",
    person: hasPerson(i) ? personLabel(t, i) : "", nid: i.nidLast4 ? `•••${i.nidLast4}` : "",
    status: i.status || "", code: i.code || "", settledOn: i.settledOn || "", estimated: i.estimated ? "✓" : "", fuel: i.fuelType || "", cost: i.cost,
  }));
  return downloadXlsx(fileName, "Invoices", cols, rows);
}

// A clickable table row (keyboard too).
export function rowLink(onOpen) {
  return {
    className: "pw-row-link", tabIndex: 0, role: "link", onClick: onOpen,
    onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } },
  };
}
