// The real settlement date of a deduction code, or of a range of codes (070).  Shows what
// will change before saving (same rules as the database), then saves through
// petroapp_wallet_set_settlement_date.
import { useMemo, useState } from "react";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import { fmtDate, fmtMoney, petroWalletErrorMessage, riyadhToday, setSettlementDate } from "../lib/petroWallet";
import { planSettlementDates } from "../lib/petroSettlements";
import { currentSettlementDates, sumOf } from "../lib/petroWalletData";
import { WalletModal } from "./WalletDialogs";

export function PetroSettlementDateDialog({ code, all, dates, onClose, onDone }) {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const today = riyadhToday();
  const [f, setF] = useState({ from: code || "", to: "", date: "", note: "" });
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.value }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const current = useMemo(() => currentSettlementDates(dates), [dates]);
  const plan = useMemo(() => planSettlementDates(all, current, f.from, f.to, f.date), [all, current, f.from, f.to, f.date]);
  const day = (d) => fmtDate(d, lang);
  const changing = plan.rows.filter(r => r.status === "new" || r.status === "change");
  const canSave = f.from.trim() && f.date && f.date <= today && !plan.error && !plan.blocked && changing.length > 0 && (!plan.needsReason || f.note.trim());

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!canSave) return;
    setSaving(true);
    const { data, error: err } = await setSettlementDate(f.from.trim(), f.to.trim(), f.date, f.note.trim());
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    const n = data?.set?.length ?? 0; const same = data?.unchanged?.length ?? 0;
    showToast(n === 0 ? t("petroWallet.pg.set.nothing") : same ? t("petroWallet.pg.set.savedSame", { n, same }) : t("petroWallet.pg.set.saved", { n }));
    onDone();
  }

  const statusText = (r) => (r.status === "before" ? t("petroWallet.pg.set.previewBefore", { date: day(r.last) })
    : r.status === "change" ? t("petroWallet.pg.set.previewChange", { date: day(r.current) })
      : r.status === "same" ? t("petroWallet.pg.set.previewSame") : t("petroWallet.pg.set.previewNew"));

  return (
    <WalletModal title={t("petroWallet.pg.set.setDateTitle")} onClose={onClose} wide>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.pg.set.setDateHelp")}</p>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.pg.set.fromCode")}</span>
            <input value={f.from} onChange={set("from")} required dir="ltr" placeholder="GBE-FD-LON-6783" /></label>
          <label className="wlt-field"><span>{t("petroWallet.pg.set.toCode")}</span>
            <input value={f.to} onChange={set("to")} dir="ltr" placeholder={t("petroWallet.pg.set.toCodeHint")} /></label>
        </div>
        <label className="wlt-field"><span>{t("petroWallet.pg.set.date")}</span>
          <input type="date" value={f.date} max={today} onChange={set("date")} required /></label>
        <label className="wlt-field"><span>{plan.needsReason ? t("petroWallet.pg.set.noteRequired") : t("petroWallet.pg.set.note")}</span>
          <textarea value={f.note} onChange={set("note")} required={plan.needsReason} placeholder={t("petroWallet.pg.set.notePlaceholder")} /></label>

        {f.from.trim() && plan.error && <div className="wlt-warn" role="status">{t(`petroWallet.errors.${plan.error}`)}</div>}
        {plan.rows.length > 0 && (
          <>
            <p className="wlt-help"><b>{t("petroWallet.pg.set.preview", { n: plan.rows.length, count: plan.rows.reduce((n, r) => n + r.count, 0), amount: fmtMoney(sumOf(plan.rows, (r) => r.total)) })}</b></p>
            <div className="pw-table-wrap pw-settle-preview">
              <table className="pw-table">
                <thead><tr>
                  <th>{t("petroWallet.pg.set.code")}</th>
                  <th className="num-cell">{t("petroWallet.pg.cost.invoices")}</th>
                  <th className="num-cell">{t("petroWallet.pg.set.total")}</th>
                  <th>{t("petroWallet.pg.set.lastInvoice")}</th>
                  <th>{t("petroWallet.pg.set.current")}</th>
                </tr></thead>
                <tbody>
                  {plan.rows.map(r => (
                    <tr key={r.key} className={r.status === "before" ? "pw-row-bad" : undefined}>
                      <td><span className="pw-code" dir="ltr">{r.code}</span></td>
                      <td className="num-cell">{r.count}</td>
                      <td className="num-cell">{fmtMoney(r.total)}</td>
                      <td className="pw-nowrap">{day(r.last)}</td>
                      <td><span className={`pw-pill pw-pill-sm${r.status === "before" ? " bad" : r.status === "change" ? " warn" : ""}`}>{statusText(r)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {plan.missing.length > 0 && <p className="wlt-help" dir="auto">{t("petroWallet.pg.set.missing", { codes: plan.missing.join(", ") })}</p>}
        {plan.blocked && <div className="wlt-error" role="alert">{t("petroWallet.pg.set.blocked", { value: plan.rows.filter(r => r.status === "before").map(r => `${r.code} (${r.last})`).join(", ") })}</div>}
        {!plan.error && plan.rows.length > 0 && f.date && !changing.length && <div className="wlt-warn" role="status">{t("petroWallet.pg.set.nothing")}</div>}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("petroWallet.dialog.cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !canSave}>{saving ? t("petroWallet.dialog.saving") : t("petroWallet.dialog.save")}</button>
        </div>
      </form>
    </WalletModal>
  );
}
