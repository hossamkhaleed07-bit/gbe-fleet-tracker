// The half-month settlement sheet (071), admins only.
//   Export: pick the settlement (default: the latest closed half-month), see what it takes per
//           sheet, download the workbook payroll fills.
//   Import: upload the filled workbook and the settlement date, see per person what will be
//           saved, what is skipped and what changed since the export, then save the whole batch
//           at once (petroapp_wallet_import_settlement).
// Loads its own data, so it works on the Invoices page as on the wallet's Settlements page.
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import { fmtDate, fmtMoney, importSettlement, loadSummary, petroWalletErrorMessage, riyadhToday } from "../lib/petroWallet";
import { loadSettlementSheetInvoices, loadUsedCodes } from "../lib/petroWalletData";
import {
  buildSettlementSheet, defaultPeriod, importPayload, makePeriod, periodWarnings, planSettlementImport, readSettlementSheet,
  selectionItems, settlementFingerprint, settlementPeriods, settlementSelection, settlementSheetFileName,
} from "../lib/petroSettlementSheet";
import { WalletModal } from "./WalletDialogs";

const riyadhNow = () => `${new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ")} (Riyadh)`;
const BLOCKING = new Set(["badFormat", "codeTwice", "twoCodes", "used"]);

export function PetroSettlementSheetDialog({ mode = "export", onClose, onDone }) {
  const { t } = useLang();
  const k = (key, vars) => t(`petroWallet.pg.sheet.${key}`, vars);
  const [tab, setTab] = useState(mode);
  const [data, setData] = useState({ loading: true, rows: [], loadedTo: null, today: riyadhToday(), error: null });

  useEffect(() => {
    let live = true;
    Promise.all([loadSettlementSheetInvoices(), loadSummary()]).then(([inv, sum]) => {
      // "today" as the database counts it (Riyadh), the same day the import checks against
      if (live) setData({ loading: false, rows: inv.data || [], loadedTo: sum.data?.invoices_loaded_to || null, today: sum.data?.today || riyadhToday(), error: inv.error || null });
    });
    return () => { live = false; };
  }, []);

  return (
    <WalletModal title={k("title")} onClose={onClose} wide>
      <div className="wlt-modal-body">
        <div className="pw-tabs" role="tablist">
          {["export", "import"].map(x => (
            <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? "active" : undefined} onClick={() => setTab(x)}>
              {k(x === "export" ? "tabExport" : "tabImport")}
            </button>
          ))}
        </div>
        {data.loading ? <p className="wlt-help">{k("loading")}</p>
          : data.error ? <div className="wlt-error" role="alert">{petroWalletErrorMessage(t, data.error)}</div>
            : tab === "export" ? <ExportPane data={data} onClose={onClose} />
              : <ImportPane data={data} onClose={onClose} onDone={onDone} />}
      </div>
    </WalletModal>
  );
}

