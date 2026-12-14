// Statement: one row per day (opening, recharges, spent, closing); a day opens its own
// page with that day's recharges and invoices.
import { useNavigate, useParams } from "react-router-dom";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtDate, fmtMoney } from "../../lib/petroWallet";
import { dailyStatement, sumOf } from "../../lib/petroWalletData";
import { DetailHead, Empty, InvoiceTable, exportInvoices, rowLink, useWallet, EditRechargeButton, EditedBadge } from "./shared";

const money3 = (n) => Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

export default function PetroWalletStatement() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { statement, summary: s, range, link } = useWallet();
  const end = s.today < range.to ? s.today : range.to;
  const days = dailyStatement(statement, range.from, range.to, end).reverse();
  const tot = { recharges: sumOf(days, (d) => d.recharges + d.adjustments), spent: sumOf(days, (d) => d.spent), invoices: days.reduce((n, d) => n + d.invoices, 0) };

  function exportXlsx() {
    const cols = [
      { key: "date", header: t("petroWallet.pg.stmt.date"), width: 12 }, { key: "opening", header: t("petroWallet.pg.stmt.opening"), money: true },
      { key: "recharges", header: t("petroWallet.pg.stmt.recharges"), money: true }, { key: "fuel", header: t("petroWallet.svc.fuel"), money: true },
      { key: "services", header: t("petroWallet.svc.services"), money: true }, { key: "spent", header: t("petroWallet.pg.stmt.spent"), money: true },
      { key: "invoices", header: t("petroWallet.pg.stmt.invoices"), width: 9 }, { key: "closing", header: t("petroWallet.pg.stmt.closing"), money: true },
    ];
    const rows = days.slice().reverse().map(d => ({ date: d.date, opening: d.opening, recharges: d.recharges + d.adjustments, fuel: d.fuel, services: d.services, spent: d.spent, invoices: d.invoices, closing: d.closing }));
    downloadXlsx(`${t("petroWallet.pg.stmt.fileName")}-${range.from}_${range.to}.xlsx`, "Statement", cols, rows);
  }

  return (
    <>
      <DetailHead title={t("petroWallet.pg.stmt.title")} sub={t("petroWallet.pg.stmt.sub")} onExport={exportXlsx} exportDisabled={!days.length} />
      <section className="pw-card">
        {!days.length ? <Empty>{t("petroWallet.statement.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.stmt.date")}</th>
                <th className="num-cell">{t("petroWallet.pg.stmt.opening")}</th>
                <th className="num-cell">{t("petroWallet.pg.stmt.recharges")}</th>
                <th className="num-cell">{t("petroWallet.pg.stmt.spent")}</th>
                <th className="num-cell">{t("petroWallet.pg.stmt.closing")}</th>
              </tr></thead>
              <tbody>
                {days.map(d => (
                  <tr key={d.date} {...rowLink(() => navigate(link(`statement/${d.date}`)))} className={"pw-row-link" + (d.recharges ? " pw-in" : "")}>
                    <td className="pw-nowrap"><b>{fmtDate(d.date, lang)}</b></td>
                    <td className="num-cell">{fmtMoney(d.opening)}</td>
                    <td className="num-cell pw-green">
                      {d.recharges || d.adjustments ? fmtMoney(d.recharges + d.adjustments) : <span className="muted">—</span>}
                      {d.adjustments !== 0 && <span className="pw-age">{t("petroWallet.pg.stmt.withAdj", { amount: fmtMoney(d.adjustments) })}</span>}
                    </td>
                    <td className="num-cell">
                      {d.spent ? fmtMoney(d.spent) : <span className="muted">—</span>}
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: d.invoices })}</span>
                      {d.services !== 0 && <span className="pw-age">{t("petroWallet.svc.stmtServices", { amount: fmtMoney(d.services), n: d.serviceCount })}</span>}
                    </td>
                    <td className={"num-cell" + (d.closing < 0 ? " neg" : "")}><b>{fmtMoney(d.closing)}</b></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td>{t("petroWallet.pg.total")}</td>
                <td className="num-cell">{fmtMoney(days[days.length - 1].opening)}</td>
                <td className="num-cell">{fmtMoney(tot.recharges)}</td>
                <td className="num-cell">{fmtMoney(tot.spent)}<span className="pw-age">{t("petroWallet.pg.inv.count", { n: tot.invoices.toLocaleString("en-US") })}</span></td>
                <td className="num-cell">{fmtMoney(days[0].closing)}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

export function PetroWalletDay() {
  const { t, lang } = useLang();
  const { date } = useParams();
  const { statement, all, services, link, entries, isAdmin } = useWallet();
  const entryById = new Map((entries || []).map(e => [e.id, e]));
  const navigate = useNavigate();
  const [d] = dailyStatement(statement, date, date, date);
  const dayServices = (services || []).filter(s => s.date === date && !s.voided);
  const moves = statement.filter(r => r.row_date === date && (r.row_kind === "recharge" || r.row_kind === "adjustment"));
  const invoices = (all || []).filter(i => i.date === date).sort((a, b) => String(a.invoiceNumber).localeCompare(String(b.invoiceNumber)));

  return (
    <>
      <DetailHead title={t("petroWallet.pg.day.title", { date: fmtDate(date, lang) })} back="statement"
        onExport={() => exportInvoices(t, `${t("petroWallet.pg.day.fileName")}-${date}.xlsx`, invoices)} exportDisabled={!all || !invoices.length} />
      {d && (
        <section className="pw-mini-kpis four">
          <div><span>{t("petroWallet.pg.stmt.opening")}</span><b>{fmtMoney(d.opening)}</b></div>
          <div className="good"><span>{t("petroWallet.pg.stmt.recharges")}</span><b>{fmtMoney(d.recharges + d.adjustments)}</b></div>
          <div><span>{t("petroWallet.pg.stmt.spent")}</span><b>{fmtMoney(d.spent)}</b><small>{t("petroWallet.pg.inv.count", { n: d.invoices })}</small></div>
          <div><span>{t("petroWallet.pg.stmt.closing")}</span><b>{fmtMoney(d.closing)}</b></div>
        </section>
      )}
      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.day.moves")}</h3></div></header>
        {!moves.length ? <Empty>{t("petroWallet.pg.day.noMoves")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.day.kind")}</th><th>{t("petroWallet.pg.rech.request")}</th><th>{t("petroWallet.pg.rech.reference")}</th>
                <th>{t("petroWallet.pg.rech.method")}</th><th className="num-cell">{t("petroWallet.pg.rech.amount")}</th><th>{t("petroWallet.pg.rech.by")}</th>
                {isAdmin && <th aria-label={t("petroWallet.edit.button")} />}
              </tr></thead>
              <tbody>
                {moves.map(r => (
                  <tr key={r.entry_id}>
                    <td>{r.row_kind === "recharge" ? t("petroWallet.kind.recharge") : <>{t("petroWallet.kind.adjustment")}<span className="pw-age">{r.note}</span></>}</td>
                    <td dir="ltr" className="pw-nowrap">{r.request_number || "—"}{entryById.has(r.entry_id) && <EditedBadge entry={entryById.get(r.entry_id)} />}</td><td dir="ltr">{r.payment_reference || "—"}</td><td>{r.method || "—"}</td>
                    <td className="num-cell pw-green">{fmtMoney(Number(r.money_in || 0) - Number(r.money_out || 0))}</td>
                    <td className="muted" dir="ltr">{entryById.get(r.entry_id)?.created_by_email || r.created_by_email || "—"}</td>
                    {isAdmin && <td className="pw-nowrap">{entryById.has(r.entry_id) && <EditRechargeButton entry={entryById.get(r.entry_id)} />}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {dayServices.length > 0 && (
        <section className="pw-card">
          <header className="pw-card-head"><div><h3>{t("petroWallet.svc.title")}</h3></div>
            <button type="button" className="pw-link" onClick={() => navigate(link("services"))}>{t("petroWallet.pg.main.details")}</button></header>
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr><th>{t("petroWallet.svc.receipt")}</th><th>{t("petroWallet.svc.plate")}</th><th>{t("petroWallet.svc.type")}</th><th>{t("petroWallet.svc.project")}</th><th className="num-cell">{t("petroWallet.svc.totalCol")}</th></tr></thead>
              <tbody>{dayServices.map(s => (
                <tr key={s.id}><td dir="ltr"><b>{s.receipt}</b></td><td dir="ltr">{s.plate}</td><td>{t(`petroWallet.svc.types.${s.type === "oil_change" ? "oil_change" : "other"}`)}</td>
                  <td>{s.project}</td><td className="num-cell">{money3(s.total)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}
      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.day.invoices")}</h3></div></header>
        {all ? <InvoiceTable list={invoices} show={["branch", "person"]} /> : <Empty>{t("petroWallet.pg.loadingInvoices")}</Empty>}
      </section>
    </>
  );
}
