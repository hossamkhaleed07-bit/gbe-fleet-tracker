// Consumption: how fast the wallet is spent, per card (cards only) and per project (every
// invoice once), for a window (last 7 / 30 days, this / last month, custom); the estimated
// budget for the next days (rate of the last 7 or 30 days x days) and the recharge it needs.
// Opened from the "Current balance" card.  Numbers: lib/petroConsumption.js; the Excel file
// (same model): lib/petroConsumptionExport.js; unmapped cards/branches: ./Mapping.jsx.
import { Fragment, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, CircleCheck, Download, Link2, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { fmtDate, fmtMoney, fmtWhole } from "../../lib/petroWallet";
import {
  BASES, DEFAULT_BASIS, MAX_BUDGET_DAYS, WINDOWS, budgetDefaultDays, budgetModel, consumptionModel, consumptionWindow, rowDaily,
  saveBasis, saveWindow, savedBasis, savedWindow,
} from "../../lib/petroConsumption";
import { downloadConsumptionWorkbook } from "../../lib/petroConsumptionExport";
import { DetailHead, Empty, InvoiceTable, WaitForInvoices, useWallet } from "./shared";

const riyadhNow = () => `${new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ")} (Riyadh)`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

export default function PetroWalletConsumption() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { all, services, summary: s, userEmail, link, mapping, resolver } = useWallet();
  const k = (key, vars) => t(`petroWallet.cons.${key}`, vars);
  const day = (d) => fmtDate(d, lang);

  const [win, setWin] = useState(savedWindow);
  const [basis, setBasisState] = useState(savedBasis);
  const defaultDays = budgetDefaultDays(s.today);
  const [daysText, setDaysText] = useState(String(defaultDays));
  const [tab, setTab] = useState("project");
  const [whoPays, setWhoPays] = useState(false);
  const [busy, setBusy] = useState(false);

  const ctx = { today: s.today, loadedTo: s.invoices_loaded_to, openingDate: s.opening_date };
  const w = useMemo(() => consumptionWindow(win.key, { ...ctx, from: win.from, to: win.to }),
    [win, ctx.today, ctx.loadedTo, ctx.openingDate]); // eslint-disable-line react-hooks/exhaustive-deps
  const model = useMemo(() => (all ? consumptionModel({ all, services: services || [], window: w, resolver }) : null), [all, services, w, resolver]);
  const budget = useMemo(() => (all ? budgetModel({ all, services: services || [], resolver, basis, days: daysText, balance: s.balance, ...ctx }) : null),
    [all, services, resolver, basis, daysText, s.balance, ctx.today, ctx.loadedTo, ctx.openingDate]); // eslint-disable-line react-hooks/exhaustive-deps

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
      await downloadConsumptionWorkbook({ model, budget, balance: s.balance, loadedTo: s.invoices_loaded_to, today: s.today }, { by: userEmail, at: riyadhNow() });
    } finally { setBusy(false); }
  }

  const basisName = (b) => k(`budget.${b}`);
  const sourceNote = mapping.error ? k("source.error") : k(`source.${resolver.source}`);
  const nm = model.notMapped;
  const label = (r) => (r.kind === "service" ? k("svcNoProject") : r.name || k("emptyBranch"));

  return (
    <>
      <DetailHead title={k("title")} sub={k("sub")} noRange>
        <button type="button" className="btn pw-export" onClick={exportXlsx} disabled={busy || !model.window.days}>
          <Download size={15} /> {busy ? k("exporting") : k("export")}
        </button>
      </DetailHead>

      {/* not mapped: never hidden */}
      {!model.allMapped && (
        <section className="pw-card pw-cons-banner" role="alert">
          <div className="pw-cons-banner-head">
            <TriangleAlert size={20} />
            <div>
              <b>{k("unmapped.title", { n: nm.list.length, amount: fmtMoney(nm.total) })}</b>
              <p>{k("unmapped.sub", { projects: fmtMoney(model.byProject.totals.total + model.supervisor.total), wallet: fmtMoney(model.total), diff: fmtMoney(nm.total) })}</p>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => navigate(link("mapping"))}><Link2 size={15} /> {k("unmapped.action")}</button>
          </div>
          <ul className="pw-cons-unmapped">
            {nm.list.map(r => (
              <li key={r.key}><b dir="ltr">{label(r)}</b> <span className="muted">{k(`map.cls.${r.kind === "service" ? "service" : r.kind}`)} · {t("petroWallet.pg.inv.count", { n: r.count + r.serviceCount })}</span> <span className="num">{fmtMoney(r.total)}</span></li>
            ))}
          </ul>
        </section>
      )}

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

      {/* estimated budget */}
      <Budget budget={budget} basis={basis} setBasis={setBasis} basisName={basisName} daysText={daysText} setDaysText={setDaysText}
        defaultDays={defaultDays} exportXlsx={exportXlsx} busy={busy} />

      {/* tables */}
      <section className="pw-card">
        <header className="pw-card-head pw-cons-head">
          <div className="pw-tabs" role="tablist">
            {["project", "card"].map(x => (
              <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? "active" : undefined} onClick={() => setTab(x)}>{k(`tabs.${x}`)}</button>
            ))}
          </div>
          <label className="pw-cons-toggle"><input type="checkbox" checked={whoPays} onChange={e => setWhoPays(e.target.checked)} /> {k("whoPays")}</label>
        </header>
        {tab === "card"
          ? <RateTable model={model} data={model.byCard} kind="card" whoPays={whoPays} w={w}
            out={{ label: k("offCard"), sub: model.offCard.names.length ? model.offCard.names.map(n => n || k("emptyBranch")).join(" · ") : null, ...model.offCard }} />
          : <RateTable model={model} data={model.byProject} kind="project" whoPays={whoPays} w={w} sup={model.supervisor}
            out={{ label: k("notMapped"), sub: nm.list.map(label).join(" · ") || null, ...nm }} />}
        {tab === "project" && <p className="muted pw-cons-small">{sourceNote}</p>}
      </section>
    </>
  );
}

