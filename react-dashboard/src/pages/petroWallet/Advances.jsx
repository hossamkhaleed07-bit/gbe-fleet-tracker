// Advances: every person who still owes fuel (any date), one compact row each, the
// aging by month, filters by card and use type.  A person opens their own statement.
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtDate, fmtMoney, fmtMonth, monthParts } from "../../lib/petroWallet";
import { advancesView, personView, sumOf } from "../../lib/petroWalletData";
import { DetailHead, Empty, InvoiceTable, Person, exportInvoices, personLabel, rowLink, useWallet, WaitForInvoices } from "./shared";

export default function PetroWalletAdvances() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { all, summary: s, link } = useWallet();
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.adv.title")} />;
  const card = params.has("card") ? params.get("card") : null;
  const useType = params.has("use") ? params.get("use") : null;
  const onlyOverdue = params.get("show") === "overdue";
  const v = advancesView(all, s.today, { card, useType });
  const people = onlyOverdue ? v.people.filter(p => p.overdue > 0) : v.people;
  const labelOfUse = (u) => (u === "" ? t("petroWallet.pg.card.noUseType") : u);
  const day = (d) => fmtDate(d, lang);

  function setFilter(k, val) {
    const next = new URLSearchParams(params);
    if (val == null) next.delete(k); else next.set(k, val);
    setParams(next, { replace: true });
  }

  function exportXlsx() {
    const cols = [
      { key: "person", header: t("petroWallet.pg.inv.person"), width: 26 }, { key: "nid", header: "NID", width: 9 },
      { key: "card", header: t("petroWallet.pg.inv.card"), width: 14 }, { key: "count", header: t("petroWallet.pg.cost.invoices"), width: 9 },
      { key: "open", header: t("petroWallet.pg.adv.open"), money: true }, { key: "overdue", header: t("petroWallet.pg.adv.overdue"), money: true },
      { key: "age", header: t("petroWallet.pg.adv.age"), width: 10 }, { key: "last", header: t("petroWallet.pg.adv.lastSettled"), width: 14 },
    ];
    const rows = people.map(p => ({ person: personLabel(t, p), nid: p.nidLast4 ? `•••${p.nidLast4}` : "", card: p.card, count: p.count, open: p.open,
      overdue: p.overdue, age: p.oldestDays, last: p.lastSettled ? p.lastSettled.date : "" }));
    downloadXlsx(`${t("petroWallet.pg.adv.fileName")}-${s.today}.xlsx`, "Advances", cols, rows);
  }

  return (
    <>
      <DetailHead noRange title={t("petroWallet.pg.adv.title")} sub={t("petroWallet.pg.adv.sub", { date: day(v.periodStart) })} onExport={exportXlsx} exportDisabled={!people.length} />

      <section className="pw-mini-kpis four">
        <div><span>{t("petroWallet.pg.adv.open")}</span><b>{fmtMoney(v.total.open)}</b><small>{t("petroWallet.pg.adv.people", { n: v.total.people })}</small></div>
        <div className={v.total.overdue > 0 ? "bad" : ""}><span>{t("petroWallet.pg.adv.overdue")}</span><b>{fmtMoney(v.total.overdue)}</b><small>{t("petroWallet.pg.adv.people", { n: v.total.overduePeople })}</small></div>
        <div><span>{t("petroWallet.pg.cost.invoices")}</span><b>{v.total.count.toLocaleString("en-US")}</b>{v.total.waiting > 0 && <small>{t("petroWallet.pg.adv.waiting", { n: v.total.waiting })}</small>}</div>
        <div><span>{t("petroWallet.pg.adv.asOf")}</span><b>{day(s.today)}</b><small>{t("petroWallet.pg.adv.anyDate")}</small></div>
      </section>

      <section className="pw-card">
        <div className="pw-filter-row">
          <label className="pw-select">
            <span>{t("petroWallet.pg.inv.card")}</span>
            <select value={card ?? "__all"} onChange={e => setFilter("card", e.target.value === "__all" ? null : e.target.value)}>
              <option value="__all">{t("petroWallet.pg.all")}</option>
              {v.cards.map(c => <option key={c} value={c}>{c || t("petroWallet.pg.adv.noCard")}</option>)}
            </select>
          </label>
          <div className="pw-filters" role="group" aria-label={t("petroWallet.pg.inv.useType")}>
            {[null, ...v.useTypes.map(u => u.useType)].map(u => (
              <button key={u ?? "__all"} type="button" className={useType === u ? "active" : ""} aria-pressed={useType === u} onClick={() => setFilter("use", u)}>
                {u == null ? t("petroWallet.pg.all") : labelOfUse(u)}
                {u != null && <span>{fmtMoney(v.useTypes.find(x => x.useType === u).sar)}</span>}
              </button>
            ))}
          </div>
          <label className="wlt-check pw-check-inline">
            <input type="checkbox" checked={onlyOverdue} onChange={e => setFilter("show", e.target.checked ? "overdue" : null)} />
            {t("petroWallet.pg.adv.onlyOverdue")}
          </label>
        </div>

        {!people.length ? <Empty>{t("petroWallet.pg.adv.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.inv.person")}</th>
                <th>{t("petroWallet.pg.inv.card")}</th>
                <th className="num-cell">{t("petroWallet.pg.adv.open")}</th>
                <th className="num-cell">{t("petroWallet.pg.adv.overdue")}</th>
                <th>{t("petroWallet.pg.adv.lastSettled")}</th>
              </tr></thead>
              <tbody>
                {people.map(p => (
                  <tr key={p.key} {...rowLink(() => navigate(link(`advances/${p.person}`)))}>
                    <td><Person p={p} /></td>
                    <td>{p.card ? <span className="pw-code" dir="ltr">{p.card}</span> : "—"}</td>
                    <td className="num-cell"><b>{fmtMoney(p.open)}</b><span className="pw-age">{t("petroWallet.pg.inv.count", { n: p.count })}</span></td>
                    <td className="num-cell">
                      {p.overdue > 0 ? <span className="pw-red"><b>{fmtMoney(p.overdue)}</b></span> : <span className="muted">—</span>}
                      <span className={`pw-pill pw-pill-sm ${p.oldestDays > 60 ? "bad" : p.oldestDays > 30 ? "warn" : "ok"}`}>{t("petroWallet.pg.adv.days", { n: p.oldestDays })}</span>
                    </td>
                    <td className="pw-nowrap">{p.lastSettled ? <>{day(p.lastSettled.date)}{p.lastSettled.estimated && <span className="pw-pill pw-pill-sm" title={t("petroWallet.pg.estimatedHint")}>{t("petroWallet.pg.estimated")}</span>}</> : <span className="muted">{t("petroWallet.pg.adv.never")}</span>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td colSpan={2}>{t("petroWallet.pg.total")} · {t("petroWallet.pg.adv.people", { n: people.length })}</td>
                <td className="num-cell">{fmtMoney(sumOf(people, (p) => p.open))}</td>
                <td className="num-cell">{fmtMoney(sumOf(people, (p) => p.overdue))}</td>
                <td />
              </tr></tfoot>
            </table>
          </div>
        )}
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.adv.aging")}</h3><p>{t("petroWallet.pg.adv.agingSub")}</p></div></header>
        {!v.months.length ? <Empty>{t("petroWallet.pg.adv.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.adv.month")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.invoices")}</th>
                <th className="num-cell">{t("petroWallet.pg.adv.peopleCol")}</th>
                <th className="num-cell">{t("petroWallet.pg.adv.open")}</th>
                <th>{t("petroWallet.pg.adv.age")}</th>
              </tr></thead>
              <tbody>
                {v.months.map(m => {
                  const { y, m: mm } = monthParts(m.month);
                  return (
                    <tr key={m.month}>
                      <td><b>{fmtMonth(y, mm, lang)}</b></td>
                      <td className="num-cell">{m.count.toLocaleString("en-US")}</td>
                      <td className="num-cell">{m.people}</td>
                      <td className="num-cell"><b>{fmtMoney(m.sar)}</b></td>
                      <td><span className={`pw-pill ${m.oldestDays > 60 ? "bad" : m.oldestDays > 30 ? "warn" : "ok"}`}>{t("petroWallet.pg.adv.days", { n: m.oldestDays })}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

// One person's advances, any date.
export function PetroWalletPerson() {
  const { t } = useLang();
  const { person } = useParams();
  const { all } = useWallet();
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.person.title")} back="advances" />;
  const p = personView(all, person);
  if (!p) {
    return <><DetailHead noRange title={t("petroWallet.pg.person.title")} back="advances" /><section className="pw-card"><Empty>{t("petroWallet.pg.person.none")}</Empty></section></>;
  }
  const label = personLabel(t, p);
  return (
    <>
      <DetailHead noRange title={<bdi>{label}{p.nidLast4 ? <span className="pw-title-nid" dir="ltr"> •••{p.nidLast4}</span> : null}</bdi>} sub={t("petroWallet.pg.person.sub")} back="advances"
        onExport={() => exportInvoices(t, `${t("petroWallet.pg.person.fileName")}-${p.nidLast4 || p.card || "card"}.xlsx`, p.list)} />
      <section className="pw-mini-kpis">
        <div><span>{t("petroWallet.pg.card.consumed")}</span><b>{fmtMoney(p.consumed)}</b><small>{t("petroWallet.pg.inv.count", { n: p.count })}</small></div>
        <div className={p.open > 0 ? "bad" : ""}><span>{t("petroWallet.pg.cost.open")}</span><b>{fmtMoney(p.open)}</b></div>
        <div className="good"><span>{t("petroWallet.pg.cost.settled")}</span><b>{fmtMoney(p.settled)}</b></div>
      </section>
      <section className="pw-card">
        <InvoiceTable list={p.list} show={["branch", "code", "settledOn"]} />
      </section>
    </>
  );
}
