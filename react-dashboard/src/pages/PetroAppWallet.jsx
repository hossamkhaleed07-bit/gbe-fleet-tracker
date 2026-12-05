import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import {
  AlarmClock, Building2, ChevronDown, ChevronRight, CircleCheck, CircleHelp, Download, Ellipsis, FileSpreadsheet, Hash, Hourglass, IdCard,
  Gauge, MapPinOff, Plus, Receipt, RefreshCw, Route, Scale, Settings, SlidersHorizontal, TriangleAlert, Users, Wallet,
} from "lucide-react";
import HeroPortal from "../components/HeroPortal";
import PetroBalanceChart from "../components/PetroBalanceChart";
import { PetroBranchMapDialog, PetroEntryDialog, PetroImportDialog, PetroReconcileDialog, PetroThresholdDialog } from "../components/PetroWalletDialogs";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import {
  PETRO_WALLET_CHANGED, SETTLEMENT_STATUSES, balanceSeries, clampRange, comparePeriods, downloadXlsx, fmtDate, fmtDayMonth, fmtMoney, fmtMonth,
  fmtPct, fmtWhole, isNotInstalled, loadChecks, loadCostSplit, loadDayInvoices, loadOutstandingInvoices, loadPetroWallet, monthParts, outstandingView,
  periodOf, periodSummary, petroWalletErrorMessage, sortPeople, walletPeriods,
} from "../lib/petroWallet";
import "../wallet.css";

const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const minDate = (a, b) => (!a ? b : !b ? a : a < b ? a : b);

