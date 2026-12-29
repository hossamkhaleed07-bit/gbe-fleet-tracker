// Service invoices (068): PetroApp services (oil change, other) paid from the wallet, in the
// range.  Totals, by project and by card, every receipt with its lines, its PDF and its oil
// change.  Admin adds, attaches a missing PDF, or voids a wrong one (append-only).
import { Fragment, useState } from "react";
import { Ban, ChevronDown, FileText, Paperclip, Plus } from "lucide-react";
import { WalletModal } from "../../components/WalletDialogs";
import { useLang } from "../../contexts/LanguageContext";
import { useToast } from "../../contexts/ToastContext";
import { downloadXlsx, fmtDate, fmtMoney, petroWalletErrorMessage, servicePdfUrl, uploadServicePdf, voidServiceInvoice } from "../../lib/petroWallet";
import { servicesView } from "../../lib/petroWalletData";
import { DetailHead, Empty, rowLink, useWallet } from "./shared";

const money3 = (n) => Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

function VoidDialog({ s, onClose, onDone }) {
  const { t } = useLang();
  const { showToast } = useToast();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    const { error: err } = await voidServiceInvoice(s.id, reason);
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    showToast(t("petroWallet.svc.voided"));
    onDone();
  }
  return (
    <WalletModal title={t("petroWallet.svc.voidTitle", { receipt: s.receipt })} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.svc.voidHelp", { amount: money3(s.total) })}</p>
        <label className="wlt-field"><span>{t("petroWallet.dialog.reason")}</span><textarea value={reason} onChange={e => setReason(e.target.value)} required autoFocus /></label>
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("petroWallet.dialog.cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !reason.trim()}>{saving ? t("petroWallet.dialog.saving") : t("petroWallet.svc.void")}</button>
        </div>
      </form>
    </WalletModal>
  );
}

export function ServiceLines({ s }) {
  const { t } = useLang();
  return (
    <table className="pw-table pw-svc-detail">
      <thead><tr><th>{t("petroWallet.svc.line.description")}</th><th className="num-cell">{t("petroWallet.svc.line.qty")}</th>
        <th className="num-cell">{t("petroWallet.svc.line.beforeVat")}</th><th className="num-cell">{t("petroWallet.svc.line.vat")}</th><th className="num-cell">{t("petroWallet.svc.line.total")}</th></tr></thead>
      <tbody>{s.lines.map(l => (
        <tr key={l.line_no}><td>{l.description}</td><td className="num-cell">{l.quantity}</td><td className="num-cell">{money3(l.before_vat)}</td>
          <td className="num-cell">{money3(l.vat)}</td><td className="num-cell">{money3(l.total)}</td></tr>
      ))}</tbody>
      <tfoot><tr><td colSpan={2}>{t("petroWallet.pg.total")}</td><td className="num-cell">{money3(s.subtotal)}</td><td className="num-cell">{money3(s.vat)}</td><td className="num-cell"><b>{money3(s.total)}</b></td></tr></tfoot>
    </table>
  );
}

