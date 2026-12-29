import { useEffect, useRef, useState } from "react";
import { fmtAt, nidDigits, nidOk } from "../lib/settlementFormat";
import { RELOAD, fmtDay, kind, loadHistory, money, submit } from "./data";
import { DriverName, hasDriver, useDriver } from "./driver";
import { useText } from "./i18n";
import { Alert, Bar, Money, NidField, home } from "./ui";

export default function Invoice({ me, row, confirm, onRefused, onSent, reload }) {
  const { t, errorText } = useText();
  const [draft, setDraft] = useState(() => ({ use: row?.use_type || "", nid: row?.use_type === "DA Use" ? row.nid || "" : "", note: row?.note || "" }));
  const [done, setDone] = useState(false);
  const [bad, setBad] = useState({});
  const [unknown, setUnknown] = useState(false);       // the "not in the driver list" question
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const edit = () => { if (confirm) window.history.back(); };
  const open = !!row && !done && ["todo", "returned"].includes(kind(row));
  const driver = useDriver(row, draft.nid, open && draft.use === "DA Use", onRefused);

  if (!row) return <><Bar title={t("invoice.details")} onBack={home} /><div className="sp-body"><p className="sp-empty">{t("invoice.gone")}</p></div></>;
  const state = kind(row), returned = state === "returned";
  if (done) return <Done />;
  if (state !== "todo" && !returned) return <Details row={row} state={state} error={error} onRefused={onRefused} />;

  const mine = draft.use === "SUP Use";
  const change = (c) => { setDraft({ ...draft, ...c }); setBad({}); setError(null); };
  const checked = () => {
    const wrong = { use: !draft.use && t("invoice.needUse"), nid: draft.use === "DA Use" && !nidOk(draft.nid) && t("invoice.needNid") };
    setBad(wrong);
    return !wrong.use && !wrong.nid;
  };
  const send = async (acceptUnknown = false) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { data, error: failed } = await submit(row, draft, acceptUnknown);
    if (failed) {
      if (!onRefused(failed)) {
        setUnknown(false);
        setError(failed);
        if (RELOAD.includes(failed.code)) { await reload(); edit(); }
      }
    } else if (data.warning) setUnknown(true);
    else { setUnknown(false); setDone(true); window.scrollTo(0, 0); onSent(row.invoice_id, data.status); }
    setBusy(false);
  };
  const nid = (
    <NidField id="driver" label={t(mine ? "invoice.myNid" : "invoice.daNid")} value={mine ? me.nid : draft.nid} readOnly={mine} error={bad.nid} autoComplete="off"
      hint={mine ? t("invoice.myHint") : hasDriver(driver) ? <DriverName driver={driver} /> : returned ? null : t("invoice.daHint")} wrong={returned && !mine && draft.nid === row.nid} onChange={(v) => change({ nid: nidDigits(v) })} />
  );
  const note = (
    <div className="sp-field">
      <label htmlFor="note">{t("invoice.notes")}</label>
      <textarea id="note" rows="2" maxLength={1000} placeholder={t("invoice.notesHint")} value={draft.note} onChange={(e) => change({ note: e.target.value })} />
    </div>
  );
  const ask = unknown && <Unknown nid={draft.nid} busy={busy} onFix={() => { setUnknown(false); edit(); }} onAnyway={() => send(true)} />;

  if (returned) {
    return (
      <>
        <Bar title={t("invoice.returned")} onBack={home} />
        <form className="sp-body" noValidate onSubmit={(e) => { e.preventDefault(); if (checked()) send(); }}>
          {row.admin_note && <div className="sp-said returned big"><b>{t("invoice.adminNote")}</b><p>{row.admin_note}</p></div>}
          <Brief row={row} />
          <div className="sp-card sp-stack">
            <div className="sp-field">
              <label htmlFor="use">{t("invoice.who")}</label>
              <select id="use" value={draft.use} onChange={(e) => change({ use: e.target.value })}><option value="DA Use">{t("invoice.da")}</option><option value="SUP Use">{t("invoice.sup")}</option></select>
            </div>
            {nid}{note}
          </div>
          <History row={row} />
          <div className="sp-actions">
            {error && <Alert>{errorText(error)}</Alert>}
            <button type="submit" className="sp-main" disabled={busy}>{t(busy ? "confirm.sending" : "invoice.resend")}</button>
          </div>
        </form>
        {ask}
      </>
    );
  }
  if (confirm && draft.use) {      // reloaded here, nothing is typed yet: the form again
    return (
      <>
        <Bar title={t("confirm.title")} onBack={edit} />
        <div className="sp-body">
          <Brief row={row} />
          <div className="sp-card sp-compare">
            <table>
              <tbody>
                <tr><th scope="row">{t("invoice.use")}</th><td><UseType use={draft.use} /></td></tr>
                <tr><th scope="row">{t("invoice.nid")}</th><td><b><bdi dir="ltr">{mine ? me.nid : draft.nid}</bdi></b>{!mine && <DriverName driver={driver} />}</td></tr>
                <tr><th scope="row">{t("invoice.note")}</th><td>{draft.note.trim() ? <b className="sp-wrap">{draft.note.trim()}</b> : t("none")}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="sp-soft">{t("confirm.final")}</p>
          <div className="sp-actions">
            {error && <Alert>{errorText(error)}</Alert>}
            <button type="button" className="sp-main" disabled={busy} onClick={() => send()}>{t(busy ? "confirm.sending" : "confirm.send")}</button>
            <button type="button" className="sp-second" disabled={busy} onClick={edit}>{t("confirm.edit")}</button>
          </div>
        </div>
        {ask}
      </>
    );
  }
  return (
    <>
      <Bar title={t("invoice.complete")} onBack={home} />
      <form className="sp-body" noValidate onSubmit={(e) => { e.preventDefault(); if (checked()) window.location.hash = `#/invoice/${row.invoice_id}/confirm`; }}>
        {error && <Alert>{errorText(error)}</Alert>}
        <Facts row={row} />
        <div className="sp-card sp-stack">
          <h2 id="who">{t("invoice.who")}</h2>
          <div className="sp-choice" role="group" aria-labelledby="who">
            {[["DA Use", "da"], ["SUP Use", "sup"]].map(([id, k]) => (
              <button key={id} type="button" aria-pressed={draft.use === id} onClick={() => change({ use: id })}><b>{t(`invoice.${k}`)}</b><bdi dir="ltr">{id}</bdi></button>
            ))}
          </div>
          {bad.use && <span role="alert" className="sp-bad">{bad.use}</span>}
        </div>
        <div className="sp-card sp-stack">{draft.use && nid}{note}</div>
        <div className="sp-actions"><button type="submit" className="sp-main">{t("invoice.review")}</button></div>
      </form>
    </>
  );
}