function Budget({ budget: b, basis, setBasis, basisName, daysText, setDaysText, defaultDays, exportXlsx, busy }) {
  const { t, lang } = useLang();
  const k = (key, vars) => t(`petroWallet.cons.budget.${key}`, vars);
  const day = (d) => fmtDate(d, lang);
  const [view, setView] = useState("project");
  const fc = b.basis;
  const rows = view === "project" ? b.projects : b.cards;
  const out = view === "project" ? b.notMapped : b.offCard;
  const outLabel = t(`petroWallet.cons.${view === "project" ? "notMapped" : "offCard"}`);
  return (
    <section className="pw-card pw-cons-budget">
      <header className="pw-card-head">
        <div><h3>{k("title")}</h3><p>{k("sub")}</p></div>
        <button type="button" className="btn pw-export" onClick={exportXlsx} disabled={busy}><Download size={15} /> {k("export")}</button>
      </header>
      <div className="pw-cons-budget-controls">
        <label className="pw-cons-days">{k("days")}
          <input type="number" inputMode="numeric" min={0} max={MAX_BUDGET_DAYS} value={daysText} onChange={e => setDaysText(e.target.value)} />
        </label>
        {daysText !== String(defaultDays)
          ? <button type="button" className="pw-link" onClick={() => setDaysText(String(defaultDays))}>{k("toMonthEnd", { n: defaultDays })}</button>
          : <span className="muted">{defaultDays ? k("monthEnd", { from: day(b.from), to: day(b.to) }) : k("monthEndsToday")}</span>}
        <div className="pw-cons-basis">
          <span className="muted">{k("basis")}</span>
          <div className="pw-seg" role="group" aria-label={k("basis")}>
            {BASES.map(x => (
              <button key={x} type="button" className={basis === x ? "on" : undefined} aria-pressed={basis === x} onClick={() => setBasis(x)}>
                {basisName(x)}{x === DEFAULT_BASIS ? ` (${t("petroWallet.cons.default")})` : ""}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="muted pw-cons-small">{k("basisFrom", { basis: basisName(fc.key), from: day(fc.from), to: day(fc.to), n: fc.days, total: fmtMoney(fc.total) })}</p>

      <dl className="pw-cons-sum">
        <div><dt>{k("rate")}</dt><dd>{fmtMoney(b.rate)}</dd></div>
        <div><dt>{k("estimate", { n: b.days })}</dt><dd><b>{fmtMoney(b.budget)}</b></dd></div>
        {b.notLoadedDays > 0 && <div><dt>{k("notLoaded", { n: b.notLoadedDays })}</dt><dd>{fmtMoney(b.notLoaded)}</dd></div>}
        <div><dt>{k("balance")}</dt><dd>{fmtMoney(b.balance)}</dd></div>
        <div className={b.covered ? "ok" : "bad"}><dt>{k("recharge")}</dt><dd><b>{fmtMoney(b.recharge)}</b>{b.covered && <small> · {k("covered")}</small>}</dd></div>
        <div><dt>{k("lasts")}</dt><dd className="pw-cons-lasts">{b.daysLeft == null ? "—" : k("lastsValue", { n: Math.floor(b.daysLeft), date: day(b.runsOut) })}</dd></div>
      </dl>
      {b.notLoadedDays > 0 && <p className="muted pw-cons-small">{k("notLoadedNote", { from: day(fc.to), n: b.notLoadedDays })}</p>}
      <p className="muted pw-cons-small">{k("alertNote")}</p>

      <div className="pw-tabs pw-cons-budget-tabs" role="tablist">
        {["project", "card"].map(x => (
          <button key={x} type="button" role="tab" aria-selected={view === x} className={view === x ? "active" : undefined} onClick={() => setView(x)}>{t(`petroWallet.cons.tabs.${x}`)}</button>
        ))}
      </div>
      <div className="pw-table-wrap">
        <table className="pw-table pw-cons-table">
          <thead><tr>
            <th>{t(`petroWallet.cons.col.${view}`)}</th><th className="num-cell">{k("colRate")}</th>
            <th className="num-cell">{k("colBudget", { n: b.days })}</th><th className="num-cell pw-hide-sm">{t("petroWallet.cons.col.share")}</th>
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key}><td><b dir="ltr">{r.name}</b></td><td className="num-cell">{fmtMoney(r.rate)}</td>
                <td className="num-cell"><b>{fmtMoney(r.budget)}</b></td><td className="num-cell pw-hide-sm">{b.budget ? pct(r.budget / b.budget) : "—"}</td></tr>
            ))}
            {!rows.length && <tr><td colSpan={4} className="muted">{t("petroWallet.cons.empty")}</td></tr>}
          </tbody>
          <tfoot>
            {view === "project" && b.supervisor.total > 0 && <tr className="pw-cons-sup"><td>{t("petroWallet.cons.supervisorCards")}</td><td className="num-cell">{fmtMoney(b.supervisor.rate)}</td><td className="num-cell">{fmtMoney(b.supervisor.budget)}</td><td className="num-cell pw-hide-sm">{b.budget ? pct(b.supervisor.budget / b.budget) : "—"}</td></tr>}
            {out.total > 0 && <tr className="pw-cons-out"><td>{outLabel}</td><td className="num-cell">{fmtMoney(out.rate)}</td><td className="num-cell">{fmtMoney(out.budget)}</td><td className="num-cell pw-hide-sm">{b.budget ? pct(out.budget / b.budget) : "—"}</td></tr>}
            <tr><td>{t("petroWallet.cons.walletTotal")}</td><td className="num-cell">{fmtMoney(b.rate)}</td><td className="num-cell"><b>{fmtMoney(b.budget)}</b></td><td className="num-cell pw-hide-sm">{b.budget ? "100.0%" : "—"}</td></tr>
          </tfoot>
        </table>
      </div>
    </section>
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

// One table: cards only, or projects only.  Highest first.  Under the rows: their total, the
// supervisor cards (by project; opens per card), the one line outside them (not on a card /
// not mapped yet) and the wallet total.
const SORTS = { fuel: (r) => r.fuel, services: (r) => r.services, total: (r) => r.total };
function RateTable({ model, data, kind, whoPays, w, out, sup = null }) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { link } = useWallet();
  const k = (key, vars) => t(`petroWallet.cons.${key}`, vars);
  const [sort, setSort] = useState("total");
  const [open, setOpen] = useState(null);
  const [supOpen, setSupOpen] = useState(false);
  if (!data.rows.length && !out.total && !sup?.count) return <Empty>{k("empty")}</Empty>;

  const rows = data.rows.slice().sort((a, b) => SORTS[sort](b) - SORTS[sort](a) || a.total - b.total);
  const pageOf = (r) => (kind === "card" ? `cost/card/${encodeURIComponent(r.name)}` : null);
  const ok = kind === "card" ? model.check.byCard : model.check.byProject;
  const cols = 8 + (whoPays ? 2 : 0);
  const Th = ({ id, children, num = true, cls = "" }) => (
    <th className={`${num ? "num-cell" : ""} ${cls}`.trim()}>
      {SORTS[id] ? <button type="button" className={`pw-cons-sort${sort === id ? " on" : ""}`} onClick={() => setSort(id)}>{children}</button> : children}
    </th>
  );
  const Money = ({ r, strongTotal }) => (
    <>
      <td className="num-cell pw-hide-sm">{fmtMoney(r.fuel)}</td>
      <td className="num-cell pw-hide-sm">{fmtMoney(r.services)}</td>
      <td className="num-cell">{strongTotal ? <b>{fmtMoney(r.total)}</b> : fmtMoney(r.total)}</td>
      <td className="num-cell">{fmtMoney(r.avg)}</td>
      <td className="num-cell pw-hide-sm">{fmtMoney(r.week)}</td>
      <td className="num-cell pw-hide-sm">{fmtMoney(r.month)}</td>
    </>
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
                  <tr className="pw-row-link" tabIndex={0} aria-expanded={isOpen} onClick={toggle}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}>
                    <td>
                      <ChevronDown size={14} className={`pw-chev${isOpen ? " open" : ""}`} />{" "}
                      <b dir="ltr">{r.name}</b>
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}{r.serviceCount ? ` · ${r.serviceCount} ${k("col.services")}` : ""}</span>
                    </td>
                    <Money r={r} strongTotal />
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
          <tfoot>
            <tr>
              <td>{kind === "card" ? k("cardsTotal") : k("projectsTotal")}</td>
              <Money r={data.totals} strongTotal />
              <td className="num-cell pw-hide-sm">{pct(model.total ? data.totals.total / model.total : 0)}</td>
              {whoPays && <td className="pw-hide-sm" />}{whoPays && <td className="pw-hide-sm" />}
            </tr>
            {sup?.count > 0 && (
              <tr className="pw-cons-sup pw-row-link" tabIndex={0} aria-expanded={supOpen} onClick={() => setSupOpen(o => !o)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSupOpen(o => !o); } }}>
                <td><ChevronDown size={14} className={`pw-chev${supOpen ? " open" : ""}`} /> {k("supervisorCards")}<span className="pw-age">{k("supervisorSub", { n: sup.cards.length })}</span></td>
                <Money r={sup} strongTotal />
                <td className="num-cell pw-hide-sm">{pct(sup.share)}</td>
                {whoPays && <td className="pw-hide-sm" />}{whoPays && <td className="pw-hide-sm" />}
              </tr>
            )}
            {supOpen && sup?.cards.map(r => (
              <tr key={r.key} className="pw-sub-row">
                <td><span dir="ltr">{r.name}</span><span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}</span></td>
                <Money r={r} />
                <td className="num-cell pw-hide-sm">{pct(r.share)}</td>
                {whoPays && <td className="num-cell pw-hide-sm">{fmtMoney(r.company)}</td>}
                {whoPays && <td className="num-cell pw-hide-sm">{fmtMoney(r.advances)}</td>}
              </tr>
            ))}
            {out.total > 0 && (
              <tr className="pw-cons-out">
                <td>{out.label}{out.sub && <span className="pw-age">{out.sub}</span>}</td>
                <Money r={out} />
                <td className="num-cell pw-hide-sm">{pct(out.share)}</td>
                {whoPays && <td className="pw-hide-sm" />}{whoPays && <td className="pw-hide-sm" />}
              </tr>
            )}
            <tr className="pw-cons-wallet">
              <td>{k("walletTotal")} {ok && <CircleCheck size={14} className="pw-cons-ok" aria-label="OK" />}</td>
              <Money r={model} strongTotal />
              <td className="num-cell pw-hide-sm">{model.total ? "100.0%" : "—"}</td>
              {whoPays && <td className="pw-hide-sm" />}{whoPays && <td className="pw-hide-sm" />}
            </tr>
          </tfoot>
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
