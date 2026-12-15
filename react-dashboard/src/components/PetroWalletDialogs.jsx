import { useState } from "react";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import {
  addEntry, addOpeningCorrection, editRecharge, fmtDate, fmtMoney, importRecharges, loadRequestNumbers, parseAmount, parseRechargeRows, petroWalletErrorMessage, planImport,
  readWorkbookRows, riyadhToday, saveCheck, setThreshold,
} from "../lib/petroWallet";
import { checksAfter, rechargeChanges } from "../lib/petroWalletData";
import { WalletModal } from "./WalletDialogs";

function Foot({ onClose, saving, label, disabled }) {
  const { t } = useLang();
  return (
    <div className="wlt-modal-foot">
      <button type="button" className="btn" onClick={onClose}>{t("petroWallet.dialog.cancel")}</button>
      <button type="submit" className="btn btn-primary" disabled={saving || disabled}>{saving ? t("petroWallet.dialog.saving") : label}</button>
    </div>
  );
}

// Opening balance, recharge or adjustment.
export function PetroEntryDialog({ kind, summary, onClose, onDone }) {
  const { t } = useLang();
  const { showToast } = useToast();
  const today = riyadhToday();
  const [f, setF] = useState({ amount: "", sign: "-", date: today, requestNumber: "", paymentReference: "", method: "", note: "", confirm: false, openingCorrection: false });
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const isOpening = kind === "opening_balance";
  const isAdj = kind === "adjustment";
  const onOpeningDate = !!summary?.opening_date && f.date === summary.opening_date;

  async function submit(e) {
    e.preventDefault();
    setError("");
    const n = parseAmount(f.amount);
    if (n == null) { setError(t("petroWallet.errors.PETRO_WALLET_AMOUNT_REQUIRED")); return; }
    const amount = isAdj && f.sign === "-" ? -Math.abs(n) : n;
    setSaving(true);
    // an adjustment on the opening date can be marked as correcting the opening balance (069)
    const { error: err } = isAdj && onOpeningDate && f.openingCorrection
      ? await addOpeningCorrection(amount, f.note)
      : await addEntry({
        type: kind, amount, date: f.date, requestNumber: f.requestNumber, paymentReference: f.paymentReference, method: f.method, note: f.note,
      });
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    showToast(t(`petroWallet.dialog.saved.${kind}`));
    onDone();
  }

  return (
    <WalletModal title={t(`petroWallet.dialog.title.${kind}`)} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t(`petroWallet.dialog.help.${kind}`)}</p>
        <div className="wlt-row2">
          {isAdj ? (
            <label className="wlt-field"><span>{t("petroWallet.dialog.direction")}</span>
              <select value={f.sign} onChange={set("sign")}>
                <option value="-">{t("petroWallet.dialog.decrease")}</option>
                <option value="+">{t("petroWallet.dialog.increase")}</option>
              </select>
            </label>
          ) : null}
          <label className="wlt-field"><span>{t("petroWallet.dialog.amount")}</span>
            <input inputMode="decimal" value={f.amount} onChange={set("amount")} required autoFocus placeholder="0.00" /></label>
          <label className="wlt-field"><span>{t("petroWallet.dialog.date")}</span>
            <input type="date" value={f.date} max={today} min={isOpening ? undefined : summary?.opening_date} onChange={set("date")} required /></label>
        </div>
        {kind === "recharge" && (
          <>
            <div className="wlt-row2">
              <label className="wlt-field"><span>{t("petroWallet.dialog.requestNumber")}</span>
                <input value={f.requestNumber} onChange={set("requestNumber")} required /></label>
              <label className="wlt-field"><span>{t("petroWallet.dialog.paymentReference")}</span>
                <input value={f.paymentReference} onChange={set("paymentReference")} /></label>
            </div>
            <label className="wlt-field"><span>{t("petroWallet.dialog.method")}</span>
              <input value={f.method} onChange={set("method")} list="pw-methods" />
              <datalist id="pw-methods"><option value="Bank transfer" /><option value="SADAD" /><option value="Card" /></datalist></label>
          </>
        )}
        <label className="wlt-field"><span>{isAdj ? t("petroWallet.dialog.reason") : t("petroWallet.dialog.note")}</span>
          <textarea value={f.note} onChange={set("note")} required={isAdj} /></label>
        {isOpening && (
          <label className="wlt-check"><input type="checkbox" checked={f.confirm} onChange={set("confirm")} /> {t("petroWallet.dialog.openingConfirm")}</label>
        )}
        {isAdj && onOpeningDate && (
          <label className="wlt-check"><input type="checkbox" checked={f.openingCorrection} onChange={set("openingCorrection")} /> {t("petroWallet.dialog.openingCorrection")}</label>
        )}
        {!isOpening && <p className="wlt-help">{t(kind === "recharge" ? "petroWallet.dialog.rechargeEditable" : "petroWallet.dialog.appendOnly")}</p>}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <Foot onClose={onClose} saving={saving} label={t("petroWallet.dialog.save")} disabled={isOpening && !f.confirm} />
      </form>
    </WalletModal>
  );
}