export default function PetroWalletServices() {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const { services, range, isAdmin, canEdit, openDialog, reload } = useWallet();
  const [open, setOpen] = useState(() => new Set());
  const [voiding, setVoiding] = useState(null);
  const v = servicesView(services || [], range.from, range.to);
  const day = (d) => fmtDate(d, lang);
  const typeLabel = (x) => t(`petroWallet.svc.types.${x === "oil_change" ? "oil_change" : "other"}`);
  const toggle = (k) => setOpen(o => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  async function openPdf(path) {
    const { data, error } = await servicePdfUrl(path);
    if (error || !data?.signedUrl) { showToast(t("petroWallet.svc.pdfError"), "error"); return; }
    window.open(data.signedUrl, "_blank", "noopener");
  }
  async function attach(s, file) {
    if (!file) return;
    const r = await uploadServicePdf(s.id, s.receipt, file);
    if (r.error) { showToast(petroWalletErrorMessage(t, r.error), "error"); return; }
    showToast(t("petroWallet.svc.pdfAttached"));
    reload();
  }

  function exportXlsx() {
    const cols = [
      { key: "date", header: "Date", width: 12 }, { key: "receipt", header: "Receipt No.", width: 14 }, { key: "plate", header: "Vehicle", width: 14 },
      { key: "odometer", header: "Odometer", width: 11 }, { key: "type", header: "Service", width: 14 }, { key: "provider", header: "Provider", width: 24 },
      { key: "city", header: "City", width: 10 }, { key: "project", header: "Project", width: 10 }, { key: "card", header: "Card", width: 12 },
      { key: "line", header: "Line", width: 32 }, { key: "qty", header: "Qty", width: 7 },
      { key: "before", header: "Before VAT", money: true }, { key: "vat", header: "VAT", money: true }, { key: "total", header: "Total", money: true },
    ];
    const rows = [];
    for (const s of v.list.slice().reverse()) {
      for (const l of s.lines) rows.push({ date: s.date, receipt: s.receipt, plate: s.plate, odometer: s.odometer, type: s.type === "oil_change" ? "Oil change" : "Other",
        provider: s.providerName || "", city: s.city || "", project: s.project, card: s.card || "", line: l.description, qty: l.quantity, before: l.before_vat, vat: l.vat, total: l.total });
    }
    rows.push({ date: "", receipt: "Total", before: v.subtotal, vat: v.vat, total: v.total });
    downloadXlsx(`PetroApp_Service_Invoices_${range.from}_${range.to}.xlsx`, "Service Invoices", cols, rows);
  }

  if (!services) {
    return <><DetailHead title={t("petroWallet.svc.title")} noRange /><section className="pw-card"><Empty>{t("petroWallet.loading")}</Empty></section></>;
  }

  return (
    <>
      <DetailHead title={t("petroWallet.svc.title")} sub={t("petroWallet.svc.sub")} onExport={exportXlsx} exportDisabled={!v.count}>
        {canEdit && <button type="button" className="btn btn-primary pw-export" onClick={() => openDialog("service")}><Plus size={15} /> {t("petroWallet.svc.add")}</button>}
      </DetailHead>

      <section className="pw-mini-kpis four">
        <div><span>{t("petroWallet.svc.total")}</span><b>{fmtMoney(v.total)}</b><small>{t("petroWallet.svc.count", { n: v.count })}</small></div>
        <div><span>{t("petroWallet.svc.types.oil_change")}</span><b>{fmtMoney(v.oilChange)}</b></div>
        <div><span>{t("petroWallet.svc.types.other")}</span><b>{fmtMoney(v.other)}</b></div>
        <div><span>{t("petroWallet.svc.line.vat")}</span><b>{fmtMoney(v.vat)}</b><small>{t("petroWallet.svc.beforeVat", { amount: fmtMoney(v.subtotal) })}</small></div>
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.svc.listTitle")}</h3><p>{t("petroWallet.svc.listSub")}</p></div></header>
        {!v.count ? <Empty>{t("petroWallet.svc.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.svc.date")}</th><th>{t("petroWallet.svc.receipt")}</th><th>{t("petroWallet.svc.plate")}</th><th>{t("petroWallet.svc.type")}</th>
                <th>{t("petroWallet.svc.project")}</th><th>{t("petroWallet.svc.card")}</th><th className="num-cell">{t("petroWallet.svc.totalCol")}</th><th />
              </tr></thead>
              <tbody>
                {v.list.map(s => {
                  const isOpen = open.has(s.id);
                  return (
                    <Fragment key={s.id}>
                      <tr {...rowLink(() => toggle(s.id))} aria-expanded={isOpen} className={"pw-row-link" + (isOpen ? " pw-selected" : "")}>
                        <td className="pw-nowrap"><ChevronDown size={14} className={"pw-chev" + (isOpen ? " open" : "")} /> {day(s.date)}</td>
                        <td dir="ltr"><b>{s.receipt}</b></td>
                        <td dir="ltr">{s.plate}{s.odometer ? <span className="pw-age">{s.odometer.toLocaleString("en-US")} km</span> : null}</td>
                        <td>{typeLabel(s.type)}{s.type === "oil_change" && !s.oilChange && <span className="pw-pill warn pw-pill-sm">{t("petroWallet.svc.noOilChange")}</span>}</td>
                        <td>{s.project}</td>
                        <td>{s.card ? <span className="pw-code" dir="ltr">{s.card}</span> : <span className="muted">—</span>}</td>
                        <td className="num-cell"><b>{money3(s.total)}</b></td>
                        <td className="pw-nowrap" onClick={e => e.stopPropagation()}>
                          {s.pdfPath ? <button type="button" className="pw-hero-icon" title={t("petroWallet.svc.openPdf")} aria-label={t("petroWallet.svc.openPdf")} onClick={() => openPdf(s.pdfPath)}><FileText size={15} /></button>
                            : canEdit && <label className="pw-hero-icon" title={t("petroWallet.svc.attachPdf")} aria-label={t("petroWallet.svc.attachPdf")}><Paperclip size={15} />
                              <input type="file" accept="application/pdf,image/*" hidden onChange={e => attach(s, e.target.files?.[0])} /></label>}
                          {isAdmin && <button type="button" className="pw-hero-icon" title={t("petroWallet.svc.void")} aria-label={t("petroWallet.svc.void")} onClick={() => setVoiding(s)}><Ban size={15} /></button>}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="pw-group-row"><td colSpan={8}>
                          <div className="pw-svc-open">
                            <ServiceLines s={s} />
                            <p className="wlt-note">
                              {[s.providerName, s.city].filter(Boolean).join(" · ") || "—"}
                              {s.oilChange && <> · {t("petroWallet.svc.oilLinked", { km: Number(s.oilChange.next_odo).toLocaleString("en-US") })}</>}
                              {s.note && <> · {s.note}</>} · {t("petroWallet.svc.addedBy", { by: s.by || "—" })}
                            </p>
                          </div>
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot><tr><td colSpan={6}>{t("petroWallet.pg.total")} · {t("petroWallet.svc.count", { n: v.count })}</td><td className="num-cell">{money3(v.total)}</td><td /></tr></tfoot>
            </table>
          </div>
        )}
      </section>

      {v.count > 0 && (
        <div className="pw-fold-grid">
          {[["projects", t("petroWallet.svc.byProject")], ["cards", t("petroWallet.svc.byCard")]].map(([k, title]) => (
            <section className="pw-card" key={k}>
              <header className="pw-card-head"><div><h3>{title}</h3></div></header>
              <table className="pw-table">
                <tbody>{v[k].map(r => <tr key={r.key || "_"}><td>{r.key ? <b>{r.key}</b> : <span className="muted">{t("petroWallet.svc.noCard")}</span>}</td>
                  <td className="num-cell">{t("petroWallet.svc.count", { n: r.count })}</td><td className="num-cell">{money3(r.total)}</td></tr>)}</tbody>
                <tfoot><tr><td colSpan={2}>{t("petroWallet.pg.total")}</td><td className="num-cell">{money3(v.total)}</td></tr></tfoot>
              </table>
            </section>
          ))}
        </div>
      )}

      {v.voided.length > 0 && (
        <details className="pw-card pw-fold">
          <summary><span><b>{t("petroWallet.svc.voidedTitle")}</b><small>{t("petroWallet.svc.voidedSub")}</small></span><span className="pw-chip">{v.voided.length}</span><ChevronDown size={16} className="pw-chev" /></summary>
          <table className="pw-table">
            <tbody>{v.voided.map(s => <tr key={s.id}><td>{day(s.date)}</td><td dir="ltr">{s.receipt}</td><td dir="ltr">{s.plate}</td><td className="num-cell">{money3(s.total)}</td><td>{s.voidReason}<span className="pw-age">{s.voidBy}</span></td></tr>)}</tbody>
          </table>
        </details>
      )}

      {voiding && <VoidDialog s={voiding} onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); reload(); }} />}
    </>
  );
}
