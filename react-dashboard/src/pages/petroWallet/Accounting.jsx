// Accounting statement, grouped so it reads in one screen:
//   1. the three equations in one row, each with its check;
//   2. the period in five lines (opening, in, out, closing) and the settlements as a note;
//   3. the ledger per day (or week / month); a row opens what it is made of;
//   4. cost breakdown, settlements before tracking and journal entries, folded.
// Only "Not Required" is company cost; advances are a receivable until settled.
import { Fragment, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, CircleCheck, FileSpreadsheet, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { fmtDate, fmtMoney, fmtMonth } from "../../lib/petroWallet";
import {
  LEDGER_GROUPINGS, accountingView, companyCostView, groupDetail, groupLedger, groupTotals, servicesView, settlementsView, walletLedger,
} from "../../lib/petroWalletData";
import { DetailHead, Empty, Person, WaitForInvoices, rowLink, useWallet, useWorkbookExport } from "./shared";

const Ok = ({ ok }) => (ok ? <CircleCheck size={15} className="pw-ok-ico" /> : <TriangleAlert size={15} className="pw-bad-ico" />);
const Amt = ({ v }) => (v ? <>{fmtMoney(v)}</> : <span className="muted">—</span>);

// One equation, on one line.
function EqChip({ title, parts, ok, diff }) {
  const { t } = useLang();
  return (
    <div className={`pw-eq-chip ${ok ? "ok" : "bad"}`} title={ok ? t("petroWallet.pg.acc.closes") : t("petroWallet.pg.acc.off", { amount: fmtMoney(diff) })}>
      <span className="pw-eq-chip-title"><Ok ok={ok} /> {title}</span>
      <bdi dir="ltr" className="pw-eq-chip-math">{parts}</bdi>
    </div>
  );
}

// What one ledger row (a day, week or month) is made of.
function GroupDetail({ g, by }) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { link } = useWallet();
  const d = groupDetail(g);
  const c = d.company;
  return (
    <div className="pw-group-detail">
      <div>
        <h5>{t("petroWallet.pg.acc.detail.recharges")}</h5>
        {!d.recharges.length ? <p className="muted">{t("petroWallet.pg.acc.detail.none")}</p> : (
          <ul>{d.recharges.map(r => (
            <li key={r.key}><span dir="ltr">{r.ref || "—"}</span>{by !== "day" && <span className="pw-age">{fmtDate(r.date, lang)}</span>}
              {r.type === "adjustment" && <span className="pw-age">{t("petroWallet.pg.acc.type.adjustment")}</span>}<b>{fmtMoney(r.amount)}</b></li>
          ))}</ul>
        )}
      </div>
      <div>
        <h5>{t("petroWallet.pg.acc.detail.company")}</h5>
        {d.services.length > 0 && (
          <ul>{d.services.map(r => (
            <li key={r.key}><span>{t("petroWallet.svc.services")} <span dir="ltr">{r.ref}</span></span><span className="pw-age" dir="ltr">{r.plate}</span><b>{fmtMoney(r.amount)}</b></li>
          ))}</ul>
        )}
        {!c.count ? (!d.services.length && <p className="muted">{t("petroWallet.pg.acc.detail.none")}</p>) : (
          <ul>
            {[...c.projects, ...c.other].map(p => <li key={`p${p.branch}`}><span>{p.branch || t("petroWallet.pg.cost.emptyBranch")}</span><span className="pw-age">{t("petroWallet.pg.inv.count", { n: p.count })}</span><b>{fmtMoney(p.total)}</b></li>)}
            {c.cards.map(k => (
              <li key={`c${k.card}`}><span className="pw-code" dir="ltr">{k.card}</span>
                <span className="pw-age">{[k.sup && `SUP ${fmtMoney(k.sup)}`, k.da && `DA ${fmtMoney(k.da)}`, k.other && `${t("petroWallet.pg.acc.otherUse")} ${fmtMoney(k.other)}`].filter(Boolean).join(" · ")}</span>
                <b>{fmtMoney(k.total)}</b></li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h5>{t("petroWallet.pg.acc.detail.advances")}</h5>
        {!d.people.length ? <p className="muted">{t("petroWallet.pg.acc.detail.none")}</p> : (
          <ul className="pw-scroll-list">{d.people.map(p => (
            <li key={p.key}><Person p={p} /><span className="pw-age">{t("petroWallet.pg.inv.count", { n: p.count })}</span><b>{fmtMoney(p.total)}</b></li>
          ))}</ul>
        )}
      </div>
      <div>
        <h5>{t("petroWallet.pg.acc.detail.settlements")}</h5>
        {!d.settlements.length ? <p className="muted">{t("petroWallet.pg.acc.detail.none")}</p> : (
          <ul className="pw-scroll-list">{d.settlements.map(s => (
            <li key={s.key}>{s.code ? <span className="pw-code" dir="ltr">{s.code}</span> : <span className="pw-pill warn">{t("petroWallet.pg.set.noCode")}</span>}
              {s.before && <span className="pw-pill pw-pill-sm">{t("petroWallet.pg.acc.type.settledBefore")}</span>}
              <span className="pw-age">{t("petroWallet.pg.inv.count", { n: s.count })}</span><b>{fmtMoney(s.total)}</b></li>
          ))}</ul>
        )}
      </div>
      {by === "day" && g.invoices > 0 && (
        <p className="pw-group-foot">
          <button type="button" className="pw-link" onClick={() => navigate(link(`statement/${g.key}`))}>{t("petroWallet.pg.acc.viewInvoices", { n: g.invoices })}</button>
        </p>
      )}
    </div>
  );
}

export default function PetroWalletAccounting() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { all, statement, summary: s, range, link, services } = useWallet();
  const xl = useWorkbookExport();
  const [by, setBy] = useState("day");
  const [open, setOpen] = useState(() => new Set());
  const exportBtn = (
    <button type="button" className="btn pw-export" onClick={xl.run} disabled={!xl.ready || xl.busy}>
      <FileSpreadsheet size={15} /> {xl.busy ? t("petroWallet.pg.acc.exporting") : t("petroWallet.pg.acc.workbook")}
    </button>
  );
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.acc.title")} />;

  const acc = accountingView({ all, statement, from: range.from, to: range.to, loadedTo: s.invoices_loaded_to });
  const { wallet: w, spent: sp, advances: ad } = acc;
  const ledger = walletLedger({ all, statement, from: range.from, to: range.to, opening: w.opening, advancesStart: ad.start });
  const groups = groupLedger(ledger, by);
  const tot = groupTotals(groups);
  const cost = companyCostView(acc.list, acc.ps.days);
  const before = settlementsView(acc.before, range.from, range.to);
  const costOk = Math.round((cost.projectTotal + cost.otherTotal + cost.cardTotals.total - sp.company) * 100) === 0;
  const m = (v) => fmtMoney(v);
  const day = (d) => fmtDate(d, lang);
  const groupLabel = (g) => (by === "month" ? fmtMonth(Number(g.key.slice(0, 4)), Number(g.key.slice(5, 7)), lang)
    : by === "week" ? `${day(g.from)} – ${day(g.to)}` : day(g.key));
  const toggle = (k) => setOpen(o => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const pickBy = (k) => { setBy(k); setOpen(new Set()); };
  const byLabel = { day: t("petroWallet.pg.acc.by.day"), week: t("petroWallet.pg.acc.by.week"), month: t("petroWallet.pg.acc.by.month") };
  const hasUnclassified = tot.unclassified !== 0;
  const hasServices = tot.services !== 0 || sp.services !== 0;
  const svc = servicesView(services || [], range.from, range.to);
  const cols = 7 + (hasUnclassified ? 1 : 0) + (hasServices ? 1 : 0);

  const journal = [
    { key: "rech", what: t("petroWallet.pg.acc.jr.recharge"), dr: t("petroWallet.pg.acc.acct.wallet"), cr: t("petroWallet.pg.acc.acct.bank"), amount: w.recharges },
    { key: "fuel", what: t("petroWallet.pg.acc.jr.company"), dr: t("petroWallet.pg.acc.acct.fuel"), cr: t("petroWallet.pg.acc.acct.wallet"), amount: sp.company },
    { key: "svc", what: t("petroWallet.svc.jrService"), dr: t("petroWallet.svc.jrAccount"), cr: t("petroWallet.pg.acc.acct.wallet"), amount: sp.services },
    { key: "adv", what: t("petroWallet.pg.acc.jr.advance"), dr: t("petroWallet.pg.acc.acct.receivable"), cr: t("petroWallet.pg.acc.acct.wallet"), amount: sp.issued },
    { key: "set", what: t("petroWallet.pg.acc.jr.settled"), dr: t("petroWallet.pg.acc.acct.bankOrSalary"), cr: t("petroWallet.pg.acc.acct.receivable"), amount: ad.settled },
  ];

  return (
    <>
      <DetailHead title={t("petroWallet.pg.acc.title")} sub={t("petroWallet.pg.acc.sub")}>{exportBtn}</DetailHead>

      {/* 1. the three equations */}
      <section className="pw-eq-row">
        <EqChip title={t("petroWallet.pg.acc.eq1")} ok={w.ok} diff={w.calc - w.closing} parts={<>{m(w.opening)} + {m(w.recharges)} − {m(w.spent)} = <b>{m(w.closing)}</b></>} />
        <EqChip title={t("petroWallet.pg.acc.eq2")} ok={sp.ok} diff={sp.total - sp.sum} parts={<>{m(sp.total)} = {m(sp.company)} + {m(sp.issued)}{hasServices ? <> + {m(sp.services)}</> : null}</>} />
        <EqChip title={t("petroWallet.pg.acc.eq3")} ok={ad.ok} diff={ad.calc - ad.end}
          parts={<>{m(ad.start)} + {m(ad.issued)} − {m(ad.settled)}{ad.settledBefore ? <> − {m(ad.settledBefore)}*</> : null} = <b>{m(ad.end)}</b></>} />
      </section>
      {(ad.settledBefore > 0 || !sp.ok) && (
        <p className="pw-eq-foot">
          {ad.settledBefore > 0 && <>* {t("petroWallet.pg.acc.beforeNote")} </>}
          {!sp.ok && sp.unclassified !== 0 && t("petroWallet.pg.acc.unclassifiedNote")}
        </p>
      )}

      {/* 2. the period in five lines */}
      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.acc.summary")}</h3></div><span className="pw-chip">{day(range.from)} – {day(range.to)}</span></header>
        <table className="pw-table pw-summary-table">
          <tbody>
            <tr className="pw-sum-row"><td>{t("petroWallet.pg.acc.opening")}</td><td /><td className="num-cell"><b>{m(w.opening)}</b></td></tr>
            <tr><td><span className="pw-dir in">+</span>{t("petroWallet.pg.acc.cardRecharges")}{w.adjustments ? <span className="pw-age">{t("petroWallet.pg.acc.withAdj", { amount: m(w.adjustments) })}</span> : null}</td>
              <td className="pw-nowrap muted">{t("petroWallet.pg.acc.in")}</td><td className="num-cell pw-green">{m(w.recharges)}</td></tr>
            <tr><td><span className="pw-dir out">−</span>{t("petroWallet.pg.acc.company")}</td><td className="pw-nowrap muted">{t("petroWallet.pg.acc.out")}</td><td className="num-cell">{m(sp.company)}</td></tr>
            <tr><td><span className="pw-dir out">−</span>{t("petroWallet.pg.acc.newAdvances")}</td><td className="pw-nowrap muted">{t("petroWallet.pg.acc.out")}</td><td className="num-cell">{m(sp.issued)}</td></tr>
            <tr><td><span className="pw-dir out">−</span>{t("petroWallet.svc.services")}<span className="pw-age">{t("petroWallet.svc.count", { n: sp.serviceCount })}</span></td><td className="pw-nowrap muted">{t("petroWallet.pg.acc.out")}</td><td className="num-cell">{m(sp.services)}</td></tr>
            {hasUnclassified && <tr><td><span className="pw-dir out">−</span>{t("petroWallet.pg.acc.unclassified")}</td><td className="pw-nowrap muted">{t("petroWallet.pg.acc.out")}</td><td className="num-cell">{m(sp.unclassified)}</td></tr>}
            <tr className="pw-sum-row"><td>{t("petroWallet.pg.acc.closingBalance")}</td><td /><td className={"num-cell" + (w.closing < 0 ? " neg" : "")}><b>{m(w.closing)}</b></td></tr>
          </tbody>
        </table>
        <p className="wlt-note">
          {t("petroWallet.pg.acc.settledNote", { amount: m(ad.settled), n: ad.settledCount })}
          {ad.settledBefore > 0 && <> · {t("petroWallet.pg.acc.settledBeforeNote", { amount: m(ad.settledBefore), n: ad.beforeCount })}</>}
          {" · "}{t("petroWallet.pg.acc.advancesNow", { start: m(ad.start), end: m(ad.end) })}
        </p>
      </section>

      {/* 3. the ledger, grouped */}
      <section className="pw-card">
        <header className="pw-card-head">
          <div><h3>{t("petroWallet.pg.acc.ledger")}</h3><p>{t("petroWallet.pg.acc.ledgerSub")}</p></div>
          <div className="pw-seg" role="group" aria-label={t("petroWallet.pg.acc.groupBy")}>
            {LEDGER_GROUPINGS.map(k => <button key={k} type="button" className={by === k ? "on" : ""} aria-pressed={by === k} onClick={() => pickBy(k)}>{byLabel[k]}</button>)}
          </div>
        </header>
        {!groups.length ? <Empty>{t("petroWallet.pg.acc.noMoves")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table pw-ledger">
              <thead><tr>
                <th>{byLabel[by]}</th>
                <th className="num-cell">{t("petroWallet.pg.acc.recharges")}</th>
                <th className="num-cell">{t("petroWallet.pg.acc.company")}</th>
                <th className="num-cell">{t("petroWallet.pg.acc.issued")}</th>
                {hasServices && <th className="num-cell">{t("petroWallet.svc.services")}</th>}
                {hasUnclassified && <th className="num-cell">{t("petroWallet.pg.acc.unclassified")}</th>}
                <th className="num-cell">{t("petroWallet.pg.acc.settled")}</th>
                <th className="num-cell">{t("petroWallet.pg.acc.balance")}</th>
                <th className="num-cell">{t("petroWallet.pg.acc.advBalance")}</th>
              </tr></thead>
              <tbody>
                <tr className="pw-led-opening">
                  <td>{t("petroWallet.pg.acc.opening")}</td><td colSpan={cols - 3} />
                  <td className="num-cell"><b>{m(w.opening)}</b></td><td className="num-cell">{m(ad.start)}</td>
                </tr>
                {groups.map(g => {
                  const isOpen = open.has(g.key);
                  return (
                    <Fragment key={g.key}>
                      <tr {...rowLink(() => toggle(g.key))} aria-expanded={isOpen} className={"pw-row-link" + (isOpen ? " pw-selected" : "")}>
                        <td className="pw-nowrap"><ChevronDown size={14} className={"pw-chev" + (isOpen ? " open" : "")} /> <b>{groupLabel(g)}</b></td>
                        <td className="num-cell pw-green"><Amt v={g.recharges} /></td>
                        <td className="num-cell"><Amt v={g.company} /></td>
                        <td className="num-cell"><Amt v={g.issued} /></td>
                        {hasServices && <td className="num-cell"><Amt v={g.services} /></td>}
                        {hasUnclassified && <td className="num-cell"><Amt v={g.unclassified} /></td>}
                        <td className="num-cell">
                          <Amt v={g.settled} />
                          {g.settledBefore > 0 && <span className="pw-age" title={t("petroWallet.pg.acc.beforeNote")}>{t("petroWallet.pg.acc.plusBefore", { amount: m(g.settledBefore) })}</span>}
                        </td>
                        <td className={"num-cell" + (g.balance < 0 ? " neg" : "")}><b>{m(g.balance)}</b></td>
                        <td className="num-cell">{m(g.advBalance)}</td>
                      </tr>
                      {isOpen && <tr className="pw-group-row"><td colSpan={cols}><GroupDetail g={g} by={by} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot><tr>
                <td>{t("petroWallet.pg.total")}</td>
                <td className="num-cell">{m(tot.recharges)}</td>
                <td className="num-cell">{m(tot.company)}</td>
                <td className="num-cell">{m(tot.issued)}</td>
                {hasServices && <td className="num-cell">{m(tot.services)}</td>}
                {hasUnclassified && <td className="num-cell">{m(tot.unclassified)}</td>}
                <td className="num-cell">{m(tot.settled)}{tot.settledBefore > 0 && <span className="pw-age">{t("petroWallet.pg.acc.plusBefore", { amount: m(tot.settledBefore) })}</span>}</td>
                <td className="num-cell">{m(ledger.closing)}</td>
                <td className="num-cell">{m(ledger.advancesEnd)}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
        <p className="wlt-note">{t("petroWallet.pg.acc.ledgerNote")}</p>
      </section>

      {/* 4. folded */}
      <details className="pw-card pw-fold">
        <summary><span><b>{t("petroWallet.pg.acc.costBreakdown")}</b><small>{t("petroWallet.pg.acc.companyNote")}</small></span>
          <span className="pw-chip">{m(cost.total)}</span><ChevronDown size={16} className="pw-chev" /></summary>
        <section className="pw-mini-kpis four">
          <div><span>{t("petroWallet.pg.acc.company")}</span><b>{m(cost.total)}</b><small>{t("petroWallet.pg.inv.count", { n: cost.count.toLocaleString("en-US") })}</small></div>
          <div><span>{t("petroWallet.pg.acc.perDay")}</span><b>{cost.perDay == null ? "—" : m(cost.perDay)}</b><small>{t("petroWallet.pg.acc.days", { n: cost.days })}</small></div>
          <div><span>{t("petroWallet.pg.acc.drivers")}</span><b>{cost.drivers}</b><small>{t("petroWallet.pg.acc.driversHint")}</small></div>
          <div><span>{t("petroWallet.pg.acc.perDriver")}</span><b>{cost.perDriver == null ? "—" : m(cost.perDriver)}</b></div>
        </section>
        <div className="pw-fold-grid">
          <div>
            <h4>{t("petroWallet.pg.acc.costProjects")}</h4>
            {!cost.projects.length && !cost.other.length ? <Empty>{t("petroWallet.pg.acc.noCompany")}</Empty> : (
              <table className="pw-table">
                <thead><tr><th>{t("petroWallet.pg.inv.branch")}</th><th className="num-cell">{t("petroWallet.pg.cost.invoices")}</th><th className="num-cell">{t("petroWallet.pg.acc.company")}</th></tr></thead>
                <tbody>
                  {cost.projects.map(p => <tr key={p.branch}><td><b>{p.branch}</b></td><td className="num-cell">{p.count}</td><td className="num-cell">{m(p.total)}</td></tr>)}
                  {cost.other.map(p => <tr key={`o${p.branch}`}><td>{p.branch || t("petroWallet.pg.cost.emptyBranch")} <span className="pw-age">{t("petroWallet.pg.acc.otherGroup")}</span></td><td className="num-cell">{p.count}</td><td className="num-cell">{m(p.total)}</td></tr>)}
                </tbody>
                <tfoot><tr><td colSpan={2}>{t("petroWallet.pg.total")}</td><td className="num-cell">{m(cost.projectTotal + cost.otherTotal)}</td></tr></tfoot>
              </table>
            )}
          </div>
          <div>
            <h4>{t("petroWallet.pg.acc.costCards")}</h4>
            {!cost.cards.length ? <Empty>{t("petroWallet.pg.acc.noCompany")}</Empty> : (
              <table className="pw-table">
                <thead><tr><th>{t("petroWallet.pg.inv.card")}</th><th className="num-cell">SUP Use</th><th className="num-cell">DA Use</th>
                  <th className="num-cell">{t("petroWallet.pg.acc.otherUse")}</th><th className="num-cell">{t("petroWallet.pg.total")}</th></tr></thead>
                <tbody>
                  {cost.cards.map(c => (
                    <tr key={c.card}><td><span className="pw-code" dir="ltr">{c.card}</span></td><td className="num-cell">{m(c.sup)}</td><td className="num-cell">{m(c.da)}</td>
                      <td className="num-cell">{m(c.other)}</td><td className="num-cell"><b>{m(c.total)}</b></td></tr>
                  ))}
                </tbody>
                <tfoot><tr><td>{t("petroWallet.pg.total")}</td><td className="num-cell">{m(cost.cardTotals.sup)}</td><td className="num-cell">{m(cost.cardTotals.da)}</td>
                  <td className="num-cell">{m(cost.cardTotals.other)}</td><td className="num-cell">{m(cost.cardTotals.total)}</td></tr></tfoot>
              </table>
            )}
          </div>
        </div>
        <section className={`pw-check ${costOk ? "ok" : "bad"}`}>
          {costOk ? <CircleCheck size={18} /> : <TriangleAlert size={18} />}
          <span><bdi dir="ltr">{m(cost.projectTotal + cost.otherTotal)} + {m(cost.cardTotals.total)} = <b>{m(sp.company)}</b></bdi> {t("petroWallet.pg.acc.costCheck")}</span>
        </section>
      </details>

      {svc.count > 0 && (
        <details className="pw-card pw-fold">
          <summary><span><b>{t("petroWallet.svc.accTitle")}</b><small>{t("petroWallet.svc.accSub")}</small></span>
            <span className="pw-chip">{m(svc.total)}</span><ChevronDown size={16} className="pw-chev" /></summary>
          <div className="pw-fold-grid">
            {[["projects", t("petroWallet.svc.byProject")], ["cards", t("petroWallet.svc.byCard")]].map(([k, title]) => (
              <div key={k}>
                <h4>{title}</h4>
                <table className="pw-table">
                  <tbody>{svc[k].map(r => <tr key={r.key || "_"}><td>{r.key ? <b>{r.key}</b> : <span className="muted">{t("petroWallet.svc.noCard")}</span>}</td>
                    <td className="num-cell">{r.count}</td><td className="num-cell">{m(r.total)}</td></tr>)}</tbody>
                  <tfoot><tr><td colSpan={2}>{t("petroWallet.pg.total")}</td><td className="num-cell">{m(svc.total)}</td></tr></tfoot>
                </table>
              </div>
            ))}
          </div>
          <p className="wlt-note"><button type="button" className="pw-link" onClick={() => navigate(link("services"))}>{t("petroWallet.svc.main.toServices", { n: svc.count })}</button></p>
        </details>
      )}

      {before.rows.length > 0 && (
        <details className="pw-card pw-fold">
          <summary><span><b>{t("petroWallet.pg.acc.beforeTitle")}</b><small>{t("petroWallet.pg.acc.beforeSub")}</small></span>
            <span className="pw-chip">{m(before.total)}</span><ChevronDown size={16} className="pw-chev" /></summary>
          <table className="pw-table">
            <thead><tr><th>{t("petroWallet.pg.set.code")}</th><th>{t("petroWallet.pg.set.date")}</th><th className="num-cell">{t("petroWallet.pg.set.people")}</th><th className="num-cell">{t("petroWallet.pg.set.total")}</th></tr></thead>
            <tbody>
              {before.rows.map(r => (
                <tr key={r.code || "_none"} {...rowLink(() => navigate(link(`settlements/${encodeURIComponent(r.code || "_none")}`)))}>
                  <td>{r.code ? <span className="pw-code" dir="ltr">{r.code}</span> : <span className="pw-pill warn">{t("petroWallet.pg.set.noCode")}</span>}<span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}</span></td>
                  <td className="pw-nowrap">{day(r.date)}<span className="pw-pill pw-pill-sm">{t("petroWallet.pg.estimated")}</span></td>
                  <td className="num-cell">{r.people}</td><td className="num-cell"><b>{m(r.total)}</b></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={3}>{t("petroWallet.pg.total")}</td><td className="num-cell">{m(before.total)}</td></tr></tfoot>
          </table>
        </details>
      )}

      <details className="pw-card pw-fold">
        <summary><span><b>{t("petroWallet.pg.acc.journal")}</b><small>{t("petroWallet.pg.acc.journalSub")}</small></span><ChevronDown size={16} className="pw-chev" /></summary>
        <table className="pw-table">
          <thead><tr><th>{t("petroWallet.pg.acc.jr.event")}</th><th>{t("petroWallet.pg.acc.debit")}</th><th>{t("petroWallet.pg.acc.credit")}</th><th className="num-cell">{t("petroWallet.pg.acc.jr.amount")}</th></tr></thead>
          <tbody>{journal.map(j => <tr key={j.key}><td><b>{j.what}</b></td><td>{j.dr}</td><td>{j.cr}</td><td className="num-cell">{m(j.amount)}</td></tr>)}</tbody>
        </table>
      </details>
    </>
  );
}
