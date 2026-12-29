// DA Directory (072): the table the invoice trigger uses to fill DA Name (NID -> name).
//   - "Missing": NIDs on invoices whose DA Name is 'N/A', with an Add button;
//   - the directory, searchable, with Add / Edit (admins);
//   - Import Excel (NID, Name, Arabic Name) with a preview, and Export (admins);
//   - the latest changes (072's log).
// Admins edit, the fleet manager reads, a viewer has no access.  The Drivers page and its
// table are not touched.
import { useEffect, useMemo, useState } from "react";
import { Navigate } from "react-router-dom";
import { Download, Pencil, Plus, Search, Upload } from "lucide-react";
import HeroPortal from "../components/HeroPortal";
import { WalletModal } from "../components/WalletDialogs";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import { fmtDate, fmtMoney, riyadhToday } from "../lib/petroWallet";
import {
  buildDirectoryWorkbook, buildMissingWorkbook, daDirectoryError, directoryFileName, importNames, loadDirectory, loadHistory, loadMissingInvoices,
  loadRules, loadSupervisors, missingFileName, missingList, naInvoices, nidValid, normName, normNid, oddNids, parseDirectoryRows, PARTNER_FIELDS,
  partnerChanges, planDirectoryImport, refreshDirectoryCache, saveName,
} from "../lib/daDirectory";
import "../wallet.css";

