// PetroApp Wallet shell: loads the wallet once, holds the date range (in the URL, so
// every detail page and the back button keep it), shows the hero bar and the dialogs,
// and renders the page of the current route (summary or a detail page) in <Outlet>.
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, Outlet, useSearchParams } from "react-router-dom";
import { Ellipsis, Receipt, RefreshCw, Scale, Settings, SlidersHorizontal, Wrench } from "lucide-react";
import HeroPortal from "../components/HeroPortal";
import {
  PetroEntryDialog, PetroEntryHistoryDialog, PetroImportDialog, PetroRechargeEditDialog, PetroReconcileDialog, PetroThresholdDialog,
} from "../components/PetroWalletDialogs";
import { PetroServiceDialog } from "../components/PetroServiceDialog";
import { PetroSettlementDateDialog } from "../components/PetroSettlementDateDialog";
import { PetroSettlementSheetDialog } from "../components/PetroSettlementSheetDialog";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import { PETRO_WALLET_CHANGED, fmtDate, isNotInstalled, loadChecks, loadPetroWallet, petroWalletErrorMessage } from "../lib/petroWallet";
import { PRESETS, loadAddedHistory, loadEntries, loadEntryHistory, loadInvoices, loadProjectMapping, loadServices, loadSettlementDates, prepareInvoices, presetRange, walletRange } from "../lib/petroWalletData";
import { BASE } from "./petroWallet/shared";
import { resolverFor, withProjects } from "../lib/invoiceProject";
import "../wallet.css";