function ExportPane({ data, onClose }) {
  const { t, lang } = useLang();
  const { session } = useAuth();
  const { showToast } = useToast();
  const k = (key, vars) => t(`petroWallet.pg.sheet.${key}`, vars);
  const today = data.today;
  const periods = useMemo(() => settlementPeriods(today), [today]);
  const [key, setKey] = useState(() => defaultPeriod(periods).key);
  const period = periods.find(p => p.key === key) || periods[0];
  const sel = useMemo(() => settlementSelection(data.rows, period), [data.rows, period]);
  const supLater = useMemo(() => (period.kind === "first_half"
    ? settlementSelection(data.rows, makePeriod("month_end", period.month)).totals.supervisors : null), [data.rows, period]);
  const warnings = periodWarnings(period, today, data.loadedTo);
  const [busy, setBusy] = useState(false);
  const day = (d) => fmtDate(d, lang);
  const noNid = (g) => sel.missingNid.filter(r => (g === "SUP") === (String(r.use_type).trim() === "SUP Use")).length;

  async function download() {
    setBusy(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const fingerprint = await settlementFingerprint(selectionItems(sel));
      const exportId = globalThis.crypto.randomUUID();
      const wb = buildSettlementSheet(ExcelJS, sel, { period, exportId, fingerprint, at: riyadhNow(), by: session?.user?.email || "", loadedTo: data.loadedTo });
      const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = settlementSheetFileName(period);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      showToast(e?.message || String(e), "error");
    }
    setBusy(false);
  }

  const drivers = sel.groups.filter(g => g.name !== "SUP");
  const sup = sel.groups.find(g => g.name === "SUP");
  return (
    <>
      <p className="wlt-help">{k("exportHelp")}</p>
      <label className="wlt-field"><span>{k("period")}</span>
        <select value={period.key} onChange={(e) => setKey(e.target.value)} dir="ltr">
          {periods.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select></label>
      {warnings.map(w => (
        <div key={w.key} className="wlt-warn" role="status">
          {w.key === "notClosed" ? k("notClosed", { date: day(w.to) })
            : w.loadedTo ? k("loadedTo", { date: day(w.loadedTo), from: day(w.from), to: day(w.to) }) : k("loadedNone")}
        </div>
      ))}
      {sel.groups.length === 0 ? <p className="wlt-help"><b>{k("empty")}</b></p> : (
        <div className="pw-table-wrap pw-settle-preview">
          <table className="pw-table">
            <thead><tr>
              <th>{k("group")}</th><th className="num-cell">{k("people")}</th><th className="num-cell">{k("invoices")}</th>
              <th className="num-cell">{k("amount")}</th><th className="num-cell">{k("noNid")}</th>
            </tr></thead>
            <tbody>
              {drivers.map(g => (
                <tr key={g.name}><td dir="ltr">{g.name}</td><td className="num-cell">{g.people.length}</td><td className="num-cell">{g.invoices}</td>
                  <td className="num-cell">{fmtMoney(g.total)}</td><td className="num-cell">{g.name === "DA" ? noNid("DA") : "—"}</td></tr>
              ))}
              <tr className="pw-total-row"><td>{k("driversTotal")}</td><td className="num-cell">{sel.totals.drivers.people}</td>
                <td className="num-cell">{sel.totals.drivers.invoices}</td><td className="num-cell">{fmtMoney(sel.totals.drivers.total)}</td><td className="num-cell">{noNid("DA")}</td></tr>
              {sup && (
                <tr><td>{k("supTotal")}</td><td className="num-cell">{sup.people.length}</td><td className="num-cell">{sup.invoices}</td>
                  <td className="num-cell">{fmtMoney(sup.total)}</td><td className="num-cell">{noNid("SUP")}</td></tr>
              )}
              {sup && (
                <tr className="pw-total-row"><td>{k("allTotal")}</td><td className="num-cell">{sel.totals.people}</td><td className="num-cell">{sel.totals.invoices}</td>
                  <td className="num-cell">{fmtMoney(sel.totals.total)}</td><td className="num-cell">{sel.missingNid.length}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="wlt-help">{period.kind === "first_half"
        ? k("supExcluded", { n: supLater.invoices, amount: fmtMoney(supLater.total) }) : k("supIncluded")}</p>
      {sel.missingNid.length > 0 && <div className="wlt-warn" role="status">{k("missingNid", { n: sel.missingNid.length, amount: fmtMoney(sel.missingNid.reduce((n, r) => n + Number(r.cost || 0), 0)) })}</div>}
      {sel.older.length > 0 && <p className="wlt-help">{k("older", { n: sel.older.length, amount: fmtMoney(sel.older.reduce((n, r) => n + Math.round(Number(r.cost || 0) * 1000), 0) / 1000) })}</p>}
      <div className="wlt-modal-foot">
        <button type="button" className="btn" onClick={onClose}>{t("petroWallet.dialog.cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={busy || !sel.groups.length} onClick={download}>{busy ? k("downloading") : k("download")}</button>
      </div>
    </>
  );
}

function ImportPane({ data, onClose, onDone }) {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const k = (key, vars) => t(`petroWallet.pg.sheet.${key}`, vars);
  const today = data.today;
  const [st, setSt] = useState({ reading: false, error: "", file: null, name: "", plan: null });
  const [settledOn, setSettledOn] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const day = (d) => fmtDate(d, lang);

  async function pick(e) {
    const f = e.target.files?.[0];
    setSaveError("");
    if (!f) { setSt({ reading: false, error: "", file: null, name: "", plan: null }); return; }
    setSt({ reading: true, error: "", file: null, name: f.name, plan: null });
    const ExcelJS = (await import("exceljs")).default;
    const file = await readSettlementSheet(ExcelJS, await f.arrayBuffer());
    if (file.error) { setSt({ reading: false, error: k(file.error, { sheet: file.sheet || "" }), file: null, name: f.name, plan: null }); return; }
    const fpOk = (await settlementFingerprint(file.groups.flatMap(g => g.rows))) === file.info.fingerprint;
    const used = await loadUsedCodes(file.groups.flatMap(g => [...g.codes.values()]));
    if (used.error) { setSt({ reading: false, error: petroWalletErrorMessage(t, used.error), file: null, name: f.name, plan: null }); return; }
    setSt({ reading: false, error: "", file, name: f.name, plan: planSettlementImport(file, data.rows, used.data, fpOk) });
  }

  const plan = st.plan;
  const min = plan?.period.to || "";
  const dateOk = settledOn && settledOn >= min && settledOn <= today;
  const canSave = plan && !plan.blocked && !plan.error && plan.rows.length > 0 && dateOk;

  async function save() {
    if (!canSave) return;
    setSaving(true); setSaveError("");
    const { data: r, error } = await importSettlement(importPayload(plan, st.file, settledOn, st.name));
    setSaving(false);
    if (error) { setSaveError(petroWalletErrorMessage(t, error)); return; }
    showToast(k("saved", { codes: r?.codes ?? plan.totals.codes, invoices: r?.invoices ?? plan.totals.invoices, date: day(settledOn) }));
    onDone?.();
  }

  const whyText = (c) => k(`why.${c.reason}`, { value: c.reason === "cost" ? fmtMoney(c.now?.cost) : c.reason === "coded" ? c.now?.code : c.now?.status || "—" });
  return (
    <>
      <p className="wlt-help">{k("importHelp")}</p>
      <div className="wlt-row2">
        <label className="wlt-field"><span>{k("file")}</span>
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={pick} /></label>
        <label className="wlt-field"><span>{k("settledOn")}{min ? ` · ${k("settledOnHint", { min: day(min) })}` : ""}</span>
          <input type="date" value={settledOn} min={min || undefined} max={today} onChange={(e) => setSettledOn(e.target.value)} required /></label>
      </div>
      {st.reading && <p className="wlt-help">{k("reading")}</p>}
      {st.error && <div className="wlt-error" role="alert">{st.error}</div>}
      {plan && (
        <>
          <p className="wlt-help" dir="auto"><b>{plan.period.label}</b>{st.file.info.exportId ? ` · Export ID ${st.file.info.exportId.slice(0, 8)}` : ""}</p>
          {plan.error && <div className="wlt-error" role="alert">{t(`petroWallet.errors.PETRO_WALLET_SETTLE_BEFORE_DECEMBER`)}</div>}
          {!plan.fingerprintOk && <div className="wlt-warn" role="status">{k("fingerprintBad")}</div>}
          <div className="pw-table-wrap pw-settle-preview">
            <table className="pw-table">
              <thead><tr>
                <th>{k("person")}</th><th>{k("group")}</th><th>{k("code")}</th>
                <th className="num-cell">{k("inFile")}</th><th className="num-cell">{k("toSave")}</th><th>{k("status")}</th>
              </tr></thead>
              <tbody>
                {plan.people.map(p => (
                  <tr key={p.nid} className={BLOCKING.has(p.status) ? "pw-row-bad" : undefined}>
                    <td>{p.name}<div className="muted" dir="ltr">{p.nid}</div></td>
                    <td dir="ltr">{p.groups.join(", ")}</td>
                    <td><span className="pw-code" dir="ltr">{p.code || "—"}</span></td>
                    <td className="num-cell pw-nowrap">{p.fileCount} · {fmtMoney(p.fileTotal)}</td>
                    <td className="num-cell pw-nowrap">{p.status === "ok" ? `${p.saveCount} · ${fmtMoney(p.saveTotal)}` : "—"}</td>
                    <td><span className={`pw-pill pw-pill-sm${BLOCKING.has(p.status) ? " bad" : p.status === "ok" ? "" : " warn"}`}>{k(`st.${p.status}`)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {plan.changed.length > 0 && (
            <>
              <p className="wlt-help"><b>{k("changedTitle", { n: plan.changed.length })}</b></p>
              <div className="pw-table-wrap pw-settle-preview">
                <table className="pw-table">
                  <thead><tr><th>{k("invoice")}</th><th>{k("person")}</th><th>{k("group")}</th><th>{k("reason")}</th></tr></thead>
                  <tbody>
                    {plan.changed.map(c => (
                      <tr key={`${c.id}-${c.reason}`}><td dir="ltr">{c.invoiceNumber}</td><td>{c.name}</td><td dir="ltr">{c.group}</td><td>{whyText(c)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {plan.notInFile.length > 0 && <p className="wlt-help">{k("notInFile", { n: plan.notInFile.length, amount: fmtMoney(plan.notInFile.reduce((n, r) => n + Math.round(Number(r.cost || 0) * 1000), 0) / 1000) })}</p>}
          {plan.blocked && !plan.error && <div className="wlt-error" role="alert">{k("blocked")}</div>}
          {!plan.blocked && <p className="wlt-help"><b>{k("willSave", { codes: plan.totals.codes, invoices: plan.totals.invoices, amount: fmtMoney(plan.totals.total), skipped: plan.totals.skipped })}</b></p>}
        </>
      )}
      {saveError && <div className="wlt-error" role="alert">{saveError}</div>}
      <div className="wlt-modal-foot">
        <button type="button" className="btn" onClick={onClose}>{t("petroWallet.dialog.cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={saving || !canSave} onClick={save}>
          {saving ? t("petroWallet.dialog.saving") : k("save", { n: plan?.totals.codes ?? 0 })}
        </button>
      </div>
    </>
  );
}
