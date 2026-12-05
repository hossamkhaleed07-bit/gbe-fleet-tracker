import { useEffect, useMemo, useState } from "react";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import {
  addEntry, fmtMoney, importRecharges, loadRequestNumbers, parseAmount, parseRechargeRows, petroWalletErrorMessage, planImport,
  loadBranchMapping, readWorkbookRows, riyadhToday, saveCheck, setBranchProject, setThreshold, sortMapping,
} from "../lib/petroWallet";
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
  const [f, setF] = useState({ amount: "", sign: "-", date: today, requestNumber: "", paymentReference: "", method: "", note: "", confirm: false });
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const isOpening = kind === "opening_balance";
  const isAdj = kind === "adjustment";

  async function submit(e) {
    e.preventDefault();
    setError("");
    const n = parseAmount(f.amount);
    if (n == null) { setError(t("petroWallet.errors.PETRO_WALLET_AMOUNT_REQUIRED")); return; }
    const amount = isAdj && f.sign === "-" ? -Math.abs(n) : n;
    setSaving(true);
    const { error: err } = await addEntry({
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
        {!isOpening && <p className="wlt-help">{t("petroWallet.dialog.appendOnly")}</p>}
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

// Branch -> project.  Every Branch value on the PetroApp invoices (unmapped first) with
// its project; saves only the rows that changed.  An empty project unmaps.  Admin only.
export function PetroBranchMapDialog({ onClose, onDone }) {
  const { t } = useLang();
  const { showToast } = useToast();
  const [rows, setRows] = useState(null);
  const [edits, setEdits] = useState({}); // branch_key -> project typed
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let stale = false;
    loadBranchMapping().then(({ data, error: err }) => {
      if (stale) return;
      if (err) setError(petroWalletErrorMessage(t, err));
      setRows(sortMapping(data));
    });
    return () => { stale = true; };
  }, [t]);

  const projects = useMemo(() => [...new Set((rows || []).map(r => r.project).filter(Boolean))].sort(), [rows]);
  const valueOf = (r) => (r.branch_key in edits ? edits[r.branch_key] : r.project || "");
  const changed = (rows || []).filter(r => r.branch_key in edits && edits[r.branch_key].trim().replace(/\s+/g, " ") !== (r.project || ""));
  const unmapped = (rows || []).filter(r => !valueOf(r).trim()).length;

  async function submit(e) {
    e.preventDefault();
    setSaving(true); setError("");
    let saved = 0;
    for (const r of changed) {
      const { error: err } = await setBranchProject(r.branch, edits[r.branch_key]);
      if (err) {
        setSaving(false);
        setError(`${r.branch || t("petroWallet.ov.attention.unmappedEmpty")}: ${petroWalletErrorMessage(t, err)}`);
        return;
      }
      saved++;
    }
    setSaving(false);
    showToast(t("petroWallet.ov.map.saved", { n: saved }));
    onDone();
  }

  return (
    <WalletModal title={t("petroWallet.ov.map.title")} onClose={onClose} wide>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.ov.map.help")}</p>
        {!rows ? <div className="wlt-empty">{t("petroWallet.loading")}</div> : !rows.length ? <div className="wlt-empty">{t("petroWallet.ov.map.empty")}</div> : (
          <>
            <p className="pw-map-count">{unmapped ? t("petroWallet.ov.map.unmappedCount", { n: unmapped }) : t("petroWallet.ov.map.allMapped")}</p>
            <div className="pw-table-wrap pw-map-wrap">
              <table className="pw-table pw-map">
                <thead><tr>
                  <th>{t("petroWallet.ov.map.branch")}</th>
                  <th className="num-cell">{t("petroWallet.ov.map.invoices")}</th>
                  <th className="num-cell">{t("petroWallet.ov.map.sar")}</th>
                  <th>{t("petroWallet.ov.map.project")}</th>
                </tr></thead>
                <tbody>
                  {rows.map(r => {
                    const v = valueOf(r);
                    return (
                      <tr key={r.branch_key} className={v.trim() ? "" : "pw-map-unmapped"}>
                        <td><span className="pw-code" dir="ltr">{r.branch || t("petroWallet.ov.attention.unmappedEmpty")}</span></td>
                        <td className="num-cell">{Number(r.invoices).toLocaleString("en-US")}</td>
                        <td className="num-cell">{fmtMoney(r.sar)}</td>
                        <td>
                          <input type="text" list="pw-map-projects" maxLength={40} value={v} dir="ltr"
                            placeholder={t("petroWallet.ov.map.placeholder")} aria-label={t("petroWallet.ov.map.projectFor", { branch: r.branch || "—" })}
                            onChange={e => setEdits(x => ({ ...x, [r.branch_key]: e.target.value }))} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <datalist id="pw-map-projects">{projects.map(p => <option key={p} value={p} />)}</datalist>
            </div>
          </>
        )}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <Foot onClose={onClose} saving={saving} disabled={!changed.length}
          label={changed.length ? t("petroWallet.ov.map.save", { n: changed.length }) : t("petroWallet.dialog.save")} />
      </form>
    </WalletModal>
  );
}
