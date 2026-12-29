// Supervisor Settlements (077, 078, 080), admins only: every invoice of the supervisors' cards from
// the start date.  Approve writes the invoice; return and close never touch it; one nobody has
// sent is only shown.
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import CardDifferences from "../components/CardDifferences";
import SettlementDetail from "../components/SettlementDetail";
import UnsentDetail from "../components/UnsentDetail";
import { useAuth } from "../contexts/AuthContext";
import { useSettlementText } from "../hooks/useSettlementText";
import {
  NO_FILTERS, PILL, STATUS_CHOICES, cardDifferences, driverOf, filterRows, invoiceOf, isWaiting, loadAll, loadCards, loadStartDate, loadUnclassified, reviewOptions, statusCounts, sumCost,
  unclassifiedByPeriod, unsentBySupervisor,
} from "../lib/supervisorSettlements";
import { fmtDate, fmtMoney, riyadhToday } from "../lib/petroWallet";
import "../wallet.css";
import "../supervisor.css";

const STEP = 200;      // rows drawn at a time

export default function SupervisorSettlements() {
  const { isAdmin, can } = useAuth();
  const canSee = can("supervisor_settlements");
  const { t, lang, invoices, errorText } = useSettlementText();
  const [data, setData] = useState({ loading: true, error: null, rows: [], cards: [], unclassified: [], startDate: "" });
  const [filters, setFilters] = useState(NO_FILTERS);
  const [picked, setPicked] = useState(null);
  const [drawn, setDrawn] = useState(STEP);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!canSee) return undefined;
    let live = true;
    const start = loadStartDate();
    Promise.all([loadAll(), loadCards(), start, start.then(d => (d.error ? { data: [] } : loadUnclassified(d.data)))]).then(([r, c, d, u]) => {
      if (live) setData({ loading: false, error: r.error || c.error || d.error || u.error, rows: r.data, cards: c.data, unclassified: u.data, startDate: d.data });
    });
    return () => { live = false; };
  }, [version, canSee]);

  const options = useMemo(() => reviewOptions(data.rows), [data.rows]);
  const shown = useMemo(() => filterRows(data.rows, filters), [data.rows, filters]);
  const count = useMemo(() => statusCounts(data.rows, filters), [data.rows, filters]);
  const late = useMemo(() => unsentBySupervisor(data.rows, filters), [data.rows, filters]);
  const hidden = useMemo(() => data.rows.filter(r => r.status === "hidden"), [data.rows]);
  const diff = useMemo(() => cardDifferences(data.cards, hidden.map(r => ({ problem: r.problem, card: r.card, cost: r.invoice.cost })), riyadhToday(), data.startDate), [data.cards, hidden, data.startDate]);
  const periods = useMemo(() => unclassifiedByPeriod(data.unclassified, data.cards), [data.unclassified, data.cards]);
  if (!canSee) return <Navigate to="/overview" replace />;

  const waiting = data.rows.filter(isWaiting);
  // the one just approved stays open with its result, even though it left the list
  const selected = data.rows.find(r => r.invoice_id === picked) || shown[0] || null;
  const show = (next) => { setFilters(next); setPicked(null); setDrawn(STEP); };
  const set = (k) => (e) => show({ ...filters, [k]: e.target.value });
  const narrowed = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const reload = () => setVersion(v => v + 1);
  const pick = (r) => {
    setPicked(r.invoice_id);
    // on a narrow screen the details are below the list: bring them into view
    requestAnimationFrame(() => {
      const el = document.querySelector(".svs-detail");
      if (el && el.getBoundingClientRect().top > window.innerHeight * 0.75) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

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
        {isAdmin && <Link className="svs-btn" to="/fuel-invoice/supervisor-settlements/cards">{t("cardsButton")}</Link>}
      </div>

      {hidden.length > 0 && (
        <div className="svs-note bad split">
          <span>{hidden.length === 1
            ? <>{t("banner.one", { reason: t(`problem.${hidden[0].problem}`) })} {hidden[0].card && <span dir="ltr">{hidden[0].card}</span>}</>
            : t("banner.many", { n: invoices(hidden.length) })}</span>
          <button type="button" onClick={() => show({ ...NO_FILTERS, status: "hidden" })}>{t(hidden.length === 1 ? "banner.showOne" : "banner.showMany")}</button>
        </div>
      )}
      <CardDifferences diff={diff} short link={isAdmin} />
      {periods.length > 0 && (
        <p className="svs-periods">{t("unclassified")} {periods.map(p => (
          <span key={p.from}>{t("period", { from: fmtDate(p.from, lang) })}: <b>{invoices(p.invoices)}</b> · <b dir="ltr">{fmtMoney(p.total)} SAR</b></span>
        ))}</p>
      )}

      {late.length > 0 && (
        <section className="svs-late" aria-labelledby="svs-late">
          <h3 id="svs-late">{t("unsent.title")}</h3>
          <div>{late.map(x => {
            const on = filters.supervisor === x.id && filters.status === "not_sent";
            return (
              <button key={x.id} type="button" aria-pressed={on} onClick={() => show({ ...filters, supervisor: on ? "" : x.id, status: on ? "all" : "not_sent" })}>
                <b>{x.name}</b><span>{invoices(x.invoices)} · <span dir="ltr">{fmtMoney(x.total)} SAR</span></span>{!x.active && <em>{t("unsent.cannot")}</em>}
              </button>
            );
          })}</div>
        </section>
      )}

      <div className="svs-filters">
        <label className="wide"><span>{t("filters.search")}</span><input type="search" value={filters.q} onChange={set("q")} placeholder={t("filters.searchHint")} /></label>
        <label><span>{t("filters.status")}</span><select value={filters.status} onChange={set("status")}>{["all", ...STATUS_CHOICES].map(v => <option key={v} value={v}>{t(`filters.${v}`)} ({count[v]})</option>)}</select></label>
        <label><span>{t("filters.supervisor")}</span><select value={filters.supervisor} onChange={set("supervisor")}>
          <option value="">{t("filters.allSupervisors")}</option>{options.supervisors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label><span>{t("filters.card")}</span><select value={filters.card} onChange={set("card")}>
          <option value="">{t("filters.allCards")}</option>{options.cards.map(c => <option key={c}>{c}</option>)}</select></label>
        <label><span>{t("filters.from")}</span><input type="date" value={filters.from} min={data.startDate} max={filters.to || undefined} onChange={set("from")} /></label>
        <label><span>{t("filters.to")}</span><input type="date" value={filters.to} min={filters.from || data.startDate} onChange={set("to")} /></label>
      </div>

      <div className="svs-split">
        <div className="svs-card svs-list">
          {shown.length === 0 ? (
            <div className="svs-empty">
              <p>{t(!narrowed ? "empty.all" : JSON.stringify(filters) === JSON.stringify({ ...NO_FILTERS, status: "waiting" }) ? "empty.waiting" : "empty.none")}</p>
              {narrowed && <button type="button" className="svs-link" onClick={() => show(NO_FILTERS)}>{t("empty.clear")}</button>}
            </div>
          ) : (
            <><table>
              <thead><tr>{["invoice", "date", "supervisor", "driver", "amount", "status"].map(c => <th key={c} scope="col">{t(`col.${c}`)}</th>)}</tr></thead>
              <tbody>{shown.slice(0, drawn).map(r => (
                <tr key={r.invoice_id} className={selected?.invoice_id === r.invoice_id ? "on" : ""} onClick={() => pick(r)}>
                  <th scope="row"><button type="button" dir="ltr" aria-pressed={selected?.invoice_id === r.invoice_id} onClick={(e) => { e.stopPropagation(); pick(r); }}>{invoiceOf(r).invoice_number}</button></th>
                  <td className="nowrap">{fmtDate(invoiceOf(r).entry_date, lang)}</td>
                  <td>{r.supervisor_name || "—"}<small dir="ltr">{r.card}</small></td>
                  <td><Driver row={r} /><small dir="ltr">{r.proposed_use_type || invoiceOf(r).use_type}</small></td>
                  <td className="num" dir="ltr">{fmtMoney(invoiceOf(r).cost)}</td>
                  <td><span className={`svs-pill ${PILL[r.status]}`}>{t(`status.${r.status}`)}</span>{r.changed && <> <span className="svs-pill orange">{t("changed.mark")}</span></>}{r.flags.length > 0 && isWaiting(r) && <span className="svs-dot" aria-hidden="true" />}</td>
                </tr>
              ))}</tbody>
            </table>
            {shown.length > drawn && <button type="button" className="svs-link svs-more" onClick={() => setDrawn(drawn + STEP)}>{t("more", { n: shown.length - drawn })}</button>}</>
          )}
        </div>
        {selected ? (selected.settlement_id
          ? <SettlementDetail key={selected.invoice_id} row={selected} canEdit={can("supervisor_settlements", "edit")} onChanged={() => { setPicked(selected.invoice_id); reload(); }} />
          : <UnsentDetail key={selected.invoice_id} row={selected} />)
          : shown.length > 0 && <section className="svs-card svs-detail svs-empty">{t("empty.pick")}</section>}
      </div>
    </div>
  );
}

function Driver({ row }) {
  const { t } = useSettlementText();
  const d = driverOf(row);
  if (d.state === "none") return "—";
  return d.state === "found" ? <bdi>{d.name}</bdi> : <span className="svs-bad">{t(`driver.${d.state}`)}</span>;
}
