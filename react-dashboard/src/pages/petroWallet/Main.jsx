// PetroApp Wallet summary: today's balance, the period in one line, four cards that
// open their own pages, the balance chart and at most three things to look at.
import { useNavigate } from "react-router-dom";
import { AlarmClock, ArrowLeft, ArrowRight, BadgeCheck, BookOpenCheck, FileSpreadsheet, CircleCheck, CircleHelp, Hash, Hourglass, Scale, TriangleAlert, Users, Wallet, Banknote, Fuel, Wrench } from "lucide-react";
import PetroBalanceChart from "../../components/PetroBalanceChart";
import { useLang } from "../../contexts/LanguageContext";
import { balanceSeries, fmtDate, fmtMoney, fmtWhole, periodSummary } from "../../lib/petroWallet";
import { addDays, advancesView, settledInRange, sumOf, attentionItems, inRange, rechargesView, settlementsView, costView } from "../../lib/petroWalletData";
import { useWallet, useWorkbookExport } from "./shared";
import { DEFAULT_BASIS, consumptionWindow, forecastBasis, savedBasis, savedWindow } from "../../lib/petroConsumption";

const ICONS = { recon: Scale, overdue: AlarmClock, waiting: Hourglass, noCost: TriangleAlert, noCode: Hash, codeNotAdded: Hash, settledLate: Hash, unclassified: CircleHelp };