export default function PetroAppWallet() {
  const { isAdmin, isFleetManager } = useAuth();
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [checks, setChecks] = useState([]);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState(null);
  const [tab, setTab] = useState("overview");
  const [periodKey, setPeriodKey] = useState(null);
  const [custom, setCustom] = useState(null); // { from, to } when periodKey === "custom"
  const [cmpKind, setCmpKind] = useState("half");
  const [split, setSplit] = useState(null);
  const [splitError, setSplitError] = useState(null);
  const [splitTick, setSplitTick] = useState(0); // bumped after the branch mapping changes
  const [peopleFilter, setPeopleFilter] = useState("all");
  const [outUse, setOutUse] = useState(null); // outstanding advances: one use type, or null = all
  const [exporting, setExporting] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState({}); // statement: date -> invoices | "loading" | {error}
  const [menu, setMenu] = useState(false);
  const peopleRef = useRef(null);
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

  const s = data?.summary;
  const periods = useMemo(() => (s?.has_opening ? walletPeriods(s.opening_date, s.today) : []), [s]);
  const preset = periods.find(p => p.key === periodKey) || periods.find(p => p.key === periodOf(s?.invoices_loaded_to || s?.today || "")) || periods[0];
  // the selected range: a preset period, or a custom from–to kept between the opening date and today
  const period = periodKey === "custom" && custom && s?.has_opening
    ? { key: "custom", kind: "custom", ...clampRange(custom.from, custom.to, s.opening_date, s.today) }
    : preset;

  useEffect(() => {
    if (!period) return undefined;
    let stale = false;
    loadCostSplit(period.from, period.to).then(r => {
      if (stale) return;
      setSplit(r.error ? null : r.data);
      setSplitError(r.error || null);
    });
    return () => { stale = true; };
  }, [period?.from, period?.to, data, splitTick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  if (!canRead) return <Navigate to="/overview" replace />;

  const sar = (v) => <><span className="pw-num">{fmtWhole(v)}</span></>;
  const day = (v) => fmtDate(v, lang);
  const dateTime = (v) => (v ? `${fmtDate(v, lang)} · ${new Date(v).toLocaleTimeString(lang === "ar" ? "ar-u-nu-latn" : "en-GB", { hour: "2-digit", minute: "2-digit" })}` : "");
  const done = () => { setDialog(null); load(); };

  const periodLabel = (p) => (p.kind === "month"
    ? t("petroWallet.ov.period.month", { month: fmtMonth(p.y, p.m, lang) })
    : p.from.slice(0, 4) === p.to.slice(0, 4)
      ? t("petroWallet.ov.period.half", { from: fmtDayMonth(p.from, lang), to: fmtDate(p.to, lang) })
      : t("petroWallet.ov.period.half", { from: fmtDate(p.from, lang), to: fmtDate(p.to, lang) }));

  function pickPeriod(key) {
    if (key === "custom" && !custom) setCustom({ from: period.from, to: period.to });
    setPeriodKey(key);
  }

  const heroBar = s?.has_opening && period && (
    <HeroPortal className="pw-hero-bar">
      <label className="pw-period">
        <span>{t("petroWallet.ov.period.label")}</span>
        <select value={period.key} onChange={e => pickPeriod(e.target.value)}>
          <optgroup label={t("petroWallet.ov.period.halves")}>
            {periods.filter(p => p.kind === "half").map(p => <option key={p.key} value={p.key}>{periodLabel(p)}</option>)}
          </optgroup>
          <optgroup label={t("petroWallet.ov.period.months")}>
            {periods.filter(p => p.kind === "month").map(p => <option key={p.key} value={p.key}>{periodLabel(p)}</option>)}
          </optgroup>
          <option value="custom">{t("petroWallet.ov.period.custom")}</option>
        </select>
      </label>
      {period.kind === "custom" && (
        <div className="pw-range">
          <label><span>{t("petroWallet.ov.period.from")}</span>
            <input type="date" value={period.from} min={s.opening_date} max={s.today} onChange={e => e.target.value && setCustom(c => ({ ...c, from: e.target.value }))} /></label>
          <label><span>{t("petroWallet.ov.period.to")}</span>
            <input type="date" value={period.to} min={s.opening_date} max={s.today} onChange={e => e.target.value && setCustom(c => ({ ...c, to: e.target.value }))} /></label>
        </div>
      )}
      <span className="pw-loaded"><Receipt size={14} /> {t("petroWallet.loadedTo", { date: day(s.invoices_loaded_to) })}</span>
      <button type="button" className="pw-hero-icon" onClick={load} disabled={loading} aria-label={t("petroWallet.refresh")} title={t("petroWallet.refresh")}>
        <RefreshCw size={15} className={loading ? "pw-spin" : ""} />
      </button>
      <span className="pw-hero-spacer" />
      {/* Fuel & Invoice pages hide the hero's top bar on desktop, so the buttons live here */}
      {isAdmin && (
        <div className="pw-actions">
          <button type="button" className="pw-hero-btn primary" onClick={() => setDialog({ type: "entry", kind: "recharge" })}><Plus size={15} /> {t("petroWallet.actions.recharge")}</button>
          <button type="button" className="pw-hero-btn" onClick={() => setDialog({ type: "import" })}><FileSpreadsheet size={15} /> {t("petroWallet.actions.import")}</button>
          <div className="pw-menu-wrap">
            <button type="button" className="pw-hero-btn icon" aria-haspopup="menu" aria-expanded={menu} aria-label={t("petroWallet.ov.more")} title={t("petroWallet.ov.more")}
              onClick={(e) => { e.stopPropagation(); setMenu(m => !m); }}><Ellipsis size={16} /></button>
            {menu && (
              <div className="pw-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => setDialog({ type: "entry", kind: "adjustment" })}><SlidersHorizontal size={15} /> {t("petroWallet.actions.adjustment")}</button>
                <button type="button" role="menuitem" onClick={() => setDialog({ type: "reconcile" })}><Scale size={15} /> {t("petroWallet.actions.reconcile")}</button>
                <button type="button" role="menuitem" onClick={() => setDialog({ type: "map" })}><Route size={15} /> {t("petroWallet.ov.map.title")}</button>
                <button type="button" role="menuitem" onClick={() => setDialog({ type: "threshold" })}><Settings size={15} /> {t("petroWallet.actions.settings")}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </HeroPortal>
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

  const dialogs = (
    <>
      {dialog?.type === "entry" && <PetroEntryDialog kind={dialog.kind} summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "import" && <PetroImportDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "reconcile" && <PetroReconcileDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "threshold" && <PetroThresholdDialog summary={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.type === "map" && <PetroBranchMapDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); setSplitTick(n => n + 1); }} />}
    </>
  );

  if (!s.has_opening) {
    return (
      <div className="wlt pw">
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

  // ------------------------------------------------------------------ overview numbers
  const daysLeft = s.days_left == null ? null : Number(s.days_left);
  const threshold = Number(s.low_days_threshold);
  const balanceTone = Number(s.balance) <= 0 || s.is_low ? "bad" : daysLeft != null && daysLeft < threshold * 2 ? "warn" : "ok";
  const tot = split?.totals;
  const periodEnd = minDate(period.to, s.invoices_loaded_to || period.to);
  const series = balanceSeries(data.statement, period.from, periodEnd);
  const thresholdAmount = s.avg_daily_spend == null ? null : Number(s.avg_daily_spend) * threshold;

  // the selected range's own numbers; the "current balance" card never follows the filter
  const ps = periodSummary(data.statement, period.from, period.to, s.invoices_loaded_to);
  const startsAtOpening = period.from <= s.opening_date;
  const compare = comparePeriods(data.statement, periods, cmpKind, 4, s.invoices_loaded_to);
  const kpis = [
    {
      key: "avg", icon: <Gauge size={18} />, tone: "blue", value: ps.avg,
      lines: [<span key="a" className="muted">{t("petroWallet.ov.kpi.avgSub", { n: ps.days, invoices: ps.invoices.toLocaleString("en-US") })}</span>],
    },
    {
      key: "company", icon: <Building2 size={18} />, tone: "green", value: tot?.company,
      lines: tot ? [<span key="a" className="muted">{t("petroWallet.ov.kpi.companySub", { pct: fmtPct(tot.company, tot.spent) })}</span>] : [],
    },
    {
      key: "advances", icon: <Users size={18} />, tone: "orange", value: tot?.advances,
      lines: tot ? [tot.outstanding > 0
        ? <span key="a" className="pw-flag bad">{t("petroWallet.ov.kpi.advancesRemaining", { amount: fmtWhole(tot.outstanding) })}</span>
        : <span key="a" className="pw-flag ok">{t("petroWallet.ov.kpi.advancesSettled")}</span>] : [],
    },
  ];

  // ------------------------------------------------------------------ needs your attention
  const a = split?.attention;
  const last = s.last_check;
  const lastDiff = last ? Number(last.difference) : 0;
  const toInvoices = { label: t("petroWallet.ov.attention.openInvoices"), onClick: () => navigate("/fuel-invoice/invoices") };
  const issues = [];
  if (last && lastDiff !== 0) {
    issues.push({ key: "recon", tone: "bad", icon: <Scale size={18} />,
      title: t("petroWallet.ov.attention.reconTitle", { amount: fmtMoney(Math.abs(lastDiff)) }),
      detail: t("petroWallet.ov.attention.reconDetail", { date: day(last.checked_on), app: fmtMoney(last.app_balance), ours: fmtMoney(last.system_balance) }),
      action: isAdmin ? { label: t("petroWallet.ov.attention.reconAction"), onClick: () => setDialog({ type: "reconcile" }) }
        : { label: t("petroWallet.ov.attention.reconView"), onClick: () => setTab("checks") } });
  }
  if (a?.waiting_by_card?.length) {
    issues.push({ key: "waiting", tone: "warn", icon: <Hourglass size={18} />,
      title: t("petroWallet.ov.attention.waitingTitle", { n: a.waiting_by_card.reduce((n, c) => n + c.count, 0) }),
      detail: a.waiting_by_card.map(c => <><span className="pw-code" dir="ltr">{c.card}</span> {t("petroWallet.ov.attention.waitingCard", { n: c.count, days: c.oldest_days })}</>),
      action: toInvoices });
  }
  if (a?.overdue?.count) {
    issues.push({ key: "overdue", tone: "bad", icon: <AlarmClock size={18} />,
      title: t("petroWallet.ov.attention.overdueTitle", { amount: fmtWhole(a.overdue.sar), n: a.overdue.people }),
      detail: t("petroWallet.ov.attention.overdueDetail", { count: a.overdue.count, date: day(a.period_start), days: a.overdue.oldest_days }),
      action: { label: t("petroWallet.ov.attention.overdueAction"), onClick: () => { setPeopleFilter("overdue"); peopleRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); } } });
  }
  if (a?.unmapped?.length) {
    issues.push({ key: "unmapped", tone: "warn", icon: <MapPinOff size={18} />,
      title: t("petroWallet.ov.attention.unmappedTitle", { n: a.unmapped.length }),
      detail: a.unmapped.map(u => <><span className="pw-code" dir="ltr">{u.branch || t("petroWallet.ov.attention.unmappedEmpty")}</span> {t("petroWallet.ov.attention.unmappedBranch", { n: u.count })}</>),
      action: isAdmin ? { label: t("petroWallet.ov.attention.unmappedAction"), onClick: () => setDialog({ type: "map" }) } : null });
  }
  if (a?.added_no_code?.count) {
    issues.push({ key: "nocode", tone: "warn", icon: <Hash size={18} />,
      title: t("petroWallet.ov.attention.noCodeTitle", { n: a.added_no_code.count }),
      detail: t("petroWallet.ov.attention.noCodeDetail", { amount: fmtMoney(a.added_no_code.sar) }), action: toInvoices });
  }
  if (a?.code_not_added?.count) {
    issues.push({ key: "codenotadded", tone: "warn", icon: <Hash size={18} />,
      title: t("petroWallet.ov.attention.codeNotAddedTitle", { n: a.code_not_added.count }),
      detail: t("petroWallet.ov.attention.codeNotAddedDetail", { amount: fmtMoney(a.code_not_added.sar) }), action: toInvoices });
  }
  if (a?.processing_no_nid?.count) {
    issues.push({ key: "nonid", tone: "warn", icon: <IdCard size={18} />,
      title: t("petroWallet.ov.attention.noNidTitle", { n: a.processing_no_nid.count }),
      detail: t("petroWallet.ov.attention.noNidDetail", { amount: fmtMoney(a.processing_no_nid.sar) }), action: toInvoices });
  }
  if (a?.unclassified?.count) {
    issues.push({ key: "unclass", tone: "warn", icon: <CircleHelp size={18} />,
      title: t("petroWallet.ov.attention.unclassTitle", { n: a.unclassified.count }),
      detail: t("petroWallet.ov.attention.unclassDetail", { amount: fmtMoney(a.unclassified.sar) }), action: toInvoices });
  }
  if (s.invoices_no_cost > 0) {
    issues.push({ key: "nocost", tone: "warn", icon: <TriangleAlert size={18} />, title: t("petroWallet.alerts.noCost", { n: s.invoices_no_cost }), detail: "", action: toInvoices });
  }

  // ------------------------------------------------------------------ tables
  const projects = split?.projects || [];
  const projTotals = projects.reduce((acc, p) => ({ total: acc.total + p.total, company: acc.company + p.company, advances: acc.advances + p.advances, unclassified: acc.unclassified + p.unclassified }),
    { total: 0, company: 0, advances: 0, unclassified: 0 });
  const people = sortPeople(split?.people);
  const counts = Object.fromEntries(SETTLEMENT_STATUSES.map(k => [k, people.filter(p => p.status === k).length]));
  const shownPeople = peopleFilter === "all" ? people : people.filter(p => p.status === peopleFilter);
  // a name from the DA directory; an NID with no name there; or no NID (the card's supervisor)
  const nameOf = (name, nidLast4) => (name || (nidLast4 ? t("petroWallet.ov.people.notInDirectory") : t("petroWallet.ov.people.cardOnly")));
  const personName = (p) => nameOf(p.name, p.nid_last4);

  // outstanding advances, any date: by month, one use type or all
  const outAll = outstandingView(split?.outstanding);
  const outView = outUse == null ? outAll : outstandingView(split?.outstanding, outUse);
  const useLabel = (u) => (u === "" ? t("petroWallet.ov.outstanding.noUseType") : u);
  async function exportOutstanding() {
    setExporting(true);
    const { data: list, error: err } = await loadOutstandingInvoices(outUse);
    setExporting(false);
    if (err) { setSplitError(err); return; }
    const cols = [
      { key: "entry_date", header: t("petroWallet.ov.outstanding.colDate"), width: 12 }, { key: "invoice_number", header: t("petroWallet.day.invoice"), width: 16 },
      { key: "use_type", header: t("petroWallet.ov.outstanding.colUse"), width: 14 }, { key: "status", header: t("petroWallet.ov.people.colStatus"), width: 16 },
      { key: "card_type", header: t("petroWallet.ov.people.card"), width: 14 }, { key: "branch", header: t("petroWallet.day.branch"), width: 14 },
      { key: "project", header: t("petroWallet.ov.people.project"), width: 12 }, { key: "person", header: t("petroWallet.ov.people.person"), width: 24 },
      { key: "nid", header: "NID", width: 10 }, { key: "cost", header: t("petroWallet.day.cost"), money: true },
      { key: "age_days", header: t("petroWallet.ov.outstanding.colAge"), width: 10 },
    ];
    const rows = (list || []).map(r => ({ ...r, entry_date: String(r.entry_date).slice(0, 10), status: r.status || t("petroWallet.ov.outstanding.noStatus"),
      person: nameOf(r.person_name, r.nid_last4), nid: r.nid_last4 ? `•••${r.nid_last4}` : "", cost: Number(r.cost), age_days: Number(r.age_days) }));
    downloadXlsx(`${t("petroWallet.ov.outstanding.fileName")}${outUse != null ? `-${outUse || "none"}` : ""}.xlsx`, "Outstanding", cols, rows);
  }

  // settlements made in the range, per deduction code
  const settlements = split?.settlements || [];
  function exportSettlements() {
    const cols = [
      { key: "code", header: t("petroWallet.ov.settlements.code"), width: 22 }, { key: "person", header: t("petroWallet.ov.people.person"), width: 24 },
      { key: "nid", header: "NID", width: 10 }, { key: "card", header: t("petroWallet.ov.people.card"), width: 14 },
      { key: "invoices", header: "#", width: 7 }, { key: "sar", header: t("petroWallet.ov.settlements.sar"), money: true },
      { key: "settled_on", header: t("petroWallet.ov.settlements.settledOn"), width: 12 }, { key: "estimated", header: t("petroWallet.ov.settlements.estimated"), width: 10 },
      { key: "first_invoice", header: t("petroWallet.ov.settlements.firstInvoice"), width: 12 }, { key: "last_invoice", header: t("petroWallet.ov.settlements.lastInvoice"), width: 12 },
    ];
    const rows = settlements.map(g => ({ code: g.deduction_code || t("petroWallet.ov.settlements.noCode"), person: nameOf(g.name, g.nid_last4),
      nid: g.nid_last4 ? `•••${g.nid_last4}` : "", card: g.card || "", invoices: Number(g.invoices), sar: Number(g.sar),
      settled_on: g.settled_on, estimated: g.estimated ? "✓" : "", first_invoice: g.first_invoice, last_invoice: g.last_invoice }));
    downloadXlsx(`${t("petroWallet.ov.settlements.fileName")}-${period.from}_${period.to}.xlsx`, "Settlements", cols, rows);
  }

  function exportPeople() {
    const cols = [
      { key: "person", header: t("petroWallet.ov.people.person"), width: 26 }, { key: "nid", header: "NID", width: 10 },
      { key: "card", header: t("petroWallet.ov.people.card"), width: 12 }, { key: "project", header: t("petroWallet.ov.people.project"), width: 12 },
      { key: "invoices", header: "#", width: 7 },
      { key: "fuel", header: t("petroWallet.ov.people.fuel"), money: true }, { key: "settled", header: t("petroWallet.ov.people.settled"), money: true },
      { key: "remaining", header: t("petroWallet.ov.people.remaining"), money: true }, { key: "status", header: t("petroWallet.ov.people.colStatus"), width: 12 },
    ];
    const rows = shownPeople.map(p => ({ person: personName(p), nid: p.nid_last4 ? `•••${p.nid_last4}` : "", card: p.card, project: p.project, invoices: p.invoices,
      fuel: p.fuel, settled: p.settled, remaining: p.remaining, status: t(`petroWallet.ov.people.status.${p.status}`) }));
    downloadXlsx(`${t("petroWallet.ov.people.fileName")}-${period.from}_${period.to}.xlsx`, "Settlement", cols, rows);
  }

  // ------------------------------------------------------------------ statement tab
  const stmtAll = data.statement.slice().reverse();
  const latest = stmtAll[0]?.row_date;
  const stmtRows = showAll || !latest ? stmtAll : stmtAll.filter(r => r.row_date >= addDays(latest, -6));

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


  return (
    <div className="wlt pw">
      {heroBar}


      <div className="pw-tabs" role="tablist">
        {["overview", "statement", "checks"].map(k => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {t(`petroWallet.ov.tabs.${k}`)}
            {k === "checks" && last && lastDiff !== 0 && <span className="pw-tab-dot" aria-hidden="true" />}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <>
          <section className="pw-top">
            <div className={`pw-now tone-${balanceTone}`}>
              <div className="pw-kpi-head">
                <span className="pw-kpi-label">{t("petroWallet.ov.now.title")}</span>
                <span className="pw-now-badge">{t("petroWallet.ov.now.badge", { date: day(s.today) })}</span>
              </div>
              <div className={"pw-kpi-value pw-now-value" + (Number(s.balance) < 0 ? " neg" : "")}>
                {sar(s.balance)}<span className="pw-cur">{t("petroWallet.ov.currency")}</span>
              </div>
              <div className="pw-kpi-lines">
                {daysLeft == null ? <span className="muted">{t("petroWallet.ov.kpi.noAverage")}</span> : <>
                  <span className={`pw-flag ${balanceTone}`}>{t("petroWallet.ov.kpi.enough", { n: Math.max(0, Math.floor(daysLeft)) })}</span>
                  <span className="muted">{t("petroWallet.ov.kpi.runOut", { date: day(addDays(s.invoices_loaded_to || s.today, Math.floor(daysLeft))) })}</span>
                </>}
              </div>
              <p className="pw-now-hint"><Wallet size={13} /> {t("petroWallet.ov.now.hint", { date: day(s.invoices_loaded_to) })}</p>
            </div>

            <div className="pw-sum">
              <header className="pw-sum-head">
                <h3>{t("petroWallet.ov.sum.title")}</h3>
                <span className="pw-chip">{periodLabel(period)}</span>
              </header>
              <div className="pw-sum-grid">
                <div className="pw-sum-item">
                  <span className="pw-sum-label">{t("petroWallet.ov.sum.opening")}</span>
                  <b>{fmtWhole(ps.opening)}</b>
                  <small>{startsAtOpening ? t("petroWallet.ov.sum.openingStart", { date: day(s.opening_date) }) : t("petroWallet.ov.sum.openingHint", { date: day(addDays(period.from, -1)) })}</small>
                </div>
                <i className="pw-op">+</i>
                <div className="pw-sum-item in">
                  <span className="pw-sum-label">{t("petroWallet.ov.sum.recharged")}</span>
                  <b>{fmtWhole(ps.recharged + ps.adjustments)}</b>
                  <small>{ps.adjustments ? t("petroWallet.ov.sum.withAdj", { amount: fmtWhole(ps.adjustments) }) : t("petroWallet.ov.sum.rechargesOnly")}</small>
                </div>
                <i className="pw-op">−</i>
                <div className="pw-sum-item out">
                  <span className="pw-sum-label">{t("petroWallet.ov.sum.spent")}</span>
                  <b>{fmtWhole(ps.spent)}</b>
                  <small>{t("petroWallet.ov.sum.invoices", { n: ps.invoices.toLocaleString("en-US") })}</small>
                </div>
                <i className="pw-op">=</i>
                <div className="pw-sum-item close">
                  <span className="pw-sum-label">{t("petroWallet.ov.sum.closing")}</span>
                  <b className={ps.closing < 0 ? "neg" : ""}>{fmtWhole(ps.closing)}</b>
                  <small>{t("petroWallet.ov.sum.closingHint", { date: day(ps.partial ? s.invoices_loaded_to : period.to) })}</small>
                </div>
              </div>
              <p className="pw-equation">
                <bdi dir="ltr">{fmtMoney(ps.opening)} + {fmtMoney(ps.recharged + ps.adjustments)} − {fmtMoney(ps.spent)} = <b>{fmtMoney(ps.closing)}</b></bdi> {t("petroWallet.ov.currency")}
                {ps.partial && <span className="pw-eq-note"> · {t("petroWallet.ov.sum.partial", { date: day(s.invoices_loaded_to) })}</span>}
              </p>
            </div>
          </section>

          <section className="pw-kpis three">
            {kpis.map(k => (
              <div key={k.key} className={`pw-kpi tone-${k.tone}`}>
                <div className="pw-kpi-head">
                  <span className="pw-kpi-label">{t(`petroWallet.ov.kpi.${k.key}`)}</span>
                  <span className={`pw-kpi-icon ${k.tone}`}>{k.icon}</span>
                </div>
                <div className={"pw-kpi-value" + (k.negative ? " neg" : "")}>
                  {k.value == null ? <span className="pw-skel" /> : <>{sar(k.value)}<span className="pw-cur">{t("petroWallet.ov.currency")}</span></>}
                </div>
                <div className="pw-kpi-lines">{k.lines}</div>
              </div>
            ))}
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.chart.title")}</h3><p>{t("petroWallet.ov.chart.sub")}</p></div>
              <span className="pw-chip">{periodLabel(period)}</span>
            </header>
            <PetroBalanceChart points={series.points} recharges={series.recharges} threshold={thresholdAmount} lang={lang}
              thresholdLabel={t("petroWallet.ov.chart.threshold", { n: threshold })} emptyText={t("petroWallet.ov.chart.empty")}
              rechargeLabel={(amount) => t("petroWallet.ov.chart.recharge", { amount })} />
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.compare.title")}</h3><p>{t("petroWallet.ov.compare.sub")}</p></div>
              <div className="pw-filters pw-seg" role="group">
                {["half", "month"].map(k => (
                  <button key={k} type="button" className={cmpKind === k ? "active" : ""} aria-pressed={cmpKind === k} onClick={() => setCmpKind(k)}>
                    {t(`petroWallet.ov.compare.${k}`)}
                  </button>
                ))}
              </div>
            </header>
            <div className="pw-table-wrap">
              <table className="pw-table">
                <thead><tr>
                  <th>{t("petroWallet.ov.compare.period")}</th>
                  <th className="num-cell">{t("petroWallet.ov.compare.opening")}</th>
                  <th className="num-cell">{t("petroWallet.ov.compare.recharged")}</th>
                  <th className="num-cell">{t("petroWallet.ov.compare.spent")}</th>
                  <th className="num-cell">{t("petroWallet.ov.compare.closing")}</th>
                  <th className="num-cell">{t("petroWallet.ov.compare.avg")}</th>
                </tr></thead>
                <tbody>
                  {compare.map((c, i) => {
                    const prev = compare[i - 1];
                    const change = prev?.avg && c.avg != null ? Math.round(((c.avg - prev.avg) / prev.avg) * 100) : null;
                    return (
                      <tr key={c.key} className={c.from === period.from && c.to === period.to ? "pw-selected" : ""}>
                        <td className="pw-nowrap">
                          <b>{periodLabel(c)}</b>
                          {c.partial && <span className="pw-pill warn pw-pill-sm">{t("petroWallet.ov.compare.current", { date: fmtDayMonth(s.invoices_loaded_to, lang) })}</span>}
                        </td>
                        <td className="num-cell">{fmtMoney(c.opening)}</td>
                        <td className="num-cell pw-green">{c.recharged + c.adjustments ? `‎+${fmtMoney(c.recharged + c.adjustments).slice(1)}` : "—"}</td>
                        <td className="num-cell">{fmtMoney(c.spent)}</td>
                        <td className={"num-cell" + (c.closing < 0 ? " neg" : "")}><b>{fmtMoney(c.closing)}</b></td>
                        <td className="num-cell">
                          {c.avg == null ? "—" : fmtMoney(c.avg)}
                          {change != null && change !== 0 && <span className={`pw-delta ${change > 0 ? "up" : "down"}`}>{change > 0 ? "▲" : "▼"} {Math.abs(change)}%</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="wlt-note">{t("petroWallet.ov.compare.note")}</p>
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.attention.title")}</h3><p>{t("petroWallet.ov.attention.sub")}</p></div>
              {issues.length > 0 && <span className="pw-count">{issues.length}</span>}
            </header>
            {!split && !splitError ? <div className="wlt-empty">{t("petroWallet.loading")}</div>
              : !issues.length ? <div className="pw-allgood"><CircleCheck size={18} /> {t("petroWallet.ov.attention.allGood")}</div>
              : (
                <ul className="pw-issues">
                  {issues.map(it => (
                    <li key={it.key} className={`pw-issue ${it.tone}`}>
                      <span className="pw-issue-icon">{it.icon}</span>
                      <div className="pw-issue-text">
                        <b>{it.title}</b>
                        {it.detail && <span className="pw-issue-detail">{[].concat(it.detail).map((d, i) => <bdi key={i} dir={lang === "ar" ? "rtl" : "ltr"}>{d}</bdi>)}</span>}
                      </div>
                      {it.action && (
                        <button type="button" className="btn pw-issue-btn" onClick={it.action.onClick} disabled={it.action.disabled} title={it.action.title}>
                          {it.action.label}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            {splitError && <div className="wlt-error">{petroWalletErrorMessage(t, splitError)}</div>}
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.projects.title")}</h3><p>{t("petroWallet.ov.projects.sub")}</p></div>
              <div className="pw-head-actions">
                {isAdmin && <button type="button" className="btn pw-export" onClick={() => setDialog({ type: "map" })}><Route size={15} /> {t("petroWallet.ov.map.title")}</button>}
                <span className="pw-chip">{periodLabel(period)}</span>
              </div>
            </header>
            {!projects.length ? <div className="wlt-empty">{split ? t("petroWallet.ov.projects.empty") : t("petroWallet.loading")}</div> : (
              <>
                <div className="pw-table-wrap">
                  <table className="pw-table">
                    <thead><tr>
                      <th>{t("petroWallet.ov.projects.project")}</th>
                      <th className="num-cell">{t("petroWallet.ov.projects.total")}</th>
                      <th className="num-cell">{t("petroWallet.ov.projects.company")}</th>
                      <th className="num-cell">{t("petroWallet.ov.projects.advances")}</th>
                      <th className="pw-split-col">{t("petroWallet.ov.projects.split")}</th>
                    </tr></thead>
                    <tbody>
                      {projects.map(p => (
                        <tr key={p.project || "unmapped"}>
                          <td>{p.unmapped ? <span className="pw-pill warn">{t("petroWallet.ov.projects.unmapped")}</span> : <b>{p.project}</b>}</td>
                          <td className="num-cell"><b>{fmtMoney(p.total)}</b></td>
                          <td className="num-cell">{fmtMoney(p.company)}</td>
                          <td className="num-cell">{fmtMoney(p.advances)}</td>
                          <td className="pw-split-col"><SplitBar p={p} /></td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr>
                      <td>{t("petroWallet.ov.projects.totalRow")}</td>
                      <td className="num-cell">{fmtMoney(projTotals.total)}</td>
                      <td className="num-cell">{fmtMoney(projTotals.company)}</td>
                      <td className="num-cell">{fmtMoney(projTotals.advances)}</td>
                      <td className="pw-split-col"><SplitBar p={projTotals} /></td>
                    </tr></tfoot>
                  </table>
                </div>
                <div className="pw-legend">
                  <span><i className="company" />{t("petroWallet.ov.projects.legendCompany")}</span>
                  <span><i className="advances" />{t("petroWallet.ov.projects.legendAdvances")}</span>
                  {projTotals.unclassified > 0 && <span><i className="unclassified" />{t("petroWallet.ov.projects.legendUnclassified")}</span>}
                </div>
              </>
            )}
          </section>

          <section className="pw-card" ref={peopleRef}>
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.people.title")}</h3><p>{t("petroWallet.ov.people.sub")}</p></div>
              <button type="button" className="btn pw-export" onClick={exportPeople} disabled={!shownPeople.length}><Download size={15} /> {t("petroWallet.ov.people.export")}</button>
            </header>
            {people.length > 0 && (
              <div className="pw-filters" role="group">
                {["all", ...SETTLEMENT_STATUSES].map(k => (
                  <button key={k} type="button" className={peopleFilter === k ? "active" : ""} aria-pressed={peopleFilter === k} onClick={() => setPeopleFilter(k)}>
                    {k === "all" ? t("petroWallet.ov.people.all") : t(`petroWallet.ov.people.status.${k}`)}
                    <span>{k === "all" ? people.length : counts[k]}</span>
                  </button>
                ))}
              </div>
            )}
            {!people.length ? <div className="wlt-empty">{split ? t("petroWallet.ov.people.empty") : t("petroWallet.loading")}</div>
              : !shownPeople.length ? <div className="wlt-empty">{t("petroWallet.ov.people.emptyFilter")}</div> : (
                <div className="pw-table-wrap">
                  <table className="pw-table">
                    <thead><tr>
                      <th>{t("petroWallet.ov.people.person")}</th>
                      <th>{t("petroWallet.ov.people.card")}</th>
                      <th>{t("petroWallet.ov.people.project")}</th>
                      <th className="num-cell">{t("petroWallet.ov.people.fuel")}</th>
                      <th className="num-cell">{t("petroWallet.ov.people.settled")}</th>
                      <th className="num-cell">{t("petroWallet.ov.people.remaining")}</th>
                      <th>{t("petroWallet.ov.people.colStatus")}</th>
                    </tr></thead>
                    <tbody>
                      {shownPeople.map(p => (
                        <tr key={p.key}>
                          <td>
                            <div className="pw-person">
                              <b><bdi>{personName(p)}</bdi></b>
                              {p.nid_last4 ? <span dir="ltr">•••{p.nid_last4}</span> : <span>{t("petroWallet.ov.people.cardOnlyHint")}</span>}
                            </div>
                          </td>
                          <td><span className="pw-code">{p.card}</span></td>
                          <td>{p.project}</td>
                          <td className="num-cell">{fmtMoney(p.fuel)}</td>
                          <td className="num-cell">{fmtMoney(p.settled)}</td>
                          <td className={"num-cell" + (p.remaining > 0 ? (p.status === "overdue" ? " pw-red" : "") : " muted")}><b>{fmtMoney(p.remaining)}</b></td>
                          <td>
                            <span className={`pw-pill ${p.status === "settled" ? "ok" : p.status === "overdue" ? "bad" : "warn"}`}>{t(`petroWallet.ov.people.status.${p.status}`)}</span>
                            {p.status !== "settled" && p.oldest_days != null && <span className="pw-age">{t("petroWallet.ov.people.oldest", { n: p.oldest_days })}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.settlements.title")}</h3><p>{t("petroWallet.ov.settlements.sub")}</p></div>
              <div className="pw-head-actions">
                <button type="button" className="btn pw-export" onClick={exportSettlements} disabled={!settlements.length}><Download size={15} /> {t("petroWallet.ov.people.export")}</button>
                <span className="pw-chip">{periodLabel(period)}</span>
              </div>
            </header>
            {!settlements.length ? <div className="wlt-empty">{split ? t("petroWallet.ov.settlements.empty") : t("petroWallet.loading")}</div> : (
              <>
                <div className="pw-table-wrap">
                  <table className="pw-table">
                    <thead><tr>
                      <th>{t("petroWallet.ov.settlements.code")}</th>
                      <th>{t("petroWallet.ov.people.person")}</th>
                      <th>{t("petroWallet.ov.people.card")}</th>
                      <th className="num-cell">{t("petroWallet.ov.settlements.invoices")}</th>
                      <th className="num-cell">{t("petroWallet.ov.settlements.sar")}</th>
                      <th>{t("petroWallet.ov.settlements.settledOn")}</th>
                      <th>{t("petroWallet.ov.settlements.fuelDates")}</th>
                    </tr></thead>
                    <tbody>
                      {settlements.map(g => (
                        <tr key={g.deduction_code || "none"}>
                          <td>{g.deduction_code ? <span className="pw-code" dir="ltr">{g.deduction_code}</span> : <span className="pw-pill warn">{t("petroWallet.ov.settlements.noCode")}</span>}</td>
                          <td>
                            <div className="pw-person">
                              <b><bdi>{nameOf(g.name, g.nid_last4)}</bdi></b>
                              {g.nid_last4 && <span dir="ltr">•••{g.nid_last4}</span>}
                              {Number(g.people) > 1 && <span className="pw-pill warn pw-pill-sm">{t("petroWallet.ov.settlements.manyPeople", { n: g.people })}</span>}
                            </div>
                          </td>
                          <td><span className="pw-code">{g.card}</span></td>
                          <td className="num-cell">{Number(g.invoices).toLocaleString("en-US")}</td>
                          <td className="num-cell"><b>{fmtMoney(g.sar)}</b></td>
                          <td className="pw-nowrap">
                            {day(g.settled_on)}
                            {g.estimated && <span className="pw-pill pw-pill-sm" title={t("petroWallet.ov.settlements.estimatedHint")}>{t("petroWallet.ov.settlements.estimated")}</span>}
                          </td>
                          <td className="pw-nowrap muted">{g.first_invoice === g.last_invoice ? day(g.first_invoice) : `${fmtDayMonth(g.first_invoice, lang)} – ${day(g.last_invoice)}`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {settlements.some(g => g.estimated) && <p className="wlt-note">{t("petroWallet.ov.settlements.estimatedHint")}</p>}
              </>
            )}
          </section>

          <section className="pw-card">
            <header className="pw-card-head">
              <div><h3>{t("petroWallet.ov.outstanding.title")}</h3><p>{t("petroWallet.ov.outstanding.sub")}</p></div>
              <button type="button" className="btn pw-export" onClick={exportOutstanding} disabled={!outView.months.length || exporting}>
                <Download size={15} /> {exporting ? t("petroWallet.loading") : t("petroWallet.ov.people.export")}
              </button>
            </header>
            {outAll.useTypes.length > 0 && (
              <div className="pw-filters" role="group" aria-label={t("petroWallet.ov.outstanding.colUse")}>
                {[null, ...outAll.useTypes.map(u => u.useType)].map(u => (
                  <button key={u ?? "__all"} type="button" className={outUse === u ? "active" : ""} aria-pressed={outUse === u} onClick={() => setOutUse(u)}>
                    {u == null ? t("petroWallet.ov.people.all") : useLabel(u)}
                    <span>{fmtWhole(u == null ? outAll.total?.sar : outAll.useTypes.find(x => x.useType === u).sar)}</span>
                  </button>
                ))}
              </div>
            )}
            {!outView.months.length ? <div className="wlt-empty">{split ? t("petroWallet.ov.outstanding.empty") : t("petroWallet.loading")}</div> : (
              <div className="pw-table-wrap">
                <table className="pw-table">
                  <thead><tr>
                    <th>{t("petroWallet.ov.outstanding.month")}</th>
                    <th className="num-cell">{t("petroWallet.ov.settlements.invoices")}</th>
                    <th className="num-cell">{t("petroWallet.ov.outstanding.people")}</th>
                    <th className="num-cell">{t("petroWallet.ov.settlements.sar")}</th>
                    <th>{t("petroWallet.ov.outstanding.age")}</th>
                  </tr></thead>
                  <tbody>
                    {outView.months.map(m => {
                      const { y, m: mm } = monthParts(m.month);
                      const tone = m.oldest_days > 60 ? "bad" : m.oldest_days > 30 ? "warn" : "ok";
                      return (
                        <tr key={m.month}>
                          <td className="pw-nowrap">
                            <b>{fmtMonth(y, mm, lang)}</b>
                            {m.waiting > 0 && <span className="pw-pill warn pw-pill-sm">{t("petroWallet.ov.outstanding.waiting", { n: m.waiting })}</span>}
                          </td>
                          <td className="num-cell">{m.count.toLocaleString("en-US")}</td>
                          <td className="num-cell">{m.people.toLocaleString("en-US")}</td>
                          <td className="num-cell"><b>{fmtMoney(m.sar)}</b></td>
                          <td><span className={`pw-pill ${tone}`}>{t("petroWallet.ov.people.oldest", { n: m.oldest_days })}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {outView.total && (
                    <tfoot><tr>
                      <td>{t("petroWallet.ov.projects.totalRow")}</td>
                      <td className="num-cell">{outView.total.count.toLocaleString("en-US")}</td>
                      <td className="num-cell">{outView.total.people.toLocaleString("en-US")}</td>
                      <td className="num-cell">{fmtMoney(outView.total.sar)}</td>
                      <td />
                    </tr></tfoot>
                  )}
                </table>
              </div>
            )}
            <p className="wlt-note">{t("petroWallet.ov.outstanding.note")}</p>
          </section>
        </>
      )}

      {tab === "statement" && (
        <section className="pw-card">
          <header className="pw-card-head">
            <div><h3>{t("petroWallet.statement.title")}</h3><p>{t("petroWallet.statement.sub")}</p></div>
            {!showAll && <span className="pw-chip">{t("petroWallet.ov.statement.last7")}</span>}
          </header>
          {!stmtRows.length ? <div className="wlt-empty">{t("petroWallet.statement.empty")}</div> : (
            <div className="pw-table-wrap">
              <table className="pw-table">
                <thead><tr>
                  <th>{t("petroWallet.statement.colDate")}</th>
                  <th>{t("petroWallet.statement.colDetails")}</th>
                  <th className="num-cell">{t("petroWallet.statement.colIn")}</th>
                  <th className="num-cell">{t("petroWallet.statement.colOut")}</th>
                  <th className="num-cell">{t("petroWallet.statement.colBalance")}</th>
                  <th>{t("petroWallet.statement.colBy")}</th>
                </tr></thead>
                <tbody>
                  {stmtRows.map((r, i) => {
                    const isDay = r.row_kind === "invoices";
                    const detail = isDay ? open[r.row_date] : null;
                    return (
                      <Fragment key={r.entry_id || `d-${r.row_date}-${i}`}>
                        <tr className={r.row_kind === "adjustment" ? "flagged" : r.row_kind === "recharge" ? "pw-in" : ""}>
                          <td className="pw-nowrap">{day(r.row_date)}</td>
                          <td className="details">
                            {isDay ? (
                              <button type="button" className="pw-day-toggle" onClick={() => toggleDay(r.row_date)} aria-expanded={!!detail}>
                                {detail ? <ChevronDown size={14} /> : <ChevronRight size={14} className="pw-flip" />} {describe(r)}
                              </button>
                            ) : describe(r)}
                          </td>
                          <td className="num-cell pw-green">{Number(r.money_in) ? fmtMoney(r.money_in) : ""}</td>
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
                                      <tr key={inv.invoice_id}>
                                        <td>{inv.invoice_number || inv.internal_number || "—"}</td>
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
          {stmtAll.length > 0 && (
            <div className="pw-more">
              <button type="button" className="btn" onClick={() => setShowAll(v => !v)}>
                {showAll ? t("petroWallet.ov.statement.showLess") : t("petroWallet.ov.statement.showAll", { n: stmtAll.length })}
              </button>
            </div>
          )}
        </section>
      )}

      {tab === "checks" && (
        <section className="pw-card">
          <header className="pw-card-head">
            <div><h3>{t("petroWallet.recon.title")}</h3><p>{t("petroWallet.recon.sub")}</p></div>
            {isAdmin && <button type="button" className="btn pw-export" onClick={() => setDialog({ type: "reconcile" })}><Scale size={15} /> {t("petroWallet.actions.reconcile")}</button>}
          </header>
          {!checks.length ? <div className="wlt-empty">{t("petroWallet.recon.none")}</div> : (
            <div className="pw-table-wrap">
              <table className="pw-table">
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
                      <tr key={c.id}>
                        <td className="pw-nowrap">{day(c.checked_on)}</td>
                        <td className="num-cell">{fmtMoney(c.app_balance)}</td>
                        <td className="num-cell">{fmtMoney(c.system_balance)}</td>
                        <td className="num-cell">{d === 0
                          ? <span className="pw-pill ok">{t("petroWallet.recon.match")}</span>
                          : <span className="pw-pill bad">{d > 0 ? "+" : ""}{fmtMoney(d)}</span>}</td>
                        <td className="pw-nowrap">{day(c.invoices_loaded_to)}</td>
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
        </section>
      )}

      {dialogs}
    </div>
  );
}

function SplitBar({ p }) {
  const total = Number(p.total) || 0;
  const pct = (v) => (total > 0 ? (Number(v) / total) * 100 : 0);
  const c = pct(p.company); const a = pct(p.advances); const u = pct(p.unclassified);
  return (
    <div className="pw-split" title={`${Math.round(c)}% / ${Math.round(a)}%${u ? ` / ${Math.round(u)}%` : ""}`}>
      <div className="pw-bar">
        {c > 0 && <i className="company" style={{ width: `${c}%` }} />}
        {a > 0 && <i className="advances" style={{ width: `${a}%` }} />}
        {u > 0 && <i className="unclassified" style={{ width: `${u}%` }} />}
      </div>
      <span className="pw-split-pct">{Math.round(c)}%</span>
    </div>
  );
}
