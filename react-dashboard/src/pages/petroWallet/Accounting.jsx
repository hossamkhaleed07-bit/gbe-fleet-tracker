// Accounting statement: only "Not Required" is company cost; advances are a receivable
// until settled.  Three equations with a check each, the ledger (every movement), the
// company cost, and the journal entries to post.  Settlements from before the status
// history started stay in their own group.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { CircleCheck, FileSpreadsheet, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { fmtDate, fmtMoney } from "../../lib/petroWallet";
import { accountingView, companyCostView, settlementsView, walletLedger } from "../../lib/petroWalletData";
import { DetailHead, Empty, Person, WaitForInvoices, hasPerson, rowLink, useWallet, useWorkbookExport } from "./shared";

const PAGE = 300;

function Equation({ title, rows, result, check, ok, diff, note }) {
  const { t } = useLang();
  return (
    <div className={`pw-eq ${ok ? "ok" : "bad"}`}>
      <header><h4>{title}</h4>
        <span className={`pw-pill ${ok ? "ok" : "bad"}`}>{ok ? <><CircleCheck size={13} /> {t("petroWallet.pg.acc.closes")}</> : <><TriangleAlert size={13} /> {t("petroWallet.pg.acc.off", { amount: fmtMoney(diff) })}</>}</span>
      </header>
      <dl>
        {rows.map(([op, label, v, sub]) => (
          <div key={label} className={sub ? "sub" : ""}><dt><i className="pw-eq-op">{op}</i>{label}</dt><dd>{fmtMoney(v)}</dd></div>
        ))}
        <div className="pw-eq-result"><dt><i className="pw-eq-op">=</i>{result[0]}</dt><dd>{fmtMoney(result[1])}</dd></div>
        {check && <div className="sub"><dt><i className="pw-eq-op" />{check[0]}</dt><dd>{fmtMoney(check[1])}</dd></div>}
      </dl>
      {note && <p className="pw-eq-note">{note}</p>}
    </div>
  );
}