function UseType({ use }) {
  const { t } = useText();
  if (!["DA Use", "SUP Use"].includes(use)) return use ? <b><bdi dir="ltr">{use}</bdi></b> : <b>{t("changed.empty")}</b>;      // the office's own choice (080)
  return <><b>{t(use === "SUP Use" ? "invoice.sup" : "invoice.da")}</b> <bdi dir="ltr" className="sp-soft">{use}</bdi></>;
}
function Facts({ row }) {
  const { t, lang } = useText();
  const f = String(row.fuel_type ?? "").trim(), fuel = /^9\d$/.test(f) ? t("invoice.petrol", { n: f }) : /^diesel$/i.test(f) ? t("invoice.diesel") : f || "—";
  return (
    <div className="sp-card sp-facts">
      <div className="sp-split"><Money value={money(row.cost)} />{row.vat != null && <span className="sp-soft">{t("invoice.vat")} <bdi dir="ltr">{money(row.vat)}</bdi></span>}</div>
      <dl>
        <div><dt>{t("invoice.number")}</dt><dd><bdi dir="ltr">{row.invoice_number}</bdi></dd></div>
        <div><dt>{t("invoice.date")}</dt><dd>{fmtDay(row.entry_date, lang)}</dd></div>
        <div><dt>{t("invoice.card")}</dt><dd><bdi dir="ltr">{row.card}</bdi></dd></div>
        <div><dt>{t("invoice.fuel")}</dt><dd>{fuel}</dd></div>
      </dl>
    </div>
  );
}
function Brief({ row }) {
  const { lang } = useText();
  return <div className="sp-card sp-split sp-brief"><div><bdi dir="ltr">#{row.invoice_number}</bdi><span>{fmtDay(row.entry_date, lang)}</span></div><Money value={money(row.cost)} /></div>;
}
function History({ row }) {
  const { t, lang } = useText();
  const [events, setEvents] = useState(null);
  useEffect(() => {
    let on = true;
    loadHistory(row.invoice_id).then(r => { if (on) setEvents(r.error ? "failed" : [...r.data].reverse()); });
    return () => { on = false; };
  }, [row.invoice_id, row.version]);
  if (!events) return null;
  return (
    <section className="sp-history">
      <h2>{t("invoice.history")}</h2>
      {events === "failed" ? <p className="sp-soft">{t("invoice.historyFailed")}</p>
        : <ul>{events.map(e => <li key={e.version}><span>{t(`event.${e.action}`)}</span><span>{fmtAt(e.at, lang)}</span></li>)}</ul>}
    </section>
  );
}
// What he sent next to what the invoice says now (080).
function Changes({ row, driver }) {
  const { t } = useText();
  const { fields, sent, now } = row.changed;
  const nid = (v) => (v ? <b><bdi dir="ltr">{v}</bdi></b> : <b>{t("changed.empty")}</b>);
  const cost = (v) => (v == null ? <b>{t("changed.empty")}</b> : <b><bdi dir="ltr">{money(v)}</bdi></b>);
  const lines = [
    ["use_type", "invoice.use", <UseType key="s" use={sent.use_type} />, <UseType key="n" use={now.use_type} />],
    ["nid", "invoice.nid", <>{nid(sent.nid)}<DriverName driver={driver} /></>, nid(now.nid)],
    ["cost", "changed.cost", cost(sent.cost), cost(now.cost)],
  ];
  return (
    <div className="sp-card sp-compare sp-changes">
      <table>
        <thead><tr><td /><th scope="col">{t("invoice.sent")}</th><th scope="col">{t("changed.now")}</th></tr></thead>
        <tbody>{lines.map(([id, label, before, after]) => (
          <tr key={id} className={fields.includes(id) ? "on" : ""}><th scope="row">{t(label)}</th><td>{before}</td><td>{after}</td></tr>
        ))}</tbody>
      </table>
      {row.note && <p className="sp-soft sp-wrap">{t("invoice.note")}: {row.note}</p>}
    </div>
  );
}
// Nothing to edit: waiting, approved, closed, or completed by the office.
function Details({ row, state, error, onRefused }) {
  const { t, errorText } = useText();
  const driver = useDriver(row, row.nid, row.use_type === "DA Use", onRefused);
  const say = { review: "invoice.inReview", approved: "invoice.approved", closed: "invoice.closed", office: "invoice.office" }[state];
  return (
    <>
      <Bar title={t("invoice.details")} onBack={home} />
      <div className="sp-body">
        {error && !(error.code === "DONE_BY_OFFICE" && state === "office") && <Alert>{errorText(error)}</Alert>}
        <p className={`sp-state ${state}`}>{t(say)}</p>
        {row.changed && <p className="sp-said changed">{t("changed.title")}</p>}
        {row.admin_note && ["closed", "approved"].includes(state) && <div className={`sp-said ${state} big`}><b>{t("invoice.adminNote")}</b><p>{row.admin_note}</p></div>}
        <Facts row={row} />
        {row.changed && <Changes row={row} driver={driver} />}
        {row.use_type && !row.changed && (
          <div className="sp-card sp-facts">
            <h2>{t("invoice.sent")}</h2>
            <dl>
              <div><dt>{t("invoice.use")}</dt><dd><UseType use={row.use_type} /></dd></div>
              <div><dt>{t("invoice.nid")}</dt><dd><bdi dir="ltr">{row.nid}</bdi><DriverName driver={driver} /></dd></div>
              <div className="wide"><dt>{t("invoice.note")}</dt><dd className="sp-wrap">{row.note || t("none")}</dd></div>
            </dl>
          </div>
        )}
        {state !== "office" && <History row={row} />}
        <div className="sp-actions"><button type="button" className="sp-second" onClick={home}>{t("done.home")}</button></div>
      </div>
    </>
  );
}
function Unknown({ nid, busy, onFix, onAnyway }) {
  const { t } = useText();
  const box = useRef(null);
  useEffect(() => { const d = box.current; d.showModal(); return () => d.close(); }, []);
  const [before, after] = t("warn.text", { nid: "\u0000" }).split("\u0000");
  return (
    <dialog ref={box} className="sp-dialog" aria-labelledby="warn-title" onCancel={(e) => { e.preventDefault(); if (!busy) onFix(); }}>
      <h2 id="warn-title">{t("warn.title")}</h2>
      <p>{before}<b><bdi dir="ltr">{nid}</bdi></b>{after}</p>
      <button type="button" className="sp-main" disabled={busy} onClick={onFix}>{t("warn.fix")}</button>
      <button type="button" className="sp-second" disabled={busy} onClick={onAnyway}>{t(busy ? "confirm.sending" : "warn.anyway")}</button>
    </dialog>
  );
}
function Done() {
  const { t } = useText();
  return (
    <main className="sp-center" role="status">
      <svg aria-hidden="true" width="88" height="88" viewBox="0 0 88 88"><circle cx="44" cy="44" r="44" fill="#2b6a53" /><path d="M27 45l12 12 23-25" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <h1>{t("done.title")}</h1>
      <p>{t("done.text")}</p>
      <button type="button" className="sp-main" onClick={home}>{t("done.home")}</button>
    </main>
  );
}
