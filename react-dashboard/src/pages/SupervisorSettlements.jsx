// Supervisor Settlements (077), admins only: what supervisors proposed for the invoices of
// their cards.  Approve writes the invoice; return and close never touch it.
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import CardDifferences from "../components/CardDifferences";
import SettlementDetail from "../components/SettlementDetail";
import { WalletModal } from "../components/WalletDialogs";
import { useAuth } from "../contexts/AuthContext";
import { useSettlementText } from "../hooks/useSettlementText";
import {
  cardDifferences, filterReview, invoiceOf, isWaiting, loadCards, loadExceptions, loadReview, loadUnclassified, reviewOptions, sumCost, unclassifiedByPeriod,
} from "../lib/supervisorSettlements";
import { fmtDate, fmtMoney, riyadhToday } from "../lib/petroWallet";
import "../wallet.css";
import "../supervisor.css";

const NO_FILTERS = { q: "", status: "waiting", supervisor: "", card: "", date: "" };
const STATUSES = ["waiting", "returned", "approved", "closed", "all"];
const PILL = { submitted: "blue", resubmitted: "purple", returned: "red", approved: "green", closed: "grey" };

export default function SupervisorSettlements() {
  const { isAdmin } = useAuth();
  const { t, lang, invoices, errorText } = useSettlementText();
  const [data, setData] = useState({ loading: true, error: null, rows: [], exceptions: [], cards: [], unclassified: [] });
  const [filters, setFilters] = useState(NO_FILTERS);
  const [picked, setPicked] = useState(null);
  const [showExceptions, setShowExceptions] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let live = true;
    Promise.all([loadReview(), loadExceptions(), loadCards(), loadUnclassified()]).then(([r, e, c, u]) => {
      if (live) setData({ loading: false, error: r.error || e.error || c.error || u.error, rows: r.data, exceptions: e.data, cards: c.data, unclassified: u.data });
    });
    return () => { live = false; };
  }, [version, isAdmin]);

  const options = useMemo(() => reviewOptions(data.rows), [data.rows]);
  const shown = useMemo(() => filterReview(data.rows, filters), [data.rows, filters]);
  const diff = useMemo(() => cardDifferences(data.cards, data.exceptions, riyadhToday()), [data.cards, data.exceptions]);
  const periods = useMemo(() => unclassifiedByPeriod(data.unclassified, data.cards), [data.unclassified, data.cards]);
  if (!isAdmin) return <Navigate to="/overview" replace />;

  const waiting = data.rows.filter(isWaiting);
  // the one just approved stays open with its result, even though it left the list
  const selected = data.rows.find(r => r.settlement_id === picked) || shown[0] || null;
  const set = (k) => (e) => { setFilters(f => ({ ...f, [k]: e.target.value })); setPicked(null); };
  const reload = () => setVersion(v => v + 1);
  const pick = (r) => {
    setPicked(r.settlement_id);
    // on a narrow screen the details are below the list: bring them into view
    requestAnimationFrame(() => {
      const el = document.querySelector(".svs-detail");
      if (el && el.getBoundingClientRect().top > window.innerHeight * 0.75) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  const ex = data.exceptions;

  if (data.loading) return <div className="svs"><div className="svs-card svs-empty" role="status">{t("loading")}</div></div>;
  if (data.error) {
    return (
      <div className="svs"><div className="svs-card svs-empty">
        <p className="svs-note bad" role="alert">{errorText(data.error)}</p>
        <button type="button" className="svs-btn" onClick={() => { setData(d => ({ ...d, loading: true })); reload(); }}>{t("retry")}</button>
      </div></div>
    );
  }

  return (
    <div className="svs">
      <div className="svs-head">
        <p className="svs-summary">{waiting.length
          ? <>{t("summary", { n: invoices(waiting.length) })} <b dir="ltr">{fmtMoney(sumCost(waiting, r => invoiceOf(r).cost))} SAR</b></>
          : t("summaryNone")}</p>
        <Link className="svs-btn" to="/fuel-invoice/supervisor-settlements/cards">{t("cardsButton")}</Link>
      </div>

      {ex.length > 0 && (
        <div className="svs-note bad split">
          <span>{ex.length === 1
            ? <>{t("banner.one", { reason: t(`problem.${ex[0].problem}`) })} {ex[0].card && <span dir="ltr">{ex[0].card}</span>}</>
            : t("banner.many", { n: invoices(ex.length) })}</span>
          <button type="button" onClick={() => setShowExceptions(true)}>{t(ex.length === 1 ? "banner.showOne" : "banner.showMany")}</button>
        </div>
      )}
      <CardDifferences diff={diff} short />
      {periods.length > 0 && (
        <p className="svs-periods">{t("unclassified")} {periods.map(p => (
          <span key={p.from}>{t("period", { from: fmtDate(p.from, lang) })}: <b>{invoices(p.invoices)}</b> · <b dir="ltr">{fmtMoney(p.total)} SAR</b></span>
        ))}</p>
      )}

      <div className="svs-filters">
        <label className="wide"><span>{t("filters.search")}</span><input type="search" value={filters.q} onChange={set("q")} placeholder={t("filters.searchHint")} /></label>
        <label><span>{t("filters.status")}</span><select value={filters.status} onChange={set("status")}>{STATUSES.map(v => <option key={v} value={v}>{t(`filters.${v}`)}</option>)}</select></label>
        <label><span>{t("filters.supervisor")}</span><select value={filters.supervisor} onChange={set("supervisor")}>
          <option value="">{t("filters.allSupervisors")}</option>{options.supervisors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label><span>{t("filters.card")}</span><select value={filters.card} onChange={set("card")}>
          <option value="">{t("filters.allCards")}</option>{options.cards.map(c => <option key={c}>{c}</option>)}</select></label>
        <label><span>{t("filters.date")}</span><input type="date" value={filters.date} onChange={set("date")} /></label>
      </div>

      <div className="svs-split">
        <div className="svs-card svs-list">
          {shown.length === 0 ? (
            <div className="svs-empty">
              <p>{t(filters.status === "waiting" && !filters.q && !filters.supervisor && !filters.card && !filters.date ? "empty.waiting" : "empty.none")}</p>
              {JSON.stringify(filters) !== JSON.stringify(NO_FILTERS) && <button type="button" className="svs-link" onClick={() => setFilters(NO_FILTERS)}>{t("empty.clear")}</button>}
            </div>
          ) : (
            <table>
              <thead><tr>{["invoice", "supervisor", "use", "amount", "status"].map(c => <th key={c} scope="col">{t(`col.${c}`)}</th>)}</tr></thead>
              <tbody>{shown.map(r => (
                <tr key={r.settlement_id} className={selected?.settlement_id === r.settlement_id ? "on" : ""} onClick={() => pick(r)}>
                  <th scope="row"><button type="button" dir="ltr" aria-pressed={selected?.settlement_id === r.settlement_id} onClick={(e) => { e.stopPropagation(); pick(r); }}>{invoiceOf(r).invoice_number}</button></th>
                  <td>{r.supervisor_name}<small dir="ltr">{r.card}</small></td>
                  <td><span dir="ltr">{r.proposed_use_type}</span></td>
                  <td className="num" dir="ltr">{fmtMoney(invoiceOf(r).cost)}</td>
                  <td><span className={`svs-pill ${PILL[r.status]}`}>{t(`status.${r.status}`)}</span>{r.flags.length > 0 && isWaiting(r) && <span className="svs-dot" aria-hidden="true" />}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
        {selected ? <SettlementDetail key={selected.settlement_id} row={selected} onChanged={() => { setPicked(selected.settlement_id); reload(); }} />
          : shown.length > 0 && <section className="svs-card svs-detail svs-empty">{t("empty.pick")}</section>}
      </div>

      {showExceptions && (
        <WalletModal title={t("exceptions.title")} onClose={() => setShowExceptions(false)} wide>
          <div className="wlt-modal-body svs">
            <div className="svs-scroll"><table className="svs-table">
              <thead><tr><th>{t("exceptions.invoice")}</th><th>{t("exceptions.date")}</th><th>{t("exceptions.card")}</th><th>{t("exceptions.amount")}</th><th>{t("exceptions.reason")}</th></tr></thead>
              <tbody>{ex.map(e => (
                <tr key={e.invoice_id}>
                  <th scope="row" dir="ltr">{e.invoice_number}</th><td className="nowrap">{fmtDate(e.entry_date, lang)}</td>
                  <td><span dir="ltr">{e.problem === "two_cards" ? `${e.internal_number} / ${e.branch}` : e.card || "—"}</span></td><td className="num" dir="ltr">{fmtMoney(e.cost)}</td>
                  <td><b>{t(`problem.${e.problem}`)}</b><small dir="ltr">{e.user_name}</small>
                    {e.holder_name && <small>{t("exceptions.holder", { name: e.holder_name })}</small>}<small>{t(`fix.${e.problem}`)}</small></td>
                </tr>
              ))}</tbody>
            </table></div>
            <div className="wlt-modal-foot"><button type="button" className="btn" onClick={() => setShowExceptions(false)}>{t("exceptions.close")}</button></div>
          </div>
        </WalletModal>
      )}
    </div>
  );
}
