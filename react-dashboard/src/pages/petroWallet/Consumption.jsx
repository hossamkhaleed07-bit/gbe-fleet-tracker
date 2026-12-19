// Consumption: how fast the wallet is spent, per card / branch and per project, for a window
// (last 7 / 30 days, this / last month, custom), and the "days left" forecast on a basis the
// user picks.  Opened from the "Current balance" card.  Numbers: lib/petroConsumption.js;
// the Excel file (same model): lib/petroConsumptionExport.js.
import { Fragment, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, CircleCheck, Download, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { fmtDate, fmtMoney, fmtWhole } from "../../lib/petroWallet";
import { loadProjectMapping } from "../../lib/petroWalletData";
import {
  BASES, DEFAULT_BASIS, NO_CARD, WINDOWS, consumptionModel, consumptionWindow, forecastBasis, projectResolver, rowDaily,
  saveBasis, saveWindow, savedBasis, savedWindow,
} from "../../lib/petroConsumption";
import { downloadConsumptionWorkbook } from "../../lib/petroConsumptionExport";
import { DetailHead, Empty, InvoiceTable, WaitForInvoices, useWallet } from "./shared";

const riyadhNow = () => `${new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ")} (Riyadh)`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

export default function PetroWalletConsumption() {
  const { t, lang } = useLang();
  const { all, services, summary: s, userEmail } = useWallet();
  const k = (key, vars) => t(`petroWallet.cons.${key}`, vars);
  const day = (d) => fmtDate(d, lang);

  const [win, setWin] = useState(savedWindow);
  const [basis, setBasisState] = useState(savedBasis);
  const [tab, setTab] = useState("card");
  const [whoPays, setWhoPays] = useState(false);
  const [mapping, setMapping] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    loadProjectMapping().then(r => { if (live) setMapping(r); });
    return () => { live = false; };
  }, []);

  const ctx = { today: s.today, loadedTo: s.invoices_loaded_to, openingDate: s.opening_date };
  const w = useMemo(() => consumptionWindow(win.key, { ...ctx, from: win.from, to: win.to }),
    [win, ctx.today, ctx.loadedTo, ctx.openingDate]); // eslint-disable-line react-hooks/exhaustive-deps
  const resolver = useMemo(() => projectResolver(mapping?.periods ? { periods: mapping.periods } : { current: mapping?.current || [] }), [mapping]);
  const model = useMemo(() => (all ? consumptionModel({ all, services: services || [], window: w, resolver }) : null), [all, services, w, resolver]);
  const fc = useMemo(() => (all ? forecastBasis(basis, { all, services: services || [], balance: s.balance, loadedTo: s.invoices_loaded_to, today: s.today, openingDate: s.opening_date, window: w }) : null),
    [all, services, basis, s, w]);

  if (!all || !mapping) return <WaitForInvoices title={k("title")} />;

  function pickWindow(key) {
    const next = key === "custom" ? { key, from: w.from, to: w.to } : { key };
    setWin(next); saveWindow(next);
  }
  function setCustom(which, v) {
    if (!v) return;
    const next = { key: "custom", from: w.from, to: w.to, [which]: v };
    setWin(next); saveWindow(next);
  }
  function setBasis(v) { setBasisState(v); saveBasis(v); }
  async function exportXlsx() {
    if (busy) return;
    setBusy(true);
    try {
      await downloadConsumptionWorkbook({ model, forecast: fc, balance: s.balance, loadedTo: s.invoices_loaded_to, all, services: services || [], resolver },
        { by: userEmail, at: riyadhNow() });
    } finally { setBusy(false); }
  }

  const basisName = (b) => k(`forecast.${b}`);
  const sourceNote = mapping.error ? k("source.error") : k(`source.${resolver.source}`);

  return (
    <>
      <DetailHead title={k("title")} sub={k("sub")} noRange>
        <button type="button" className="btn pw-export" onClick={exportXlsx} disabled={busy || !model.window.days}>
          <Download size={15} /> {busy ? k("exporting") : k("export")}
        </button>
      </DetailHead>

      {/* window */}
      <section className="pw-card pw-cons-window">
        <div className="pw-cons-chips" role="group" aria-label={k("window.label")}>
          {WINDOWS.map(x => (
            <button key={x} type="button" className={`pw-cons-chip${win.key === x ? " on" : ""}`} aria-pressed={win.key === x} onClick={() => pickWindow(x)}>
              {k(`window.${x}`)}
            </button>
          ))}
        </div>
        {win.key === "custom" && (
          <div className="pw-cons-custom">
            <label>{k("window.from")} <input type="date" value={w.from} min={s.opening_date} max={s.today} onChange={e => setCustom("from", e.target.value)} /></label>
            <label>{k("window.to")} <input type="date" value={w.to} min={s.opening_date} max={s.today} onChange={e => setCustom("to", e.target.value)} /></label>
          </div>
        )}
        <span className="pw-chip">{day(w.from)} – {day(w.to)} · {k("window.days", { n: w.days })}</span>
        {w.cut && <p className="pw-cut-note">{k("window.cut", { opening: day(s.opening_date), asked: day(w.asked) })}</p>}
        {w.partial && <p className="pw-cut-note">{k("window.partial", { date: day(s.invoices_loaded_to) })}</p>}
      </section>

      {/* totals */}
      <section className="pw-kpis">
        <Kpi tone="blue" label={k("kpi.fuel")} value={model.fuel} sub={[k("kpi.fuelSub", { n: model.count.toLocaleString("en-US") }), model.noCost ? k("kpi.noCost", { n: model.noCost }) : null]} />
        <Kpi tone="orange" label={k("kpi.services")} value={model.services} sub={[k("kpi.servicesSub", { n: model.serviceCount })]} />
        <Kpi tone="green" label={k("kpi.total")} value={model.total} sub={[k("kpi.totalSub")]} strong />
        <Kpi tone="blue" label={k("kpi.avg")} value={model.avg} sub={[k("kpi.avgSub", { week: fmtWhole(model.week), month: fmtWhole(model.month) })]} />
      </section>

      {/* forecast */}
      <section className="pw-card pw-cons-forecast">
        <header className="pw-card-head"><div><h3>{k("forecast.title")}</h3><p>{k("forecast.alertNote")}</p></div></header>
        <div className="pw-cons-basis">
          <span className="muted">{k("forecast.basis")}</span>
          <div className="pw-seg" role="group" aria-label={k("forecast.basis")}>
            {BASES.map(b => (
              <button key={b} type="button" className={basis === b ? "on" : undefined} aria-pressed={basis === b} onClick={() => setBasis(b)}>
                {basisName(b)}{b === DEFAULT_BASIS ? ` (${k("forecast.default")})` : ""}
              </button>
            ))}
          </div>
        </div>
        {fc.daysLeft == null ? <p className="muted">{k("forecast.none")}</p> : (
          <p className="pw-cons-forecast-line"><bdi>{k("forecast.line", { balance: fmtWhole(s.balance), rate: fmtMoney(fc.avg), days: Math.floor(fc.daysLeft), date: day(fc.runsOut) })}</bdi></p>
        )}
        <p className="muted pw-cons-small">{k("forecast.basisFrom", { basis: basisName(basis), from: day(fc.from), to: day(fc.to), n: fc.days, total: fmtMoney(fc.total) })}</p>
      </section>

      {/* tables */}
      <section className="pw-card">
        <header className="pw-card-head pw-cons-head">
          <div className="pw-tabs" role="tablist">
            {["card", "project"].map(x => (
              <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? "active" : undefined} onClick={() => setTab(x)}>{k(`tabs.${x}`)}</button>
            ))}
          </div>
          <label className="pw-cons-toggle"><input type="checkbox" checked={whoPays} onChange={e => setWhoPays(e.target.checked)} /> {k("whoPays")}</label>
        </header>
        {tab === "card"
          ? <RateTable model={model} data={model.byCard} kind="card" whoPays={whoPays} w={w} />
          : <RateTable model={model} data={model.byProject} kind="project" whoPays={whoPays} w={w} />}
        {tab === "project" && (
          <p className="muted pw-cons-small">
            {k("noProject")}: {k("noProjectSub", { cards: model.noneParts.cards, other: model.noneParts.other, unmapped: model.noneParts.unmappedBranches, services: model.noneParts.services })}
            <br />{sourceNote}
          </p>
        )}
      </section>
    </>
  );
}