export default function PetroWalletAccounting() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { all, statement, summary: s, range, link } = useWallet();
  const xl = useWorkbookExport();
  const [type, setType] = useState("all");
  const [limit, setLimit] = useState(PAGE);
  const exportBtn = (
    <button type="button" className="btn pw-export" onClick={xl.run} disabled={!xl.ready || xl.busy}>
      <FileSpreadsheet size={15} /> {xl.busy ? t("petroWallet.pg.acc.exporting") : t("petroWallet.pg.acc.workbook")}
    </button>
  );
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.acc.title")} />;

  const acc = accountingView({ all, statement, from: range.from, to: range.to, loadedTo: s.invoices_loaded_to });
  const { wallet: w, spent: sp, advances: ad } = acc;
  const ledger = walletLedger({ all, statement, from: range.from, to: range.to, opening: w.opening, advancesStart: ad.start });
  const cost = companyCostView(acc.list, acc.ps.days);
  const before = settlementsView(acc.before, range.from, range.to);
  const costOk = Math.round((cost.projectTotal + cost.otherTotal + cost.cardTotals.total - sp.company) * 100) === 0;
  const day = (d) => fmtDate(d, lang);

  const typeLabel = {
    opening: t("petroWallet.pg.acc.type.opening"), recharge: t("petroWallet.pg.acc.type.recharge"), adjustment: t("petroWallet.pg.acc.type.adjustment"),
    company: t("petroWallet.pg.acc.type.company"), advance: t("petroWallet.pg.acc.type.advance"), unclassified: t("petroWallet.pg.acc.type.unclassified"),
    settled: t("petroWallet.pg.acc.type.settled"), settledBefore: t("petroWallet.pg.acc.type.settledBefore"),
  };
  const shownRows = type === "all" ? ledger.rows : ledger.rows.filter(r => r.type === type || (type === "recharge" && r.type === "adjustment"));
  const types = ["all", "recharge", "company", "advance", "settled", ...["settledBefore", "unclassified"].filter(k => ledger.rows.some(r => r.type === k))];

  const journal = [
    { key: "rech", what: t("petroWallet.pg.acc.jr.recharge"), dr: t("petroWallet.pg.acc.acct.wallet"), cr: t("petroWallet.pg.acc.acct.bank"), amount: w.recharges },
    { key: "fuel", what: t("petroWallet.pg.acc.jr.company"), dr: t("petroWallet.pg.acc.acct.fuel"), cr: t("petroWallet.pg.acc.acct.wallet"), amount: sp.company },
    { key: "adv", what: t("petroWallet.pg.acc.jr.advance"), dr: t("petroWallet.pg.acc.acct.receivable"), cr: t("petroWallet.pg.acc.acct.wallet"), amount: sp.issued },
    { key: "set", what: t("petroWallet.pg.acc.jr.settled"), dr: t("petroWallet.pg.acc.acct.bankOrSalary"), cr: t("petroWallet.pg.acc.acct.receivable"), amount: ad.settled },
  ];

  return (
    <>
      <DetailHead title={t("petroWallet.pg.acc.title")} sub={t("petroWallet.pg.acc.sub")}>{exportBtn}</DetailHead>

      <section className="pw-eqs">
        <Equation title={t("petroWallet.pg.acc.eq1")} ok={w.ok} diff={w.calc - w.closing}
          rows={[["", t("petroWallet.pg.acc.opening"), w.opening], ["+", t("petroWallet.pg.acc.recharges"), w.recharges], ["−", t("petroWallet.pg.acc.spent"), w.spent]]}
          result={[t("petroWallet.pg.acc.closing"), w.calc]} check={[t("petroWallet.pg.acc.closingStmt"), w.closing]}
          note={w.adjustments ? t("petroWallet.pg.acc.withAdj", { amount: fmtMoney(w.adjustments) }) : null} />
        <Equation title={t("petroWallet.pg.acc.eq2")} ok={sp.ok} diff={sp.total - sp.sum}
          rows={[["", t("petroWallet.pg.acc.company"), sp.company], ["+", t("petroWallet.pg.acc.issued"), sp.issued], ...(sp.unclassified ? [["", t("petroWallet.pg.acc.unclassified"), sp.unclassified, true]] : [])]}
          result={[t("petroWallet.pg.acc.sum"), sp.sum]} check={[t("petroWallet.pg.acc.spent"), sp.total]}
          note={sp.unclassified ? t("petroWallet.pg.acc.unclassifiedNote") : t("petroWallet.pg.acc.companyNote")} />
        <Equation title={t("petroWallet.pg.acc.eq3")} ok={ad.ok} diff={ad.calc - ad.end}
          rows={[["", t("petroWallet.pg.acc.advStart"), ad.start], ["+", t("petroWallet.pg.acc.issued"), ad.issued], ["−", t("petroWallet.pg.acc.settled"), ad.settled],
            ...(ad.settledBefore ? [["−", t("petroWallet.pg.acc.settledBefore"), ad.settledBefore, true]] : [])]}
          result={[t("petroWallet.pg.acc.advEnd"), ad.calc]} check={[t("petroWallet.pg.acc.advEndOpen"), ad.end]}
          note={ad.settledBefore ? t("petroWallet.pg.acc.beforeNote") : null} />
      </section>

      {before.rows.length > 0 && (
        <section className="pw-card">
          <header className="pw-card-head">
            <div><h3>{t("petroWallet.pg.acc.beforeTitle")}</h3><p>{t("petroWallet.pg.acc.beforeSub")}</p></div>
            <span className="pw-chip">{fmtMoney(before.total)}</span>
          </header>
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr><th>{t("petroWallet.pg.set.code")}</th><th>{t("petroWallet.pg.set.date")}</th><th className="num-cell">{t("petroWallet.pg.set.people")}</th><th className="num-cell">{t("petroWallet.pg.set.total")}</th></tr></thead>
              <tbody>
                {before.rows.map(r => (
                  <tr key={r.code || "_none"} {...rowLink(() => navigate(link(`settlements/${encodeURIComponent(r.code || "_none")}`)))}>
                    <td>{r.code ? <span className="pw-code" dir="ltr">{r.code}</span> : <span className="pw-pill warn">{t("petroWallet.pg.set.noCode")}</span>}<span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}</span></td>
                    <td className="pw-nowrap">{day(r.date)}<span className="pw-pill pw-pill-sm">{t("petroWallet.pg.estimated")}</span></td>
                    <td className="num-cell">{r.people}</td><td className="num-cell"><b>{fmtMoney(r.total)}</b></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={3}>{t("petroWallet.pg.total")}</td><td className="num-cell">{fmtMoney(before.total)}</td></tr></tfoot>
            </table>
          </div>
        </section>
      )}

      <section className="pw-card">
        <header className="pw-card-head">
          <div><h3>{t("petroWallet.pg.acc.ledger")}</h3><p>{t("petroWallet.pg.acc.ledgerSub")}</p></div>
          <label className="pw-select">
            <span>{t("petroWallet.pg.acc.typeCol")}</span>
            <select value={type} onChange={e => { setType(e.target.value); setLimit(PAGE); }}>
              {types.map(k => <option key={k} value={k}>{k === "all" ? t("petroWallet.pg.all") : typeLabel[k]}</option>)}
            </select>
          </label>
        </header>
        <div className="pw-table-wrap">
          <table className="pw-table pw-ledger">
            <thead><tr>
              <th>{t("petroWallet.pg.inv.date")}</th><th>{t("petroWallet.pg.acc.typeCol")}</th><th>{t("petroWallet.pg.acc.ref")}</th>
              <th>{t("petroWallet.pg.inv.branch")}</th><th>{t("petroWallet.pg.inv.person")}</th>
              <th className="num-cell">{t("petroWallet.pg.acc.debit")}</th><th className="num-cell">{t("petroWallet.pg.acc.credit")}</th>
              <th className="num-cell">{t("petroWallet.pg.acc.balance")}</th><th className="num-cell">{t("petroWallet.pg.acc.advBalance")}</th>
            </tr></thead>
            <tbody>
              {shownRows.slice(0, limit).map(r => (
                <tr key={r.key} className={`pw-led-${r.type}`}>
                  <td className="pw-nowrap">{day(r.date)}</td>
                  <td className="pw-nowrap">{typeLabel[r.type]}</td>
                  <td className="pw-nowrap" dir="ltr">{r.code ? <span className="pw-code">{r.code}</span> : null} {r.ref || (r.type === "opening" ? "" : "—")}</td>
                  <td>{r.inv?.branch ? <span className="pw-code" dir="ltr">{r.inv.branch}</span> : null}</td>
                  <td>{r.inv && hasPerson(r.inv) ? <Person p={r.inv} /> : null}</td>
                  <td className="num-cell pw-green">{r.debit ? fmtMoney(r.debit) : ""}</td>
                  <td className={"num-cell" + (r.type === "settled" || r.type === "settledBefore" ? " muted" : "")}>{r.credit ? fmtMoney(r.credit) : ""}</td>
                  <td className={"num-cell" + (r.balance < 0 ? " neg" : "")}><b>{fmtMoney(r.balance)}</b></td>
                  <td className="num-cell">{fmtMoney(r.advances)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={5}>{t("petroWallet.pg.acc.walletTotal")} · {t("petroWallet.pg.acc.rows", { n: ledger.rows.length.toLocaleString("en-US") })}</td>
                <td className="num-cell">{fmtMoney(ledger.debit)}</td><td className="num-cell">{fmtMoney(ledger.credit)}</td>
                <td className="num-cell">{fmtMoney(ledger.closing)}</td><td className="num-cell">{fmtMoney(ledger.advancesEnd)}</td>
              </tr>
              {ledger.settled > 0 && <tr><td colSpan={6}>{t("petroWallet.pg.acc.type.settled")}</td><td className="num-cell">{fmtMoney(ledger.settled)}</td><td colSpan={2} /></tr>}
              {ledger.settledBefore > 0 && <tr><td colSpan={6}>{t("petroWallet.pg.acc.type.settledBefore")}</td><td className="num-cell">{fmtMoney(ledger.settledBefore)}</td><td colSpan={2} /></tr>}
            </tfoot>
          </table>
        </div>
        {shownRows.length > limit && (
          <p className="wlt-note"><button type="button" className="pw-link" onClick={() => setLimit(l => l + PAGE)}>{t("petroWallet.pg.acc.more", { n: (shownRows.length - limit).toLocaleString("en-US") })}</button></p>
        )}
        <p className="wlt-note">{t("petroWallet.pg.acc.ledgerNote")}</p>
      </section>

      <section className="pw-mini-kpis four">
        <div><span>{t("petroWallet.pg.acc.company")}</span><b>{fmtMoney(cost.total)}</b><small>{t("petroWallet.pg.inv.count", { n: cost.count.toLocaleString("en-US") })}</small></div>
        <div><span>{t("petroWallet.pg.acc.perDay")}</span><b>{cost.perDay == null ? "—" : fmtMoney(cost.perDay)}</b><small>{t("petroWallet.pg.acc.days", { n: cost.days })}</small></div>
        <div><span>{t("petroWallet.pg.acc.drivers")}</span><b>{cost.drivers}</b><small>{t("petroWallet.pg.acc.driversHint")}</small></div>
        <div><span>{t("petroWallet.pg.acc.perDriver")}</span><b>{cost.perDriver == null ? "—" : fmtMoney(cost.perDriver)}</b></div>
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.acc.costProjects")}</h3><p>{t("petroWallet.pg.acc.companyNote")}</p></div></header>
        {!cost.projects.length && !cost.other.length ? <Empty>{t("petroWallet.pg.acc.noCompany")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr><th>{t("petroWallet.pg.inv.branch")}</th><th className="num-cell">{t("petroWallet.pg.cost.invoices")}</th><th className="num-cell">{t("petroWallet.pg.acc.company")}</th></tr></thead>
              <tbody>
                {cost.projects.map(p => <tr key={p.branch}><td><b>{p.branch}</b></td><td className="num-cell">{p.count}</td><td className="num-cell">{fmtMoney(p.total)}</td></tr>)}
                {cost.other.map(p => <tr key={`o${p.branch}`}><td>{p.branch || t("petroWallet.pg.cost.emptyBranch")} <span className="pw-age">{t("petroWallet.pg.acc.otherGroup")}</span></td><td className="num-cell">{p.count}</td><td className="num-cell">{fmtMoney(p.total)}</td></tr>)}
              </tbody>
              <tfoot><tr><td colSpan={2}>{t("petroWallet.pg.total")}</td><td className="num-cell">{fmtMoney(cost.projectTotal + cost.otherTotal)}</td></tr></tfoot>
            </table>
          </div>
        )}
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.acc.costCards")}</h3></div></header>
        {!cost.cards.length ? <Empty>{t("petroWallet.pg.acc.noCompany")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.inv.card")}</th><th className="num-cell">SUP Use</th><th className="num-cell">DA Use</th>
                <th className="num-cell">{t("petroWallet.pg.acc.otherUse")}</th><th className="num-cell">{t("petroWallet.pg.total")}</th>
              </tr></thead>
              <tbody>
                {cost.cards.map(c => (
                  <tr key={c.card}><td><span className="pw-code" dir="ltr">{c.card}</span></td><td className="num-cell">{fmtMoney(c.sup)}</td><td className="num-cell">{fmtMoney(c.da)}</td>
                    <td className="num-cell">{fmtMoney(c.other)}</td><td className="num-cell"><b>{fmtMoney(c.total)}</b></td></tr>
                ))}
              </tbody>
              <tfoot><tr><td>{t("petroWallet.pg.total")}</td><td className="num-cell">{fmtMoney(cost.cardTotals.sup)}</td><td className="num-cell">{fmtMoney(cost.cardTotals.da)}</td>
                <td className="num-cell">{fmtMoney(cost.cardTotals.other)}</td><td className="num-cell">{fmtMoney(cost.cardTotals.total)}</td></tr></tfoot>
            </table>
          </div>
        )}
        <section className={`pw-check ${costOk ? "ok" : "bad"}`}>
          {costOk ? <CircleCheck size={18} /> : <TriangleAlert size={18} />}
          <span><bdi dir="ltr">{fmtMoney(cost.projectTotal + cost.otherTotal)} + {fmtMoney(cost.cardTotals.total)} = <b>{fmtMoney(sp.company)}</b></bdi> {t("petroWallet.pg.acc.costCheck")}</span>
        </section>
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.acc.journal")}</h3><p>{t("petroWallet.pg.acc.journalSub")}</p></div></header>
        <div className="pw-table-wrap">
          <table className="pw-table">
            <thead><tr><th>{t("petroWallet.pg.acc.jr.event")}</th><th>{t("petroWallet.pg.acc.debit")}</th><th>{t("petroWallet.pg.acc.credit")}</th><th className="num-cell">{t("petroWallet.pg.acc.jr.amount")}</th></tr></thead>
            <tbody>
              {journal.map(j => <tr key={j.key}><td><b>{j.what}</b></td><td>{j.dr}</td><td>{j.cr}</td><td className="num-cell">{fmtMoney(j.amount)}</td></tr>)}
            </tbody>
          </table>
        </div>
        {sp.unclassified > 0 && <p className="wlt-note">{t("petroWallet.pg.acc.unclassifiedNote")}</p>}
      </section>
    </>
  );
}