export default function PetroWalletMain() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { summary: s, statement, entries, all, checks, range, link, services } = useWallet();
  const day = (v) => fmtDate(v, lang);
  const Arrow = lang === "ar" ? ArrowLeft : ArrowRight;

  // today's balance: never follows the filter.  The forecast uses the basis chosen on the
  // Consumption page (default: the database's 14 days, the same numbers as before); until the
  // invoices arrive it shows the database's 14-day figures.
  const basisKey = all ? savedBasis() : DEFAULT_BASIS;
  const fc = all && basisKey !== DEFAULT_BASIS
    ? forecastBasis(basisKey, { all, services: services || [], balance: s.balance, loadedTo: s.invoices_loaded_to, today: s.today, openingDate: s.opening_date,
      window: consumptionWindow(savedWindow().key, { today: s.today, loadedTo: s.invoices_loaded_to, openingDate: s.opening_date, from: savedWindow().from, to: savedWindow().to }) })
    : { key: DEFAULT_BASIS, avg: s.avg_daily_spend == null ? null : Number(s.avg_daily_spend), daysLeft: s.days_left == null ? null : Number(s.days_left), to: s.invoices_loaded_to };
  const daysLeft = fc.daysLeft;
  const threshold = Number(s.low_days_threshold);
  const balanceTone = Number(s.balance) <= 0 || s.is_low ? "bad" : daysLeft != null && daysLeft < threshold * 2 ? "warn" : "ok";

  const ps = periodSummary(statement, range.from, range.to, s.invoices_loaded_to);
  const rech = rechargesView(entries, range.from, range.to);
  // these need the invoices, which arrive a few seconds after the wallet
  const cost = all && costView(inRange(all, range.from, range.to)).grand;
  const adv = all && advancesView(all, s.today);
  // settlements from before the status history started are their own group (Accounting page)
  const settled = all && settlementsView(all.filter(i => !i.estimated), range.from, range.to);
  const xl = useWorkbookExport();
  const settledBefore = all && sumOf(settledInRange(all, range.from, range.to).before);
  const end = s.invoices_loaded_to && s.invoices_loaded_to < range.to ? s.invoices_loaded_to : range.to;
  const series = balanceSeries(statement, range.from, end);
  const thresholdAmount = s.avg_daily_spend == null ? null : Number(s.avg_daily_spend) * threshold;

  const cards = [
    { key: "recharges", to: "recharges", tone: "green", icon: <Banknote size={18} />, label: t("petroWallet.pg.main.recharges"), value: rech.total,
      lines: [t("petroWallet.pg.main.rechargesSub", { n: rech.count })] },
    { key: "spent", to: "cost", tone: "blue", icon: <Fuel size={18} />, label: t("petroWallet.pg.main.spent"), value: ps.spent,
      lines: [t("petroWallet.svc.main.fuel", { amount: fmtWhole(ps.fuel) }), t("petroWallet.svc.main.services", { amount: fmtWhole(ps.services) }),
        ...(!cost ? [] : [t("petroWallet.svc.main.fuelSplit", { company: fmtWhole(cost.company), advances: fmtWhole(cost.advances) }),
          ...(cost.unclassified ? [t("petroWallet.pg.main.spentUnclassified", { amount: fmtWhole(cost.unclassified) })] : [])])] },
    { key: "advances", to: "advances", tone: adv?.total.overdue > 0 ? "red" : "orange", icon: <Users size={18} />, label: t("petroWallet.pg.main.open"), value: adv?.total.open,
      lines: !adv ? [] : [adv.total.overdue > 0 ? t("petroWallet.pg.main.openOverdue", { amount: fmtWhole(adv.total.overdue) }) : t("petroWallet.pg.main.openNoOverdue"),
        t("petroWallet.pg.main.openSub", { n: adv.total.people })], bad: adv?.total.overdue > 0 },
    { key: "settled", to: "settlements", tone: "green", icon: <BadgeCheck size={18} />, label: t("petroWallet.pg.main.settled"), value: settled?.total,
      lines: settledBefore ? [t("petroWallet.pg.main.settledBefore", { amount: fmtWhole(settledBefore) })] : [] },
  ];

  const items = all ? attentionItems({ lastCheck: s.last_check || checks[0] || null, advances: adv, all }) : null;
  const shown = (items || []).slice(0, 3);
  const itemText = (it) => {
    switch (it.key) {
      case "recon": return t("petroWallet.pg.att.recon", { amount: fmtMoney(it.amount), date: day(it.date) });
      case "overdue": return t("petroWallet.pg.att.overdue", { amount: fmtWhole(it.amount), n: it.n });
      case "waiting": return t("petroWallet.pg.att.waiting", { n: it.n });
      case "noCost": return t("petroWallet.pg.att.noCost", { n: it.n });
      case "noCode": return t("petroWallet.pg.att.noCode", { n: it.n, amount: fmtWhole(it.amount) });
      case "codeNotAdded": return t("petroWallet.pg.att.codeNotAdded", { n: it.n, amount: fmtWhole(it.amount) });
      case "settledLate": return t("petroWallet.pg.att.settledLate", { n: it.n, codes: it.codes });
      default: return t("petroWallet.pg.att.unclassified", { n: it.n, amount: fmtWhole(it.amount) });
    }
  };

  return (
    <>
      <section className="pw-top">
        <div className={`pw-now pw-now-link tone-${balanceTone}`} role="link" tabIndex={0} title={t("petroWallet.cons.cardHint")}
          onClick={() => navigate(link("consumption"))}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate(link("consumption")); } }}>
          <div className="pw-kpi-head">
            <span className="pw-kpi-label">{t("petroWallet.ov.now.title")}</span>
            <span className="pw-now-badge">{t("petroWallet.ov.now.badge", { date: day(s.today) })}</span>
          </div>
          <div className={"pw-kpi-value pw-now-value" + (Number(s.balance) < 0 ? " neg" : "")}>
            {fmtWhole(s.balance)}<span className="pw-cur">{t("petroWallet.ov.currency")}</span>
          </div>
          <div className="pw-kpi-lines">
            {daysLeft == null ? <span className="muted">{t("petroWallet.ov.kpi.noAverage")}</span> : <>
              <span className={`pw-flag ${balanceTone}`}>{t("petroWallet.ov.kpi.enough", { n: Math.max(0, Math.floor(daysLeft)) })}</span>
              <span className="muted">{t("petroWallet.ov.kpi.runOut", { date: day(addDays(s.invoices_loaded_to || s.today, Math.floor(daysLeft))) })}</span>
            </>}
          </div>
          {fc.avg > 0 && (
            <span className="pw-now-basis">{t("petroWallet.cons.basisLine", { rate: fmtWhole(fc.avg), basis: t(`petroWallet.cons.forecast.${fc.key}`), date: day(fc.to) })}</span>
          )}
          <p className="pw-now-hint"><Wallet size={13} /> {t("petroWallet.ov.now.hint", { date: day(s.invoices_loaded_to) })}</p>
          <span className="pw-now-more">{t("petroWallet.cons.details")} <Arrow size={14} /></span>
        </div>

        <div className="pw-sum">
          <header className="pw-sum-head">
            <h3>{t("petroWallet.ov.sum.title")}</h3>
            <span className="pw-chip">{day(range.from)} – {day(range.to)}</span>
          </header>
          <div className="pw-sum-grid">
            <div className="pw-sum-item">
              <span className="pw-sum-label">{t("petroWallet.ov.sum.opening")}</span>
              <b>{fmtWhole(ps.opening)}</b>
              <small>{range.from <= s.opening_date ? t("petroWallet.ov.sum.openingStart", { date: day(s.opening_date) }) : t("petroWallet.ov.sum.openingHint", { date: day(addDays(range.from, -1)) })}</small>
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
              <small>{t("petroWallet.svc.main.sumSplit", { fuel: fmtWhole(ps.fuel), services: fmtWhole(ps.services) })}</small>
            </div>
            <i className="pw-op">=</i>
            <div className="pw-sum-item close">
              <span className="pw-sum-label">{t("petroWallet.ov.sum.closing")}</span>
              <b className={ps.closing < 0 ? "neg" : ""}>{fmtWhole(ps.closing)}</b>
              <small>{t("petroWallet.ov.sum.closingHint", { date: day(ps.partial ? s.invoices_loaded_to : range.to) })}</small>
            </div>
          </div>
          <div className="pw-sum-foot">
            <p className="pw-equation">
              <bdi dir="ltr">{fmtMoney(ps.opening)} + {fmtMoney(ps.recharged + ps.adjustments)} − {fmtMoney(ps.spent)} = <b>{fmtMoney(ps.closing)}</b></bdi> {t("petroWallet.ov.currency")}
              {ps.partial && <span className="pw-eq-note"> · {t("petroWallet.ov.sum.partial", { date: day(s.invoices_loaded_to) })}</span>}
            </p>
            <div className="pw-links">
              <button type="button" className="pw-link" onClick={() => navigate(link("statement"))}>{t("petroWallet.pg.main.toStatement")} <Arrow size={14} /></button>
              <button type="button" className="pw-link" onClick={() => navigate(link("checks"))}>{t("petroWallet.pg.main.toChecks")} <Arrow size={14} /></button>
              <button type="button" className="pw-link" onClick={() => navigate(link("services"))}><Wrench size={14} /> {t("petroWallet.svc.main.toServices", { n: ps.serviceCount })} <Arrow size={14} /></button>
              <button type="button" className="pw-link" onClick={() => navigate(link("accounting"))}><BookOpenCheck size={14} /> {t("petroWallet.pg.main.toAccounting")} <Arrow size={14} /></button>
              <button type="button" className="btn pw-export" onClick={xl.run} disabled={!xl.ready || xl.busy} title={t("petroWallet.pg.main.workbookHint")}>
                <FileSpreadsheet size={15} /> {xl.busy ? t("petroWallet.pg.acc.exporting") : !xl.ready ? t("petroWallet.pg.loadingInvoices") : t("petroWallet.pg.acc.workbook")}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="pw-kpis">
        {cards.map(k => (
          <button key={k.key} type="button" className={`pw-kpi pw-kpi-link tone-${k.tone}`} onClick={() => navigate(link(k.to))}>
            <div className="pw-kpi-head">
              <span className="pw-kpi-label">{k.label}</span>
              <span className={`pw-kpi-icon ${k.tone}`}>{k.icon}</span>
            </div>
            <div className="pw-kpi-value">{k.value == null ? <span className="pw-skel" /> : <>{fmtWhole(k.value)}<span className="pw-cur">{t("petroWallet.ov.currency")}</span></>}</div>
            <div className="pw-kpi-lines">
              {k.lines.map((l, i) => <span key={i} className={i === 0 && k.bad ? "pw-flag bad" : "muted"}>{l}</span>)}
            </div>
            <span className="pw-kpi-more">{t("petroWallet.pg.main.details")} <Arrow size={14} /></span>
          </button>
        ))}
      </section>

      <section className="pw-card">
        <header className="pw-card-head">
          <div><h3>{t("petroWallet.ov.chart.title")}</h3><p>{t("petroWallet.ov.chart.sub")}</p></div>
        </header>
        <PetroBalanceChart points={series.points} recharges={series.recharges} threshold={thresholdAmount} lang={lang}
          thresholdLabel={t("petroWallet.ov.chart.threshold", { n: threshold })} emptyText={t("petroWallet.ov.chart.empty")}
          rechargeLabel={(amount) => t("petroWallet.ov.chart.recharge", { amount })} />
      </section>

      <section className="pw-card">
        <header className="pw-card-head">
          <div><h3>{t("petroWallet.ov.attention.title")}</h3><p>{t("petroWallet.ov.attention.sub")}</p></div>
          {items?.length > 0 && <span className="pw-count">{items.length}</span>}
        </header>
        {!items ? <div className="wlt-empty">{t("petroWallet.pg.loadingInvoices")}</div> : !items.length ? <div className="pw-allgood"><CircleCheck size={18} /> {t("petroWallet.ov.attention.allGood")}</div> : (
          <ul className="pw-issues">
            {shown.map(it => {
              const Icon = ICONS[it.key] || TriangleAlert;
              return (
                <li key={it.key} className={`pw-issue ${it.tone}`}>
                  <span className="pw-issue-icon"><Icon size={18} /></span>
                  <div className="pw-issue-text"><b>{itemText(it)}</b></div>
                  <button type="button" className="btn pw-issue-btn" onClick={() => navigate(link(it.to))}>{t("petroWallet.pg.att.open")}</button>
                </li>
              );
            })}
          </ul>
        )}
        {items?.length > 3 && <p className="wlt-note">{t("petroWallet.pg.att.more", { n: items.length - 3 })}</p>}
      </section>
    </>
  );
}