// The card codes seen on fuel invoices (GBE-CRD-xx), for the service invoice's card field.
const cardCodes = (all) => [...new Set((all || []).filter(i => i.cls === "card").map(i => i.card))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

// URL keys (the dashboard's own filter already uses from/to)
const P = "pw"; const F = "pwFrom"; const T = "pwTo";

export default function PetroAppWallet() {
  const { isAdmin, isFleetManager, can, session } = useAuth();
  const { t, lang } = useLang();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState(null);
  const [menu, setMenu] = useState(false);
  const canRead = isFleetManager || can("petroapp_wallet"), canEdit = can("petroapp_wallet", "edit");

  // Two steps: the wallet itself (balance, statement, entries) is quick and shows at once;
  // the PetroApp invoices (~4,500 rows, several seconds) follow.  Until they arrive `all`
  // is null (or the previous list, on a refresh) and the pages that need them wait.
  const load = useCallback(async () => {
    setLoading(true);
    // settlement dates set per deduction code (070): empty if they cannot be read yet
    const invoices = Promise.all([loadInvoices(), loadAddedHistory(), loadSettlementDates()]);
    // card / branch -> project (066, or 074's dated periods): { error } leaves only the fixed rules
    const mapping = loadProjectMapping();
    const [w, c, e, sv, h] = await Promise.all([loadPetroWallet(), loadChecks(), loadEntries(), loadServices(), loadEntryHistory()]);
    const err = w.error || c.error || e.error;
    if (err) { setLoading(false); setError(err); return; }
    setError(null);
    // service invoices (068): an empty list if they cannot be read, so the wallet still shows
    // edit history (069): empty if it cannot be read yet
    setData(d => ({ summary: w.summary, statement: w.statement, checks: c.data || [], entries: e.data || [], services: sv.data || [], servicesError: sv.error || null,
      history: h.data || [], all: d?.all ?? null, mapping: d?.mapping ?? null }));
    window.dispatchEvent(new Event(PETRO_WALLET_CHANGED)); // the bell re-checks the low-balance alert
    const [[inv, hist, sd], map] = await Promise.all([invoices, mapping]);
    setLoading(false);
    if (inv.error || hist.error) { setError(inv.error || hist.error); return; }
    setData(d => ({ ...d, all: prepareInvoices(inv.data, hist.data, sd.data), settlementDates: sd.data || [], mapping: map }));
  }, []);
  useEffect(() => { if (canRead) load(); }, [load, canRead]);
  // after a mapping is saved: only the mapping is read again
  const reloadMapping = useCallback(async () => { const map = await loadProjectMapping(); setData(d => (d ? { ...d, mapping: map } : d)); }, []);

  // Every invoice gets its project once, from the ONE shared rule (invoiceProject.js), so
  // Consumption, Cost, Accounting and every export agree.
  const resolver = useMemo(() => resolverFor(data?.mapping), [data?.mapping]);
  const all = useMemo(() => withProjects(data?.all ?? null, resolver), [data?.all, resolver]);

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  const s = data?.summary;
  const preset = PRESETS.includes(params.get(P)) ? params.get(P) : "cur-half";
  const customFrom = params.get(F); const customTo = params.get(T);
  const range = useMemo(() => {
    if (!s?.today) return null;
    const r = presetRange(preset, s.today, { from: customFrom, to: customTo });
    return s.has_opening ? walletRange(r, s.opening_date) : { ...r, cut: false };
  }, [s, preset, customFrom, customTo]);

  // A wallet path with the range kept; paths starting with "/" go elsewhere in the app.
  const link = useCallback((path = "") => {
    if (path.startsWith("/")) return path;
    const [p, q] = path.split("?");
    const sp = new URLSearchParams(q || "");
    for (const k of [P, F, T]) if (params.get(k)) sp.set(k, params.get(k));
    const qs = sp.toString();
    return `${BASE}${p ? `/${p}` : ""}${qs ? `?${qs}` : ""}`;
  }, [params]);

  function pickPreset(key) {
    const next = new URLSearchParams(params);
    if (key === "cur-half") next.delete(P); else next.set(P, key);
    if (key === "custom" && range) { next.set(F, range.from); next.set(T, range.to); }
    if (key !== "custom") { next.delete(F); next.delete(T); }
    setParams(next, { replace: true });
  }
  function setCustom(k, v) {
    if (!v) return;
    const next = new URLSearchParams(params);
    next.set(P, "custom"); next.set(k, v);
    setParams(next, { replace: true });
  }

  if (!canRead) return <Navigate to="/overview" replace />;

  const done = () => { setDialog(null); load(); };
  // kind: the entry type for "entry"; the entry itself for "editRecharge" / "entryHistory"
  const openDialog = (type, kind) => setDialog({ type, kind });
  const presetLabel = (k) => {
    const name = {
      "cur-half": t("petroWallet.pg.preset.curHalf"), "prev-half": t("petroWallet.pg.preset.prevHalf"), "cur-month": t("petroWallet.pg.preset.curMonth"),
      "prev-month": t("petroWallet.pg.preset.prevMonth"), custom: t("petroWallet.pg.preset.custom"),
    }[k];
    if (!s?.today || k === "custom") return name;
    const r = presetRange(k, s.today);
    return `${name} · ${fmtDate(r.from, lang)} – ${fmtDate(r.to, lang)}`;
  };

  const heroBar = s?.has_opening && range && (
    <HeroPortal className="pw-hero-bar">
      <label className="pw-period">
        <span>{t("petroWallet.ov.period.label")}</span>
        <select value={preset} onChange={e => pickPreset(e.target.value)}>
          {PRESETS.map(k => <option key={k} value={k}>{presetLabel(k)}</option>)}
        </select>
      </label>
      {preset === "custom" && (
        <div className="pw-range">
          <label><span>{t("petroWallet.ov.period.from")}</span>
            <input type="date" value={customFrom || range.from} max={s.today} onChange={e => setCustom(F, e.target.value)} /></label>
          <label><span>{t("petroWallet.ov.period.to")}</span>
            <input type="date" value={customTo || range.to} max={s.today} onChange={e => setCustom(T, e.target.value)} /></label>
        </div>
      )}
      <span className="pw-loaded"><Receipt size={14} /> {t("petroWallet.loadedTo", { date: fmtDate(s.invoices_loaded_to, lang) })}</span>
      <button type="button" className="pw-hero-icon" onClick={load} disabled={loading} aria-label={t("petroWallet.refresh")} title={t("petroWallet.refresh")}>
        <RefreshCw size={15} className={loading ? "pw-spin" : ""} />
      </button>
      <span className="pw-hero-spacer" />
      {canEdit && (
        <div className="pw-actions">
          <div className="pw-menu-wrap">
            <button type="button" className="pw-hero-btn icon" aria-haspopup="menu" aria-expanded={menu} aria-label={t("petroWallet.ov.more")} title={t("petroWallet.ov.more")}
              onClick={(e) => { e.stopPropagation(); setMenu(m => !m); }}><Ellipsis size={16} /></button>
            {menu && (
              <div className="pw-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => openDialog("service")}><Wrench size={15} /> {t("petroWallet.svc.add")}</button>
                <button type="button" role="menuitem" onClick={() => openDialog("entry", "adjustment")}><SlidersHorizontal size={15} /> {t("petroWallet.actions.adjustment")}</button>
                <button type="button" role="menuitem" onClick={() => openDialog("reconcile")}><Scale size={15} /> {t("petroWallet.actions.reconcile")}</button>
                <button type="button" role="menuitem" onClick={() => openDialog("threshold")}><Settings size={15} /> {t("petroWallet.actions.settings")}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </HeroPortal>
  );

  const dialogs = (
    <>
      {dialog?.type === "entry" && <PetroEntryDialog kind={dialog.kind} summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "import" && <PetroImportDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "reconcile" && <PetroReconcileDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "threshold" && <PetroThresholdDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "settlementDate" && <PetroSettlementDateDialog code={dialog.kind} all={data?.all || []} dates={data?.settlementDates || []} summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "settlementSheet" && <PetroSettlementSheetDialog mode={dialog.kind} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "editRecharge" && <PetroRechargeEditDialog entry={dialog.kind} summary={s} checks={data?.checks || []} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "entryHistory" && <PetroEntryHistoryDialog entry={dialog.kind} history={(data?.history || []).filter(h => h.entry_id === dialog.kind.id)} onClose={() => setDialog(null)} />}
      {dialog?.type === "service" && <PetroServiceDialog summary={s} entries={data?.entries || []} cards={cardCodes(data?.all)} onClose={() => setDialog(null)} onDone={done} />}
    </>
  );

  if (error) {
    const notInstalled = isNotInstalled(error);
    return (
      <div className="wlt pw">
        <div className="panel wlt-blank">
          <h3>{notInstalled ? t("petroWallet.notInstalledTitle") : t("petroWallet.errors.UNKNOWN")}</h3>
          <p>{notInstalled ? t("petroWallet.notInstalledBody") : petroWalletErrorMessage(t, error)}</p>
          <p><button type="button" className="btn" style={{ width: "auto", marginTop: "1rem" }} onClick={load}>{t("petroWallet.retry")}</button></p>
        </div>
      </div>
    );
  }
  if (!data) return <div className="wlt pw"><div className="panel wlt-empty">{t("petroWallet.loading")}</div></div>;

  if (!s.has_opening) {
    return (
      <div className="wlt pw">
        <div className="panel wlt-blank">
          <h3>{t("petroWallet.noOpeningTitle")}</h3>
          <p>{canEdit ? t("petroWallet.noOpeningAdmin") : t("petroWallet.noOpeningReader")}</p>
          {canEdit && (
            <p><button type="button" className="btn btn-primary" style={{ width: "auto", marginTop: "1rem" }}
              onClick={() => openDialog("entry", "opening_balance")}>{t("petroWallet.actions.opening")}</button></p>
          )}
        </div>
        {dialogs}
      </div>
    );
  }

  const ctx = { ...data, all, resolver, reloadMapping, range, preset, link, isAdmin, canEdit, openDialog, reload: load, loading, userEmail: session?.user?.email || "" };
  return (
    <div className="wlt pw">
      {heroBar}
      {range.cut && <p className="pw-cut-note">{t("petroWallet.pg.cutNote", { asked: fmtDate(range.asked, lang), opening: fmtDate(s.opening_date, lang) })}</p>}
      <Suspense fallback={<div className="panel wlt-empty">{t("petroWallet.loading")}</div>}><Outlet context={ctx} /></Suspense>
      {dialogs}
    </div>
  );
}