function Kpi({ tone, label, value, sub, strong }) {
  const { t } = useLang();
  return (
    <div className={`pw-kpi tone-${tone}`}>
      <span className="pw-kpi-label">{label}</span>
      <div className={`pw-kpi-value${strong ? " pw-cons-strong" : ""}`}>{fmtWhole(value)}<span className="pw-cur">{t("petroWallet.ov.currency")}</span></div>
      <div className="pw-kpi-lines">{sub.filter(Boolean).map(x => <span key={x} className="muted">{x}</span>)}</div>
    </div>
  );
}

// One table: by card / branch, or by project.  Highest first; "No project" / "no card" last.
const SORTS = { fuel: (r) => r.fuel, services: (r) => r.services, total: (r) => r.total };
function RateTable({ model, data, kind, whoPays, w }) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { link } = useWallet();
  const k = (key, vars) => t(`petroWallet.cons.${key}`, vars);
  const [sort, setSort] = useState("total");
  const [open, setOpen] = useState(null);
  if (!data.rows.some(r => r.count || r.serviceCount)) return <Empty>{k("empty")}</Empty>;

  const rows = data.rows.slice().sort((a, b) => (a.kind === "none") - (b.kind === "none") || SORTS[sort](b) - SORTS[sort](a) || a.total - b.total);
  const name = (r) => (r.kind === "none" ? (kind === "project" ? k("noProject") : k("noCard")) : r.name || k("emptyBranch"));
  const pageOf = (r) => {
    if (kind !== "card" || r.key === NO_CARD) return null;
    if (r.kind === "card") return `cost/card/${encodeURIComponent(r.name)}`;
    if (r.kind === "project") return `cost/project/${encodeURIComponent(r.name)}`;
    return "cost/other";
  };
  const ok = kind === "card" ? model.check.byCard : model.check.byProject;
  const cols = 8 + (whoPays ? 2 : 0);
  const Th = ({ id, children, num = true, cls = "" }) => (
    <th className={`${num ? "num-cell" : ""} ${cls}`.trim()}>
      {SORTS[id] ? <button type="button" className={`pw-cons-sort${sort === id ? " on" : ""}`} onClick={() => setSort(id)}>{children}</button> : children}
    </th>
  );

  return (
    <>
      {!ok && <section className="pw-check bad"><TriangleAlert size={18} /><span>{k("checkBad", { total: fmtMoney(model.total) })}</span></section>}
      <div className="pw-table-wrap">
        <table className="pw-table pw-cons-table">
          <thead><tr>
            <Th id="name" num={false}>{kind === "card" ? k("col.card") : k("col.project")}</Th>
            <Th id="fuel" cls="pw-hide-sm">{k("col.fuel")}</Th>
            <Th id="services" cls="pw-hide-sm">{k("col.services")}</Th>
            <Th id="total">{k("col.total")}</Th>
            <Th id="avg">{k("col.avg")}</Th>
            <Th id="week" cls="pw-hide-sm">{k("col.week")}</Th>
            <Th id="month" cls="pw-hide-sm">{k("col.month")}</Th>
            <Th id="share" cls="pw-hide-sm">{k("col.share")}</Th>
            {whoPays && <Th id="company" cls="pw-hide-sm">{k("col.company")}</Th>}
            {whoPays && <Th id="advances" cls="pw-hide-sm">{k("col.advances")}</Th>}
          </tr></thead>
          <tbody>
            {rows.map(r => {
              const isOpen = open === r.key;
              const toggle = () => setOpen(isOpen ? null : r.key);
              return (
                <Fragment key={r.key}>
                  <tr className={`pw-row-link${r.kind === "none" ? " pw-cons-none" : ""}`} tabIndex={0} aria-expanded={isOpen} onClick={toggle}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}>
                    <td>
                      <ChevronDown size={14} className={`pw-chev${isOpen ? " open" : ""}`} />{" "}
                      <b dir={r.kind === "none" ? undefined : "ltr"}>{name(r)}</b>
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}{r.serviceCount ? ` · ${r.serviceCount} ${k("col.services")}` : ""}</span>
                    </td>
                    <td className="num-cell pw-hide-sm">{fmtMoney(r.fuel)}</td>
                    <td className="num-cell pw-hide-sm">{fmtMoney(r.services)}</td>
                    <td className="num-cell"><b>{fmtMoney(r.total)}</b></td>
                    <td className="num-cell">{fmtMoney(r.avg)}</td>
                    <td className="num-cell pw-hide-sm">{fmtMoney(r.week)}</td>
                    <td className="num-cell pw-hide-sm">{fmtMoney(r.month)}</td>
                    <td className="num-cell pw-hide-sm">{pct(r.share)}</td>
                    {whoPays && <td className="num-cell pw-hide-sm">{fmtMoney(r.company)}</td>}
                    {whoPays && <td className="num-cell pw-hide-sm">{fmtMoney(r.advances)}</td>}
                  </tr>
                  {isOpen && (
                    <tr className="pw-cons-detail"><td colSpan={cols}>
                      <h4>{k("row.daily")}</h4>
                      <DailyBars days={rowDaily(r, w)} />
                      {r.invoices.length > 0 && <><h4>{k("row.invoices")}</h4><InvoiceTable list={r.invoices} show={["branch", "person"]} /></>}
                      {r.serviceList.length > 0 && <><h4>{k("row.services")}</h4><ServiceRows list={r.serviceList} /></>}
                      {pageOf(r) && <p><button type="button" className="btn" onClick={() => navigate(link(pageOf(r)))}>{k("row.open")}</button></p>}
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot><tr>
            <td>{k("totalRow")} {ok && <CircleCheck size={14} className="pw-cons-ok" aria-label="OK" />}</td>
            <td className="num-cell pw-hide-sm">{fmtMoney(data.totals.fuel)}</td>
            <td className="num-cell pw-hide-sm">{fmtMoney(data.totals.services)}</td>
            <td className="num-cell"><b>{fmtMoney(data.totals.total)}</b></td>
            <td className="num-cell">{fmtMoney(data.totals.avg)}</td>
            <td className="num-cell pw-hide-sm">{fmtMoney(data.totals.week)}</td>
            <td className="num-cell pw-hide-sm">{fmtMoney(data.totals.month)}</td>
            <td className="num-cell pw-hide-sm">{model.total ? "100.0%" : "—"}</td>
            {whoPays && <td className="pw-hide-sm" />}
            {whoPays && <td className="pw-hide-sm" />}
          </tr></tfoot>
        </table>
      </div>
      <p className="muted pw-cons-small" dir="auto">{fmtDate(w.from, lang)} – {fmtDate(w.to, lang)}</p>
    </>
  );
}

function ServiceRows({ list }) {
  const { t, lang } = useLang();
  const k = (key) => t(`petroWallet.cons.svc.${key}`);
  return (
    <div className="pw-table-wrap">
      <table className="pw-table">
        <thead><tr><th>{k("date")}</th><th>{k("receipt")}</th><th>{k("type")}</th><th className="num-cell">{k("total")}</th></tr></thead>
        <tbody>{list.map(x => (
          <tr key={x.id}><td className="pw-nowrap">{fmtDate(x.date, lang)}</td><td dir="ltr">{x.receipt || "—"}</td>
            <td>{t(`petroWallet.svc.types.${x.type === "oil_change" ? "oil_change" : "other"}`)}</td>
            <td className="num-cell">{fmtMoney(x.total)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

// A row's daily consumption: one bar per day (fuel, services on top), zero days included.
function DailyBars({ days }) {
  const { t, lang } = useLang();
  const H = 110; const BW = 14; const GAP = 3; const PAD = 14;   // room for the first and last date labels
  const max = Math.max(...days.map(d => d.total), 0) || 1;
  const width = Math.max(days.length * (BW + GAP) + PAD * 2, 200);
  return (
    <div className="pw-cons-chart" dir="ltr">
      <svg viewBox={`0 0 ${width} ${H + 18}`} width={width} height={H + 18} role="img"
        aria-label={t("petroWallet.cons.row.daily")}>
        {days.map((d, i) => {
          const x = PAD + i * (BW + GAP);
          const hf = (d.fuel / max) * H; const hs = (d.services / max) * H;
          const tip = t("petroWallet.cons.row.dayTip", { date: fmtDate(d.date, lang), total: fmtMoney(d.total) });
          return (
            <g key={d.date}>
              <title>{tip}</title>
              <rect x={x} y={0} width={BW} height={H} fill="transparent" />
              <rect x={x} y={H - hf} width={BW} height={hf} className="pw-cons-bar-fuel" rx={2} />
              {hs > 0 && <rect x={x} y={H - hf - hs} width={BW} height={hs} className="pw-cons-bar-svc" rx={2} />}
              {(i === 0 || i === days.length - 1 || d.date.endsWith("-01") || d.date.endsWith("-15")) && (
                <text x={x + BW / 2} y={H + 13} textAnchor="middle" className="pw-cons-axis">{d.date.slice(8)}/{d.date.slice(5, 7)}</text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="pw-cons-legend">
        <span><i className="pw-cons-bar-fuel" /> {t("petroWallet.cons.row.fuelBar")}</span>
        <span><i className="pw-cons-bar-svc" /> {t("petroWallet.cons.row.servicesBar")}</span>
      </div>
    </div>
  );
}