// PetroApp "Recharge Requests" Excel -> Approved recharges not already in the wallet.
export function PetroImportDialog({ summary, onClose, onDone }) {
  const { t } = useLang();
  const { showToast } = useToast();
  const [state, setState] = useState({ step: "pick" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function pick(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setState({ step: "reading", name: file.name });
    try {
      const [rows, existing] = await Promise.all([readWorkbookRows(file), loadRequestNumbers()]);
      if (existing.error) throw existing.error;
      const parsed = parseRechargeRows(rows);
      if (!parsed.ok) { setState({ step: "pick" }); setError(t("petroWallet.import.badHeader", { missing: parsed.missing.map(f => t(`petroWallet.import.fields.${f}`)).join("، "), headers: parsed.headers.join(" | ") || "—" })); return; }
      const beforeOpening = parsed.approved.filter(r => r.entry_date < summary.opening_date);
      const usable = parsed.approved.filter(r => r.entry_date >= summary.opening_date);
      setState({ step: "preview", name: file.name, parsed, beforeOpening, plan: planImport(usable, existing.data) });
    } catch (err) {
      setState({ step: "pick" });
      setError(err?.code ? petroWalletErrorMessage(t, err) : t("petroWallet.import.unreadable"));
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (state.step !== "preview" || !state.plan.toAdd.length) return;
    setSaving(true);
    setError("");
    const { data, error: err } = await importRecharges(state.plan.toAdd);
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    showToast(t("petroWallet.import.done", { n: data.inserted, skipped: data.skipped_duplicates }));
    onDone();
  }

  const p = state.plan;
  return (
    <WalletModal title={t("petroWallet.import.title")} sub={state.name} onClose={onClose} wide>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.import.help")}</p>
        <label className="wlt-field"><span>{t("petroWallet.import.file")}</span>
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={pick} /></label>
        {state.step === "reading" && <div className="wlt-empty">{t("petroWallet.import.reading")}</div>}
        {state.step === "preview" && (
          <>
            <div className="pw-import-cols">
              <b>{t("petroWallet.import.columnsUsed")}</b>
              {Object.entries(state.parsed.columns).map(([f, h]) => <span key={f} className="badge neutral">{t(`petroWallet.import.fields.${f}`)}: {h}</span>)}
            </div>
            <ul className="pw-import-summary">
              <li className="good">{t("petroWallet.import.new", { n: p.toAdd.length, amount: fmtMoney(p.total) })}</li>
              {p.alreadyIn.length > 0 && <li>{t("petroWallet.import.alreadyIn", { n: p.alreadyIn.length })}</li>}
              {p.repeated.length > 0 && <li>{t("petroWallet.import.repeated", { n: p.repeated.length })}</li>}
              {state.parsed.notApproved > 0 && <li>{t("petroWallet.import.notApproved", { n: state.parsed.notApproved, statuses: Object.entries(state.parsed.statuses).map(([k, v]) => `${k} (${v})`).join("، ") })}</li>}
              {state.beforeOpening.length > 0 && <li className="warn">{t("petroWallet.import.beforeOpening", { n: state.beforeOpening.length })}</li>}
              {state.parsed.invalid.length > 0 && (
                <li className="warn">{t("petroWallet.import.invalid", { n: state.parsed.invalid.length })}
                  <span className="wlt-recon-formula">{state.parsed.invalid.slice(0, 8).map(r => t("petroWallet.import.invalidRow", { row: r.sheetRow, fields: r.reasons.map(x => t(`petroWallet.import.fields.${x}`)).join("، ") })).join(" · ")}</span>
                </li>
              )}
            </ul>
            {p.toAdd.length > 0 && (
              <div className="table-wrap pw-import-table">
                <table>
                  <thead><tr>
                    <th>{t("petroWallet.import.fields.request_number")}</th><th>{t("petroWallet.import.fields.entry_date")}</th>
                    <th className="num-cell">{t("petroWallet.import.fields.amount")}</th>
                    <th>{t("petroWallet.import.fields.payment_reference")}</th><th>{t("petroWallet.import.fields.method")}</th>
                  </tr></thead>
                  <tbody>
                    {p.toAdd.slice(0, 200).map(r => (
                      <tr key={r.request_number}><td>{r.request_number}</td><td>{r.entry_date}</td><td className="num-cell">{fmtMoney(r.amount)}</td>
                        <td>{r.payment_reference || ""}</td><td>{r.method || ""}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <Foot onClose={onClose} saving={saving} disabled={state.step !== "preview" || !p?.toAdd.length}
          label={state.step === "preview" ? t("petroWallet.import.save", { n: p.toAdd.length }) : t("petroWallet.dialog.save")} />
      </form>
    </WalletModal>
  );
}

// The balance shown in the PetroApp app against ours.
export function PetroReconcileDialog({ summary, onClose, onDone }) {
  const { t } = useLang();
  const { showToast } = useToast();
  const [app, setApp] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const appN = parseAmount(app);
  const diff = appN == null ? null : Math.round((appN - Number(summary.balance)) * 100) / 100;

  async function submit(e) {
    e.preventDefault();
    if (appN == null) { setError(t("petroWallet.errors.PETRO_WALLET_APP_BALANCE_REQUIRED")); return; }
    setSaving(true);
    const { error: err } = await saveCheck(appN, note);
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    showToast(t("petroWallet.recon.saved"));
    onDone();
  }

  return (
    <WalletModal title={t("petroWallet.recon.dialogTitle")} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.recon.help")}</p>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.recon.colApp")}</span>
            <input inputMode="decimal" value={app} onChange={e => setApp(e.target.value)} required autoFocus placeholder="0.00" /></label>
          <div className="wlt-field"><span>{t("petroWallet.recon.colOurs")}</span><b className="pw-big">{fmtMoney(summary.balance)}</b>
            <small>{t("petroWallet.loadedTo", { date: summary.invoices_loaded_to || "—" })}</small></div>
        </div>
        {diff != null && (
          <div className={"wlt-alert " + (diff === 0 ? "info" : "warning")}>
            {diff === 0 ? t("petroWallet.recon.match") : t("petroWallet.recon.difference", { amount: (diff > 0 ? "+" : "") + fmtMoney(diff) })}
            {diff < 0 && <span> · {t("petroWallet.recon.diffNegative")}</span>}
            {diff > 0 && <span> · {t("petroWallet.recon.diffPositive")}</span>}
          </div>
        )}
        <label className="wlt-field"><span>{t("petroWallet.dialog.note")}</span>
          <textarea value={note} onChange={e => setNote(e.target.value)} /></label>
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <Foot onClose={onClose} saving={saving} label={t("petroWallet.recon.save")} />
      </form>
    </WalletModal>
  );
}

export function PetroThresholdDialog({ summary, onClose, onDone }) {
  const { t } = useLang();
  const { showToast } = useToast();
  const [days, setDays] = useState(String(summary.low_days_threshold ?? 5));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    const { error: err } = await setThreshold(Number(days));
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    showToast(t("petroWallet.settings.saved"));
    onDone();
  }

  return (
    <WalletModal title={t("petroWallet.settings.title")} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.settings.help")}</p>
        <label className="wlt-field"><span>{t("petroWallet.settings.days")}</span>
          <input type="number" min={1} max={60} step={1} value={days} onChange={e => setDays(e.target.value)} required autoFocus /></label>
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <Foot onClose={onClose} saving={saving} label={t("petroWallet.dialog.save")} />
      </form>
    </WalletModal>
  );
}

// Edit a recharge (069): the five editable fields and a required reason.  Every changed field
// is logged in the edit history by the database.
export function PetroRechargeEditDialog({ entry, summary, checks, onClose, onDone }) {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const today = riyadhToday();
  const [f, setF] = useState({
    amount: String(Number(entry.amount).toFixed(2)), entry_date: entry.entry_date, request_number: entry.request_number || "",
    payment_reference: entry.payment_reference || "", method: entry.method || "", reason: "",
  });
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.value }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const amount = parseAmount(f.amount);
  const changes = rechargeChanges(entry, { ...f, amount: amount ?? entry.amount });
  const changed = Object.keys(changes);
  const recheck = checksAfter(checks, entry.entry_date, f.entry_date);

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (amount == null) { setError(t("petroWallet.errors.PETRO_WALLET_AMOUNT_REQUIRED")); return; }
    if (!changed.length) { setError(t("petroWallet.edit.nothing")); return; }
    if (!f.reason.trim()) { setError(t("petroWallet.errors.PETRO_WALLET_REASON_REQUIRED")); return; }
    setSaving(true);
    const { data, error: err } = await editRecharge(entry.id, changes, f.reason.trim());
    setSaving(false);
    if (err) { setError(petroWalletErrorMessage(t, err)); return; }
    showToast(t("petroWallet.edit.saved", { n: data?.changed ?? changed.length }));
    onDone();
  }

  return (
    <WalletModal title={t("petroWallet.edit.title", { request: entry.request_number })} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.edit.help")}</p>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.dialog.amount")}</span>
            <input inputMode="decimal" value={f.amount} onChange={set("amount")} required /></label>
          <label className="wlt-field"><span>{t("petroWallet.dialog.date")}</span>
            <input type="date" value={f.entry_date} max={today} min={summary?.opening_date} onChange={set("entry_date")} required /></label>
        </div>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.dialog.requestNumber")}</span>
            <input value={f.request_number} onChange={set("request_number")} required dir="ltr" /></label>
          <label className="wlt-field"><span>{t("petroWallet.dialog.paymentReference")}</span>
            <input value={f.payment_reference} onChange={set("payment_reference")} dir="ltr" /></label>
        </div>
        <label className="wlt-field"><span>{t("petroWallet.dialog.method")}</span>
          <input value={f.method} onChange={set("method")} list="pw-methods-edit" />
          <datalist id="pw-methods-edit"><option value="Bank transfer" /><option value="Al Rajhi bank" /><option value="SADAD" /><option value="Card" /></datalist></label>
        <label className="wlt-field"><span>{t("petroWallet.edit.reason")}</span>
          <textarea value={f.reason} onChange={set("reason")} required placeholder={t("petroWallet.edit.reasonPlaceholder")} /></label>
        {changed.length > 0 && (
          <p className="wlt-help">{t("petroWallet.edit.changes", { fields: changed.map(k => t(`petroWallet.edit.fields.${k}`)).join("، ") })}</p>
        )}
        {recheck.count > 0 && (
          <div className="wlt-warn" role="status">{t("petroWallet.edit.recheck", { n: recheck.count, date: fmtDate(recheck.first, lang) })}</div>
        )}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <Foot onClose={onClose} saving={saving} label={t("petroWallet.dialog.save")} disabled={!changed.length || !f.reason.trim()} />
      </form>
    </WalletModal>
  );
}

// The edit history of one entry: when, who, field, old -> new, reason.
export function PetroEntryHistoryDialog({ entry, history, onClose }) {
  const { t, lang } = useLang();
  const what = entry.request_number || t(`petroWallet.kind.${entry.entry_type}`);
  const value = (field, v) => {
    if (v == null || v === "") return <span className="muted">{t("petroWallet.edit.empty")}</span>;
    if (field === "amount") return fmtMoney(Number(v));
    if (field === "entry_date") return fmtDate(v, lang);
    return <span dir="ltr">{v}</span>;
  };
  const when = (ts) => new Date(ts).toLocaleString(lang === "ar" ? "ar-EG" : "en-GB", { timeZone: "Asia/Riyadh", dateStyle: "medium", timeStyle: "short" });
  return (
    <WalletModal title={t("petroWallet.edit.historyTitle", { what })} onClose={onClose} wide>
      <div className="wlt-modal-body">
        {!history.length ? <div className="wlt-empty">{t("petroWallet.edit.noHistory")}</div> : (
          <div className="pw-table-wrap">
            <table className="pw-table pw-history">
              <thead><tr>
                <th>{t("petroWallet.edit.when")}</th><th>{t("petroWallet.edit.who")}</th><th>{t("petroWallet.edit.field")}</th>
                <th>{t("petroWallet.edit.change")}</th><th>{t("petroWallet.edit.why")}</th>
              </tr></thead>
              <tbody>
                {history.slice().reverse().map(h => (
                  <tr key={h.id}>
                    <td className="pw-nowrap">{when(h.changed_at)}</td>
                    <td className="muted" dir="ltr">{h.changed_by_email || "—"}</td>
                    <td>{t(`petroWallet.edit.fields.${h.field}`)}</td>
                    <td className="pw-nowrap">{value(h.field, h.old_value)} <span className="arrow">→</span> <b>{value(h.field, h.new_value)}</b></td>
                    <td>{h.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </WalletModal>
  );
}
