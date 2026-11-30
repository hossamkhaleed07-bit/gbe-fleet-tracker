import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Navigate } from "react-router-dom";
import {
  BanknoteArrowUp, CalendarClock, ChevronDown, ChevronRight, CircleAlert, FileSpreadsheet, Flag, Gauge, Info, Plus, Receipt, RefreshCw,
  Scale, Settings, SlidersHorizontal, TriangleAlert, Wallet,
} from "lucide-react";
import HeroPortal from "../components/HeroPortal";
import { PetroEntryDialog, PetroImportDialog, PetroReconcileDialog, PetroThresholdDialog } from "../components/PetroWalletDialogs";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import {
  PETRO_WALLET_CHANGED, filterStatement, fmtMoney, isNotInstalled, loadChecks, loadDayInvoices, loadPetroWallet, petroWalletErrorMessage,
  statementTotals,
} from "../lib/petroWallet";
import "../wallet.css";

const SHOWN = 400;

export default function PetroAppWallet() {
  const { isAdmin, isFleetManager } = useAuth();
  const { t, lang } = useLang();
  const [data, setData] = useState(null);
  const [checks, setChecks] = useState([]);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState({}); // date -> invoices | "loading" | {error}
  const canRead = isAdmin || isFleetManager;

  const load = useCallback(async () => {
    setLoading(true);
    const [r, c] = await Promise.all([loadPetroWallet(), loadChecks()]);
    setLoading(false);
    if (r.error) { setError(r.error); return; }
    setError(null);
    setData(r);
    setChecks(c.data || []);
    setOpen({});
    window.dispatchEvent(new Event(PETRO_WALLET_CHANGED)); // the bell re-checks the low-balance alert
  }, []);
  useEffect(() => { if (canRead) load(); }, [load, canRead]);

  const rows = useMemo(() => (data ? filterStatement(data.statement, from, to) : []), [data, from, to]);
  const totals = useMemo(() => statementTotals(rows), [rows]);

  if (!canRead) return <Navigate to="/overview" replace />;

  const money = (v) => <><small>{t("fuel.amountPrefix")}</small>{fmtMoney(v)}</>;
  const day = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
  const dateTime = (v) => (v ? new Date(v).toLocaleString(lang === "ar" ? "ar-EG" : "en-US", { dateStyle: "medium", timeStyle: "short" }) : "");
  const done = () => { setDialog(null); load(); };

  const header = (
    <HeroPortal target="fx-hero-actions" className="content-header">
      <div>
        <div className="breadcrumb">{t("petroWallet.breadcrumb")} &gt; <b>{t("petroWallet.nav")}</b></div>
        <h1 className="page-title">{t("petroWallet.title")}</h1>
      </div>
    </HeroPortal>
  );

  if (error) {
    const notInstalled = isNotInstalled(error);
    return (
      <div className="wlt pw">
        {header}
        <div className="panel wlt-blank">
          <h3>{notInstalled ? t("petroWallet.notInstalledTitle") : t("petroWallet.errors.UNKNOWN")}</h3>
          <p>{notInstalled ? t("petroWallet.notInstalledBody") : petroWalletErrorMessage(t, error)}</p>
          <p><button type="button" className="btn" style={{ width: "auto", marginTop: "1rem" }} onClick={load}>{t("petroWallet.retry")}</button></p>
        </div>
      </div>
    );
  }
  if (!data) return <div className="wlt pw">{header}<div className="panel wlt-empty">{t("petroWallet.loading")}</div></div>;

  const s = data.summary;
  const dialogs = (
    <>
      {dialog?.type === "entry" && <PetroEntryDialog kind={dialog.kind} summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "import" && <PetroImportDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "reconcile" && <PetroReconcileDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "threshold" && <PetroThresholdDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
    </>
  );

  if (!s.has_opening) {
    return (
      <div className="wlt pw">
        {header}
        <div className="panel wlt-blank">
          <h3>{t("petroWallet.noOpeningTitle")}</h3>
          <p>{isAdmin ? t("petroWallet.noOpeningAdmin") : t("petroWallet.noOpeningReader")}</p>
          {isAdmin && (
            <p><button type="button" className="btn btn-primary" style={{ width: "auto", marginTop: "1rem" }}
              onClick={() => setDialog({ type: "entry", kind: "opening_balance" })}>{t("petroWallet.actions.opening")}</button></p>
          )}
        </div>
        {dialogs}
      </div>
    );
  }

  const daysLeft = s.days_left == null ? null : Number(s.days_left);
  const kpis = [
    { key: "opening", icon: <Flag size={19} />, tone: "blue", value: money(s.opening_balance), sub: t("petroWallet.kpi.openingOn", { date: day(s.opening_date) }) },
    { key: "recharged", icon: <BanknoteArrowUp size={19} />, tone: "green", value: money(s.recharged),
      sub: Number(s.adjustments) !== 0 ? t("petroWallet.kpi.adjustments", { amount: (Number(s.adjustments) > 0 ? "+" : "") + fmtMoney(s.adjustments) }) : "" },
    { key: "spent", icon: <Receipt size={19} />, tone: "orange", value: money(s.spent), sub: t("petroWallet.kpi.invoices", { n: s.invoice_count }) },
    { key: "balance", icon: <Wallet size={19} />, tone: s.is_low ? "red" : "purple", value: <span className={Number(s.balance) < 0 ? "neg" : ""}>{money(s.balance)}</span>,
      sub: t("petroWallet.kpi.balanceAsOf", { date: day(s.invoices_loaded_to) }) },
    { key: "avg", icon: <Gauge size={19} />, tone: "cyan", value: s.avg_daily_spend == null ? "—" : money(s.avg_daily_spend),
      sub: s.avg_window_from ? t("petroWallet.kpi.avgWindow", { from: day(s.avg_window_from), to: day(s.invoices_loaded_to), n: s.avg_window_days }) : t("petroWallet.kpi.noSpend") },
    { key: "daysLeft", icon: <CalendarClock size={19} />, tone: s.is_low ? "red" : "green",
      value: daysLeft == null ? "—" : t("petroWallet.kpi.days", { n: daysLeft.toLocaleString("en-US", { maximumFractionDigits: 1 }) }),
      sub: t("petroWallet.kpi.threshold", { n: s.low_days_threshold }) },
  ];

  async function toggleDay(date) {
    if (open[date]) { setOpen(o => { const n = { ...o }; delete n[date]; return n; }); return; }
    setOpen(o => ({ ...o, [date]: "loading" }));
    const { data: list, error: err } = await loadDayInvoices(date);
    setOpen(o => ({ ...o, [date]: err ? { error: err } : list }));
  }

  function describe(r) {
    switch (r.row_kind) {
      case "opening_balance": return <b>{t("petroWallet.kind.opening_balance")}</b>;
      case "recharge": return (
        <><b>{t("petroWallet.kind.recharge")}</b> · {r.request_number}
          {r.source === "excel" && <span className="badge info" style={{ marginInlineStart: "0.35rem" }}>{t("petroWallet.statement.fromExcel")}</span>}
          {(r.payment_reference || r.method) && <span className="wlt-recon-formula">{[r.method, r.payment_reference].filter(Boolean).join(" · ")}</span>}
        </>
      );
      case "adjustment": return <><b>{t("petroWallet.kind.adjustment")}</b><span className="wlt-recon-formula">{r.note}</span></>;
      case "invoices": return <b>{t("petroWallet.statement.invoicesOfDay", { n: r.invoice_count })}</b>;
      default: return r.row_kind;
    }
  }

  const last = s.last_check;
  const lastDiff = last ? Number(last.difference) : null;

  return (
    <div className="wlt pw">
      {header}

      <div className="wlt-toolbar">
        <span className="wlt-status open"><Info size={13} style={{ verticalAlign: "-2px" }} /> {t("petroWallet.loadedTo", { date: day(s.invoices_loaded_to) })}</span>
        <button type="button" className="btn" style={{ width: "auto" }} onClick={load} disabled={loading} aria-label={t("petroWallet.refresh")} title={t("petroWallet.refresh")}>
          <RefreshCw size={15} />
        </button>
        <span className="spacer" />
        {isAdmin && (
          <div className="wlt-actions">
            <button type="button" className="btn btn-primary" onClick={() => setDialog({ type: "entry", kind: "recharge" })}><Plus size={14} /> {t("petroWallet.actions.recharge")}</button>
            <button type="button" className="btn" onClick={() => setDialog({ type: "import" })}><FileSpreadsheet size={14} /> {t("petroWallet.actions.import")}</button>
            <button type="button" className="btn" onClick={() => setDialog({ type: "entry", kind: "adjustment" })}><SlidersHorizontal size={14} /> {t("petroWallet.actions.adjustment")}</button>
            <button type="button" className="btn" onClick={() => setDialog({ type: "reconcile" })}><Scale size={14} /> {t("petroWallet.actions.reconcile")}</button>
            <button type="button" className="btn" onClick={() => setDialog({ type: "threshold" })} aria-label={t("petroWallet.actions.settings")} title={t("petroWallet.actions.settings")}><Settings size={14} /></button>
          </div>
        )}
      </div>

      <div className="wlt-alerts">
        {s.is_low && (
          <div className="wlt-alert danger" role="alert"><CircleAlert size={16} />
            {Number(s.balance) <= 0 ? t("petroWallet.alerts.empty") : t("petroWallet.alerts.low", { n: daysLeft, threshold: s.low_days_threshold })}
          </div>
        )}
        {s.invoices_no_cost > 0 && <div className="wlt-alert warning"><TriangleAlert size={16} />{t("petroWallet.alerts.noCost", { n: s.invoices_no_cost })}</div>}
        {s.invoices_excluded > 0 && <div className="wlt-alert neutral"><Info size={16} />{t("petroWallet.alerts.excluded", { n: s.invoices_excluded })}</div>}
      </div>

      <div className="kpi-dot-grid">
        {kpis.map(k => (
          <div key={k.key} className="kpi-dot-card no-dot">
            <div className={"icon-wrap " + k.tone}>{k.icon}</div>
            <div className="label">{t(`petroWallet.kpi.${k.key}`)}</div>
            <div className="num">{k.value}</div>
            {k.sub && <div className="sub">{k.sub}</div>}
          </div>
        ))}
      </div>
      <p className="wlt-note">{t("petroWallet.formula")}</p>

      <div className="panel wlt-section">
        <div className="ov-block-head">
          <div><h3>{t("petroWallet.recon.title")}</h3><span className="ov-block-sub">{t("petroWallet.recon.sub")}</span></div>
        </div>
        {!checks.length ? (
          <div className="wlt-empty">{t("petroWallet.recon.none")}</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr>
                <th>{t("petroWallet.recon.colDate")}</th>
                <th className="num-cell">{t("petroWallet.recon.colApp")}</th>
                <th className="num-cell">{t("petroWallet.recon.colOurs")}</th>
                <th className="num-cell">{t("petroWallet.recon.colDiff")}</th>
                <th>{t("petroWallet.recon.colLoadedTo")}</th>
                <th>{t("petroWallet.recon.colNote")}</th>
                <th>{t("petroWallet.recon.colBy")}</th>
              </tr></thead>
              <tbody>
                {checks.map(c => {
                  const d = Number(c.difference);
                  return (
                    <tr key={c.id} className={"wlt-recon-row" + (d !== 0 ? " broken" : "")}>
                      <td>{day(c.checked_on)}</td>
                      <td className="num-cell">{fmtMoney(c.app_balance)}</td>
                      <td className="num-cell">{fmtMoney(c.system_balance)}</td>
                      <td className="num-cell">{d === 0
                        ? <span className="wlt-ok">{t("petroWallet.recon.match")}</span>
                        : <span className="wlt-bad">{d > 0 ? "+" : ""}{fmtMoney(d)}</span>}</td>
                      <td>{day(c.invoices_loaded_to)}</td>
                      <td className="reason">{c.note || ""}</td>
                      <td className="muted">{c.created_by_email || "—"}<span className="wlt-recon-formula">{dateTime(c.created_at)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {last && lastDiff !== 0 && <p className="wlt-note">{t("petroWallet.recon.diffHint")}</p>}
      </div>

      <div className="panel wlt-section">
        <div className="ov-block-head">
          <div><h3>{t("petroWallet.statement.title")}</h3><span className="ov-block-sub">{t("petroWallet.statement.sub")}</span></div>
        </div>
        <div className="wlt-toolbar" style={{ marginBottom: "0.6rem" }}>
          <label className="wlt-inline">{t("petroWallet.statement.from")} <input type="date" value={from} min={s.opening_date} onChange={e => setFrom(e.target.value)} /></label>
          <label className="wlt-inline">{t("petroWallet.statement.to")} <input type="date" value={to} min={s.opening_date} onChange={e => setTo(e.target.value)} /></label>
          {(from || to) && <button type="button" className="btn" style={{ width: "auto" }} onClick={() => { setFrom(""); setTo(""); }}>{t("petroWallet.statement.clear")}</button>}
          <span className="spacer" />
          <span className="muted">{t("petroWallet.statement.totals", { in: fmtMoney(totals.moneyIn), out: fmtMoney(totals.moneyOut) })}</span>
        </div>
        {!rows.length ? <div className="wlt-empty">{t("petroWallet.statement.empty")}</div> : (
          <div className="table-wrap">
            <table>
              <thead><tr>
                <th>{t("petroWallet.statement.colDate")}</th>
                <th>{t("petroWallet.statement.colDetails")}</th>
                <th className="num-cell">{t("petroWallet.statement.colIn")}</th>
                <th className="num-cell">{t("petroWallet.statement.colOut")}</th>
                <th className="num-cell">{t("petroWallet.statement.colBalance")}</th>
                <th>{t("petroWallet.statement.colBy")}</th>
              </tr></thead>
              <tbody>
                {rows.slice(0, SHOWN).map((r, i) => {
                  const isDay = r.row_kind === "invoices";
                  const detail = isDay ? open[r.row_date] : null;
                  return (
                    <Fragment key={r.entry_id || `d-${r.row_date}-${i}`}>
                      <tr className={r.row_kind === "adjustment" ? "flagged" : ""}>
                        <td>{day(r.row_date)}</td>
                        <td className="details">
                          {isDay ? (
                            <button type="button" className="pw-day-toggle" onClick={() => toggleDay(r.row_date)} aria-expanded={!!detail}>
                              {detail ? <ChevronDown size={14} /> : <ChevronRight size={14} className="pw-flip" />} {describe(r)}
                            </button>
                          ) : describe(r)}
                        </td>
                        <td className="num-cell">{Number(r.money_in) ? fmtMoney(r.money_in) : ""}</td>
                        <td className="num-cell">{Number(r.money_out) ? fmtMoney(r.money_out) : ""}</td>
                        <td className={"num-cell" + (Number(r.running_balance) < 0 ? " neg" : "")}><b>{fmtMoney(r.running_balance)}</b></td>
                        <td className="muted">{r.created_by_email || ""}</td>
                      </tr>
                      {detail && (
                        <tr className="pw-day-detail"><td colSpan={6}>
                          {detail === "loading" ? <div className="wlt-empty">{t("petroWallet.loading")}</div>
                            : detail.error ? <div className="wlt-error">{petroWalletErrorMessage(t, detail.error)}</div>
                            : (
                              <table>
                                <thead><tr>
                                  <th>{t("petroWallet.day.invoice")}</th><th>{t("petroWallet.day.fuel")}</th><th>{t("petroWallet.day.card")}</th>
                                  <th>{t("petroWallet.day.branch")}</th><th>{t("petroWallet.day.user")}</th><th className="num-cell">{t("petroWallet.day.cost")}</th>
                                </tr></thead>
                                <tbody>
                                  {detail.map(inv => (
                                    <tr key={inv.invoice_id} className={inv.excluded ? "pw-excluded" : ""}>
                                      <td>{inv.invoice_number || inv.internal_number || "—"}
                                        {inv.excluded && <span className="badge neutral" style={{ marginInlineStart: "0.35rem" }}>{t("petroWallet.day.excluded")}</span>}</td>
                                      <td>{inv.fuel_type || ""}</td><td>{inv.card_type || ""}</td><td>{inv.branch || ""}</td>
                                      <td>{inv.da_name || inv.user_name || ""}</td>
                                      <td className="num-cell">{inv.cost == null ? <span className="badge warn">{t("petroWallet.day.noCost")}</span> : fmtMoney(inv.cost)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > SHOWN && <p className="wlt-note">{t("petroWallet.statement.more", { n: SHOWN, total: rows.length })}</p>}
      </div>

      {dialogs}
    </div>
  );
}