const SHOW = 200;
const riyadhNow = () => `${new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ")} (Riyadh)`;
const useDd = () => { const { t, lang } = useLang(); return { t: (k, v) => t(`daDirectory.${k}`, v), lang }; };
const PARTNER_NAME = Object.fromEntries(PARTNER_FIELDS);
async function downloadWorkbook(wb, fileName) {
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function errorText(t, error) {
  const e = daDirectoryError(error);
  return e ? t(`errors.${e.key}`, { value: e.value }) : (error?.message || t("errors.UNKNOWN"));
}

export default function DaDirectory() {
  const { isFleetManager, can, session } = useAuth();
  const canEdit = can("da_directory", "edit");
  const { t, lang } = useDd();
  const { showToast } = useToast();
  const [data, setData] = useState({ loading: true, directory: [], missingInvoices: [], history: [], supervisors: {}, rules: { arabicRequired: false }, error: null });
  const [q, setQ] = useState("");
  const [dialog, setDialog] = useState(null);   // { type: "edit", mode, row } | { type: "import" }
  const [showOdd, setShowOdd] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    Promise.all([loadDirectory(), loadMissingInvoices(), loadHistory(), loadSupervisors(), loadRules()]).then(([d, m, h, sup, rules]) => {
      if (!live) return;
      setData({ loading: false, directory: d.data || [], missingInvoices: m.data || [], history: h.data || [], supervisors: sup.data || {}, rules,
        error: d.error || m.error || null });
      if (version > 0 && d.data) refreshDirectoryCache(d.data);   // after a save: new names everywhere
    });
    return () => { live = false; };
  }, [version]);

  const missing = useMemo(() => missingList(data.missingInvoices, data.directory), [data.missingInvoices, data.directory]);
  const odd = useMemo(() => oddNids(data.directory), [data.directory]);
  const lastChange = useMemo(() => {
    const m = new Map();
    for (const h of data.history) if (!m.has(h.national_id)) m.set(h.national_id, h);
    return m;
  }, [data.history]);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return data.directory;
    return data.directory.filter(d => String(d.national_id).includes(s) || String(d.english_name || "").toLowerCase().includes(s) || String(d.arabic_name || "").includes(q.trim()));
  }, [data.directory, q]);

  if (!isFleetManager && !can("da_directory")) return <Navigate to="/overview" replace />;
  const day = (d) => (d ? fmtDate(String(d).slice(0, 10), lang) : "—");
  const done = (message) => { setDialog(null); if (message) showToast(message); setVersion(v => v + 1); };
  const missingTotals = { invoices: missing.reduce((n, m) => n + m.invoices, 0), amount: missing.reduce((n, m) => n + Math.round(m.total * 1000), 0) / 1000 };

  async function exportXlsx() {
    const ExcelJS = (await import("exceljs")).default;
    await downloadWorkbook(buildDirectoryWorkbook(ExcelJS, data.directory, missing, { at: riyadhNow(), by: session?.user?.email || "" }), directoryFileName(riyadhToday()));
  }
  async function exportMissing() {
    const ExcelJS = (await import("exceljs")).default;
    await downloadWorkbook(buildMissingWorkbook(ExcelJS, missing, data.supervisors), missingFileName(riyadhToday()));
  }

  return (
    <div className="wlt pw dd">
      <HeroPortal target="fx-hero-actions" className="content-header">
        <div>
          <div className="breadcrumb">{t("breadcrumb")} &gt; <b>{t("nav")}</b></div>
          <h1 className="page-title">{t("title")}</h1>
        </div>
      </HeroPortal>
      <p className="wlt-help">{t("sub")}{!canEdit && <> {t("readOnly")}</>}</p>
      {data.loading ? <div className="panel wlt-empty">{t("loading")}</div> : data.error ? <div className="wlt-error" role="alert">{errorText(t, data.error)}</div> : (
        <>
          <section className="pw-card">
            <header className="pw-card-head"><div>
              <h3>{t("missing.title")}</h3>
              <p>{missing.length ? t("missing.sub", { n: missing.length, invoices: missingTotals.invoices, amount: fmtMoney(missingTotals.amount) }) : t("missing.none")}</p>
            </div>
            {canEdit && missing.length > 0 && (
              <div className="pw-head-actions">
                <button type="button" className="btn" title={t("missing.exportHelp")} onClick={exportMissing}><Download size={15} /> {t("missing.export")}</button>
              </div>
            )}
            </header>
            {missing.length > 0 && (
              <div className="pw-table-wrap dd-missing">
                <table className="pw-table">
                  <thead><tr>
                    <th>{t("missing.nid")}</th><th className="num-cell">{t("missing.invoices")}</th><th className="num-cell">{t("missing.amount")}</th>
                    <th className="num-cell">{t("missing.open")}</th><th>{t("missing.cards")}</th><th>{t("missing.sources")}</th><th>{t("missing.last")}</th>
                    {canEdit && <th />}
                  </tr></thead>
                  <tbody>
                    {missing.map(m => (
                      <tr key={m.nid}>
                        <td dir="ltr"><span className="pw-code">{m.nid}</span>
                          {!m.valid && <div><span className="pw-pill pw-pill-sm bad">{t("missing.invalid")}</span></div>}
                          {m.inDirectory && <div><span className="pw-pill pw-pill-sm warn">{t("missing.inDirectory")}</span></div>}</td>
                        <td className="num-cell">{m.invoices}</td>
                        <td className="num-cell">{fmtMoney(m.total)}</td>
                        <td className="num-cell">{m.open.invoices ? `${m.open.invoices} · ${fmtMoney(m.open.total)}` : "—"}</td>
                        <td dir="ltr">{m.cards.slice(0, 3).join(", ")}{m.cards.length > 3 ? ` +${m.cards.length - 3}` : ""}</td>
                        <td dir="ltr">{m.sources.join(", ")}</td>
                        <td className="pw-nowrap">{day(m.last)}</td>
                        {canEdit && <td>{m.valid && !m.inDirectory && (
                          <button type="button" className="btn" onClick={() => setDialog({ type: "edit", mode: "add", row: { national_id: m.nid } })}><Plus size={14} /> {t("missing.add")}</button>
                        )}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("list.title")}</h3><p>{t("list.sub", { n: data.directory.length })}</p></div>
              {canEdit && (
                <div className="pw-head-actions">
                  <button type="button" className="btn" onClick={() => setDialog({ type: "edit", mode: "add", row: null })}><Plus size={15} /> {t("list.add")}</button>
                  <button type="button" className="btn" onClick={() => setDialog({ type: "import" })}><Upload size={15} /> {t("list.import")}</button>
                  <button type="button" className="btn" onClick={exportXlsx}><Download size={15} /> {t("list.export")}</button>
                </div>
              )}
            </header>
            <label className="dd-search"><Search size={15} />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("list.search")} /></label>
            {filtered.length === 0 ? <p className="wlt-help">{t("list.noMatch")}</p> : (
              <div className="pw-table-wrap dd-list">
                <table className="pw-table">
                  <thead><tr>
                    <th>{t("list.nid")}</th><th>{t("list.english")}</th><th>{t("list.arabic")}</th><th>{t("list.added")}</th><th>{t("list.lastChange")}</th>
                    {canEdit && <th />}
                  </tr></thead>
                  <tbody>
                    {filtered.slice(0, SHOW).map(d => {
                      const h = lastChange.get(d.national_id);
                      return (
                        <tr key={d.national_id}>
                          <td dir="ltr"><span className="pw-code">{d.national_id}</span></td>
                          <td dir="ltr">{d.english_name}</td>
                          <td dir="rtl">{d.arabic_name || "—"}</td>
                          <td className="pw-nowrap">{day(d.created_at)}</td>
                          <td className="pw-nowrap">{h ? <>{day(h.changed_at)} <span className="muted">· {h.changed_by_email}</span></> : "—"}</td>
                          {canEdit && <td><button type="button" className="pw-icon-btn" title={t("list.edit")} aria-label={`${t("list.edit")} ${d.national_id}`}
                            onClick={() => setDialog({ type: "edit", mode: "edit", row: d })}><Pencil size={14} /></button></td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {filtered.length > SHOW && <p className="wlt-help">{t("list.shown", { shown: SHOW, n: filtered.length })}</p>}
            {odd.length > 0 && (
              <details className="dd-odd" open={showOdd} onToggle={(e) => setShowOdd(e.currentTarget.open)}>
                <summary>{t("list.odd", { n: odd.length })}</summary>
                <ul>{odd.map(o => (
                  <li key={o.national_id}><span dir="ltr"><span className="pw-code">{o.shown}</span> · {o.english_name}</span>
                    {o.clean && (o.cleanExists ? <span className="muted"> · {t("list.cleanExists", { nid: o.clean })}</span> : canEdit && (
                      <> <button type="button" className="btn dd-clean" onClick={() => setDialog({ type: "edit", mode: "add", row: { ...o, national_id: o.clean, fromOdd: o.shown } })}>
                        <Plus size={13} /> {t("list.addClean", { nid: o.clean })}</button></>
                    ))}
                  </li>
                ))}</ul>
              </details>
            )}
          </section>

          <section className="pw-card">
            <header className="pw-card-head"><div><h3>{t("history.title")}</h3></div></header>
            {data.history.length === 0 ? <p className="wlt-help">{t("history.none")}</p> : (
              <div className="pw-table-wrap dd-history">
                <table className="pw-table">
                  <thead><tr><th>{t("history.when")}</th><th>{t("history.who")}</th><th>{t("list.nid")}</th><th>{t("history.what")}</th><th className="num-cell">{t("history.invoices")}</th></tr></thead>
                  <tbody>
                    {data.history.slice(0, 50).map(h => (
                      <tr key={h.id}>
                        <td className="pw-nowrap">{day(h.changed_at)}</td>
                        <td>{h.changed_by_email}</td>
                        <td dir="ltr"><span className="pw-code">{h.national_id}</span></td>
                        <td>{PARTNER_NAME[h.field] ? t("history.partner", { name: PARTNER_NAME[h.field] }) : t(`history.${h.field}`)} {t(`history.${h.change}`)}: {h.old_value ? <><s>{h.old_value}</s> → </> : null}<b>{h.new_value}</b>
                          {h.source === "import" && <span className="muted"> · {t("history.import", { file: h.file_name || "Excel" })}</span>}</td>
                        <td className="num-cell">{h.field === "english_name" ? h.invoices_updated : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {dialog?.type === "edit" && <EditDialog mode={dialog.mode} row={dialog.row} directory={data.directory} missing={missing} rules={data.rules} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "import" && <ImportDialog directory={data.directory} rules={data.rules} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}

function EditDialog({ mode, row, directory, missing, rules, onClose, onDone }) {
  const { t } = useDd();
  const [f, setF] = useState({ nid: row?.national_id || "", english: row?.english_name || "", arabic: row?.arabic_name || "",
    ...Object.fromEntries(PARTNER_FIELDS.map(([k]) => [k, row?.[k] || ""])) });
  const arabicRequired = mode === "add" && rules?.arabicRequired;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.value }));
  const nid = normNid(f.nid);
  const existing = mode === "add" ? directory.find(d => normNid(d.national_id) === nid) : null;
  const nidProblem = mode === "add" && nid ? (!nidValid(nid) ? t("dialog.nidInvalid") : existing ? t("dialog.nidExists", { name: existing.english_name }) : "") : "";
  const partner = partnerChanges(f, row, mode);
  const changed = mode === "add" || normName(f.english) !== normName(row.english_name) || (normName(f.arabic) && normName(f.arabic) !== normName(row.arabic_name)) || !!partner;
  const canSave = nid && !nidProblem && normName(f.english) && normName(f.english) !== "N/A" && (!arabicRequired || normName(f.arabic)) && changed;
  const toName = naInvoices(missing, nid);

  async function submit(e) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true); setError("");
    const { data, error: err } = await saveName(nid, f.english, f.arabic, mode, partner);
    setSaving(false);
    if (err) { setError(errorText(t, err)); return; }
    onDone(t("dialog.saved", { n: data?.invoices_updated ?? 0 }));
  }

  return (
    <WalletModal title={t(mode === "add" ? "dialog.addTitle" : "dialog.editTitle")} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        {row?.fromOdd && <div className="wlt-warn" role="status">{t("dialog.cleanFrom", { shown: row.fromOdd })}</div>}
        <label className="wlt-field"><span>{t("dialog.nid")}</span>
          <input value={f.nid} onChange={set("nid")} dir="ltr" inputMode="numeric" maxLength={14} readOnly={mode === "edit" || !!row?.national_id} required autoFocus={mode === "add" && !row} /></label>
        {mode === "edit" && <p className="wlt-help">{t("dialog.nidLocked")}</p>}
        {nidProblem && <div className="wlt-warn" role="status">{nidProblem}</div>}
        <label className="wlt-field"><span>{t("dialog.english")}</span>
          <input value={f.english} onChange={set("english")} dir="ltr" required autoFocus={mode === "edit" || !!row} /></label>
        <label className="wlt-field"><span>{t(arabicRequired ? "dialog.arabicRequired" : "dialog.arabic")}</span>
          <input value={f.arabic} onChange={set("arabic")} dir="rtl" required={arabicRequired} /></label>
        {arabicRequired && !normName(f.arabic) && <p className="wlt-help">{t("dialog.arabicMissing")}</p>}
        <details className="dd-partners" open={PARTNER_FIELDS.some(([k]) => f[k])}>
          <summary>{t("dialog.partners")}</summary>
          <div className="dd-partner-grid">
            {PARTNER_FIELDS.map(([k, label]) => (
              <label key={k} className="wlt-field"><span>{t("history.partner", { name: label })}</span>
                <input value={f[k]} onChange={set(k)} dir="ltr" /></label>
            ))}
          </div>
        </details>
        {mode === "add" && nid && !nidProblem && toName > 0 && <p className="wlt-help"><b>{t("dialog.willName", { n: toName })}</b></p>}
        {mode === "edit" && normName(f.english) !== normName(row.english_name) && <p className="wlt-help"><b>{t("dialog.willRename")}</b></p>}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("dialog.cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !canSave}>{saving ? t("dialog.saving") : t("dialog.save")}</button>
        </div>
      </form>
    </WalletModal>
  );
}

function ImportDialog({ directory, rules, onClose, onDone }) {
  const { t } = useDd();
  const [st, setSt] = useState({ reading: false, error: "", name: "", plan: null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function pick(e) {
    const file = e.target.files?.[0];
    setError("");
    if (!file) { setSt({ reading: false, error: "", name: "", plan: null }); return; }
    setSt({ reading: true, error: "", name: file.name, plan: null });
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(await file.arrayBuffer()); } catch { setSt({ reading: false, error: t("import.notWorkbook"), name: file.name, plan: null }); return; }
    const ws = wb.worksheets[0];
    const rows = [];
    ws?.eachRow({ includeEmpty: true }, (row, n) => { rows[n - 1] = Array.isArray(row.values) ? row.values.slice(1) : []; });
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    const parsed = parseDirectoryRows(rows);
    if (parsed.error) { setSt({ reading: false, error: t(`import.${parsed.error}`), name: file.name, plan: null }); return; }
    setSt({ reading: false, error: "", name: file.name, plan: planDirectoryImport(parsed.rows, directory, { arabicRequired: rules?.arabicRequired }) });
  }

  const plan = st.plan;
  async function save() {
    if (!plan?.send.length) return;
    setSaving(true); setError("");
    const { data, error: err } = await importNames(plan.send, st.name);
    setSaving(false);
    if (err) { setError(errorText(t, err)); return; }
    onDone(t("import.saved", { added: data?.added ?? 0, changed: data?.changed ?? 0, invoices: data?.invoices_updated ?? 0 }));
  }

  const ORDER = ["invalid", "new", "changed", "same", "skipped"];
  const shown = plan ? [...plan.rows].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.row - b.row) : [];
  return (
    <WalletModal title={t("import.title")} onClose={onClose} wide>
      <div className="wlt-modal-body">
        <p className="wlt-help">{t("import.help")}</p>
        {rules?.arabicRequired && <div className="wlt-warn" role="status">{t("import.arabicRule")}</div>}
        <label className="wlt-field"><span>{t("import.file")}</span>
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={pick} /></label>
        {st.reading && <p className="wlt-help">{t("import.reading")}</p>}
        {st.error && <div className="wlt-error" role="alert">{st.error}</div>}
        {plan && (
          <>
            <p className="wlt-help"><b>{t("import.counts", plan.counts)}</b></p>
            <div className="pw-table-wrap pw-settle-preview">
              <table className="pw-table">
                <thead><tr><th>{t("import.row")}</th><th>{t("list.nid")}</th><th>{t("list.english")}</th><th>{t("list.arabic")}</th><th>{t("import.status")}</th></tr></thead>
                <tbody>
                  {shown.map(r => (
                    <tr key={`${r.row}-${r.nid}`} className={r.status === "invalid" ? "pw-row-bad" : undefined}>
                      <td>{r.row}</td>
                      <td dir="ltr"><span className="pw-code">{r.nid || "—"}</span></td>
                      <td dir="ltr">{r.english || "—"}{r.status === "changed" && r.old?.english !== r.english && <div className="muted">{t("import.was", { name: r.old.english })}</div>}</td>
                      <td dir="rtl">{r.arabic || "—"}</td>
                      <td><span className={`pw-pill pw-pill-sm${r.status === "invalid" ? " bad" : r.status === "same" || r.status === "skipped" ? "" : " ok"}`}>
                        {r.status === "invalid" ? t(`import.why.${r.reason}`) : t(`import.st.${r.status}`)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {plan.counts.invalid > 0 && <div className="wlt-warn" role="status">{t("import.invalidNote")}</div>}
            {!plan.send.length && <p className="wlt-help">{t("import.nothing")}</p>}
          </>
        )}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("dialog.cancel")}</button>
          <button type="button" className="btn btn-primary" disabled={saving || !plan?.send.length} onClick={save}>
            {saving ? t("dialog.saving") : t("import.save", { n: plan?.send.length ?? 0 })}</button>
        </div>
      </div>
    </WalletModal>
  );
}
