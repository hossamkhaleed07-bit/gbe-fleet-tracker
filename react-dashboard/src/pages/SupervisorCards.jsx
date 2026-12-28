// "Supervisors and cards" (077), admins only: who may use the portal and which card each
// supervisor holds, by date.  supervisor_cards alone decides who sees an invoice.
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Plus } from "lucide-react";
import CardDifferences from "../components/CardDifferences";
import { AccountDialog, CardDialog, MoveCardDialog, SupervisorDialog } from "../components/SupervisorDialogs";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import MonthUsed from "../components/MonthUsed";
import { useSettlementText } from "../hooks/useSettlementText";
import { accountState, cardCode, cardDifferences, cardMark, fmtAt, heldOn, loadAccountLog, loadCards, loadExceptions, loadMonth, loadStartDate, loadSupervisors, monthsOf, settlementError } from "../lib/supervisorSettlements";
import { fmtDate, fmtMonth, riyadhToday } from "../lib/petroWallet";
import "../wallet.css";
import "../supervisor.css";

const STATE_PILL = { none: "grey", active: "green", first: "blue", inactive: "red" };

export default function SupervisorCards() {
  const { isAdmin } = useAuth();
  const { t, lang, errorText } = useSettlementText();
  const { showToast } = useToast();
  const [data, setData] = useState({ loading: true, error: null, supervisors: [], cards: [], exceptions: [], log: [], startDate: "" });
  const [dialog, setDialog] = useState(null);      // { type, supervisor?, card?, action? }
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let live = true;
    Promise.all([loadSupervisors(), loadCards(), loadExceptions(), loadAccountLog(), loadStartDate()]).then(([s, c, e, l, d]) => {
      if (live) setData({ loading: false, error: s.error || c.error || e.error || l.error || d.error, startDate: d.data, supervisors: s.data, cards: c.data, exceptions: e.data, log: l.data || [] });
    });
    return () => { live = false; };
  }, [version, isAdmin]);

  const today = riyadhToday();
  const [month, setMonth] = useState(() => `${today.slice(0, 7)}-01`);
  const [used, setUsed] = useState({ month: null, error: null, by: {} });      // on its own: without 079 the page still works
  useEffect(() => {
    if (!isAdmin) return undefined;
    let live = true;
    loadMonth(month).then(({ data: rows, error }) => { if (live) setUsed({ month, error, by: Object.fromEntries((rows || []).map(r => [r.supervisor_id, r])) }); });
    return () => { live = false; };
  }, [month, version, isAdmin]);
  const usedReady = used.month === month && !used.error;
  const names = useMemo(() => Object.fromEntries(data.supervisors.map(s => [s.id, s.full_name])), [data.supervisors]);
  const diff = useMemo(() => cardDifferences(data.cards, data.exceptions, today, data.startDate), [data.cards, data.exceptions, today, data.startDate]);
  if (!isAdmin) return <Navigate to="/overview" replace />;

  const reload = () => setVersion(v => v + 1);
  const close = () => setDialog(null);
  const done = (message) => { close(); if (message) showToast(message); reload(); };
  const Back = lang === "ar" ? ArrowRight : ArrowLeft;
  const supervisorOf = (c) => data.supervisors.find(s => s.id === c.supervisor_id);

  return (
    <div className="svs">
      <div className="svs-head">
        <div className="svs-title"><Link className="svs-back" to="/fuel-invoice/supervisor-settlements"><Back size={17} /> {t("cards.back")}</Link><h2>{t("cards.title")}</h2></div>
        {!data.loading && !data.error && <button type="button" className="svs-btn primary" onClick={() => setDialog({ type: "supervisor" })}><Plus size={17} /> {t("cards.add")}</button>}
      </div>
      {data.loading ? <div className="svs-card svs-empty" role="status">{t("loading")}</div> : data.error ? (
        <div className="svs-card svs-empty"><p className="svs-note bad" role="alert">{errorText(data.error)}</p>
          <button type="button" className="svs-btn" onClick={() => { setData(d => ({ ...d, loading: true })); reload(); }}>{t("retry")}</button></div>
      ) : (
        <>
          <CardDifferences diff={diff} />
          <section className="svs-card">
            <header><h3>{t("cards.supervisors")}</h3>{data.supervisors.length > 0 && <><p>{t("cards.supervisorsSub", { n: data.supervisors.length })}</p>
              <label className="svs-month">{t("cards.month")}<select value={month} onChange={(e) => setMonth(e.target.value)}>
                {monthsOf(data.cards, today).map(m => <option key={m} value={m}>{fmtMonth(+m.slice(0, 4), +m.slice(5, 7), lang)}</option>)}</select></label></>}</header>
            {data.supervisors.length > 0 && (used.month === month && used.error
              ? <p className="svs-note warn split" role="alert">{t(settlementError(used.error).key === "NOT_INSTALLED" ? "cards.usedNotInstalled" : "cards.usedFailed")} <button type="button" onClick={reload}>{t("retry")}</button></p>
              : <p className="svs-soft">{t("cards.usedSub")}</p>)}
            {data.supervisors.length === 0 ? <p className="svs-empty">{t("cards.noSupervisors")}</p> : (
              <div className="svs-scroll"><table className="svs-table">
                <thead><tr><th>{t("cards.name")}</th><th>{t("cards.nid")}</th><th>{t("cards.cardsHeld")}</th><th>{t("cards.used")}</th><th>{t("cards.account")}</th><th /></tr></thead>
                <tbody>{data.supervisors.map(s => {
                  const state = accountState(s);
                  const mine = data.cards.filter(c => c.supervisor_id === s.id && (heldOn(c, today) || c.valid_from > today));
                  const act = (action) => setDialog({ type: "account", action, supervisor: s });
                  return (
                    <tr key={s.id}>
                      <th scope="row">{s.full_name}</th>
                      <td><span dir="ltr">{s.nid}</span></td>
                      <td>{mine.length === 0 ? <span className="svs-soft">{t("cards.noCard")}</span> : mine.map(c => (
                        <div key={c.id}><span dir="ltr">{cardCode(c.card_no)}</span>{c.valid_from > today && <span className="svs-soft"> {t("cards.upcoming", { date: fmtDate(c.valid_from, lang) })}</span>}</div>
                      ))}</td>
                      <td className="svs-used">{usedReady ? <MonthUsed used={used.by[s.id]} /> : <span className="svs-soft">{used.error ? "—" : "…"}</span>}</td>
                      <td><span className={`svs-pill ${STATE_PILL[state]}`}>{t(`cards.state.${state}`)}</span></td>
                      <td><div className="svs-row-actions">
                        <button type="button" onClick={() => setDialog({ type: "card", supervisor: s })}>{t("cards.give")}</button>
                        <button type="button" onClick={() => setDialog({ type: "supervisor", supervisor: s })}>{t("cards.edit")}</button>
                        {state === "none" && <button type="button" onClick={() => act("create")}>{t("cards.create")}</button>}
                        {(state === "active" || state === "first") && <button type="button" onClick={() => act("reset")}>{t("cards.reset")}</button>}
                        {(state === "active" || state === "first") && <button type="button" className="bad" onClick={() => act("deactivate")}>{t("cards.deactivate")}</button>}
                        {state === "inactive" && <button type="button" onClick={() => act("activate")}>{t("cards.activate")}</button>}
                      </div></td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            )}
          </section>

          <section className="svs-card">
            <header><h3>{t("cards.list")}</h3><p>{t("cards.listSub")}</p></header>
            {data.cards.length === 0 ? <p className="svs-empty">{t("cards.noCards")}</p> : (
              <div className="svs-scroll"><table className="svs-table">
                <thead><tr><th>{t("cards.card")}</th><th>{t("cards.holder")}</th><th>{t("cards.from")}</th><th>{t("cards.to")}</th><th /></tr></thead>
                <tbody>{data.cards.map(c => {
                  const mark = cardMark(c.card_no);
                  return (
                    <tr key={c.id} className={c.valid_to && c.valid_to < today ? "past" : ""}>
                      <th scope="row"><span dir="ltr">{cardCode(c.card_no)}</span>{mark && <span className={`svs-pill ${mark === "project" ? "red" : "orange"}`}>{t(`cards.mark.${mark}`)}</span>}</th>
                      <td>{names[c.supervisor_id]}</td><td className="nowrap">{fmtDate(c.valid_from, lang)}</td>
                      <td className="nowrap">{c.valid_to ? fmtDate(c.valid_to, lang) : <span className="svs-soft">{t("cards.today")}</span>}</td>
                      <td><div className="svs-row-actions">
                        {!c.valid_to && data.supervisors.length > 1 && <button type="button" onClick={() => setDialog({ type: "move", card: c })}>{t("cards.move")}</button>}
                        <button type="button" onClick={() => setDialog({ type: "card", card: c, supervisor: supervisorOf(c) })}>{t("cards.editDates")}</button>
                      </div></td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            )}
          </section>

          <section className="svs-card">
            <header><h3>{t("cards.log")}</h3></header>
            {data.log.length === 0 ? <p className="svs-empty">{t("cards.noLog")}</p> : (
              <ul className="svs-log">{data.log.map(l => {
                const n = l.details?.card_no ?? l.details?.new?.card_no;
                return (
                  <li key={l.id}><span><b>{t(`log.${l.action}`)}</b> · {names[l.supervisor_id]}{n && <> · <span dir="ltr">{cardCode(n)}</span></>}</span>
                    <span className="svs-soft">{fmtAt(l.at, lang)}{l.by_email && l.by_email !== "supervisor" && <> · <span dir="ltr">{l.by_email}</span></>}</span></li>
                );
              })}</ul>
            )}
          </section>
        </>
      )}
      {dialog?.type === "supervisor" && <SupervisorDialog supervisor={dialog.supervisor} onClose={close} onDone={done} />}
      {dialog?.type === "card" && <CardDialog supervisor={dialog.supervisor} card={dialog.card} cards={data.cards} names={names} startDate={data.startDate} onClose={close} onDone={done} />}
      {dialog?.type === "move" && <MoveCardDialog card={dialog.card} supervisors={data.supervisors} names={names} startDate={data.startDate} onClose={close} onDone={done} />}
      {dialog?.type === "account" && <AccountDialog action={dialog.action} supervisor={dialog.supervisor} onClose={close} onDone={done} onSaved={reload} />}
    </div>
  );
}
