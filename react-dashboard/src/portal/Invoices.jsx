import { useState } from "react";
import { TABS, counts, currentCards, firstName, fmtDay, kind, money, riyadhToday, visible } from "./data";
import { useText } from "./i18n";
import MonthTotal from "./MonthTotal";
import { LOGO, LangButton, Money } from "./ui";

export default function Invoices({ me, rows, filters, setFilters, error, onRetry, onLeave, onRefused }) {
  const { t, lang, errorText } = useText();
  const { tab, q, from, to } = filters;
  const [dates, setDates] = useState(!!(from || to));
  const set = (change) => setFilters({ ...filters, ...change });
  const count = counts(rows), list = visible(rows, filters), cards = currentCards(me.cards, riyadhToday());
  const narrowed = q.trim() || from || to;
  return (
    <main className="sp-page">
      <div className="sp-top">
        <div className="sp-split">
          <div className="sp-row">
            <img src={LOGO} alt="GBE Logistics" width="44" height="44" />
            <div><h1>{t("list.hello", { name: firstName(me.full_name) })}</h1>
              {cards.length ? <bdi dir="ltr">{cards.join(" · ")}</bdi> : <span>{t("list.noCard")}</span>}</div>
          </div>
          <button type="button" className="sp-pill" onClick={onLeave}>{t("signOut")}</button>
        </div>
        <MonthTotal cards={me.cards} fresh={rows} onRefused={onRefused} />
        <div className="sp-tabs">
          {TABS.map(id => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => set({ tab: id })}><b>{count[id]}</b><span>{t(`list.tabs.${id}`)}</span></button>
          ))}
        </div>
      </div>
      <div className="sp-tools">
        <input type="search" inputMode="search" aria-label={t("list.search")} placeholder={t("list.search")} value={q} onChange={(e) => set({ q: e.target.value })} />
        <button type="button" aria-expanded={dates} className={from || to ? "on" : ""} onClick={() => setDates(!dates)}>{t("list.date")}</button>
        {dates && (
          <div className="sp-dates">
            <label>{t("list.from")}<input type="date" value={from} max={to || undefined} onChange={(e) => set({ from: e.target.value })} /></label>
            <label>{t("list.to")}<input type="date" value={to} min={from || undefined} onChange={(e) => set({ to: e.target.value })} /></label>
            {(from || to) && <button type="button" onClick={() => set({ from: "", to: "" })}>{t("list.clear")}</button>}
          </div>
        )}
      </div>
      <div className="sp-list">
        {error && <p role="alert" className="sp-alert">{errorText(error)} <button type="button" className="sp-link" onClick={onRetry}>{t("retry")}</button></p>}
        {list.map(r => (
          <a key={r.invoice_id} href={`#/invoice/${r.invoice_id}`} className="sp-card sp-item">
            <span className="sp-split"><Money value={money(r.cost)} /><span className={`sp-tag ${kind(r)}`}>{t(`tag.${kind(r)}`)}</span></span>
            <span className="sp-split sp-soft"><bdi dir="ltr">#{r.invoice_number}</bdi><span>{fmtDay(r.entry_date, lang, false)}</span><bdi dir="ltr">{r.card}</bdi></span>
            {r.changed && <span className="sp-said changed">{t("changed.title")}</span>}
            {["returned", "closed"].includes(kind(r)) && r.admin_note && <span className={`sp-said ${kind(r)}`}>{t("list.admin")} <bdi>{r.admin_note}</bdi></span>}
          </a>
        ))}
        {list.length === 0 && <p className="sp-empty">{t(!rows.length ? "list.emptyAll" : narrowed ? "list.noMatch" : "list.empty")}</p>}
        <LangButton className="sp-link sp-lang" />
      </div>
    </main>
  );
}
