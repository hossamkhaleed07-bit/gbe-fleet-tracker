// Recharges: every amount that entered the wallet in the range, per month with
// subtotals, the grand total and the opening balance on top.
import { Fragment } from "react";
import { FileSpreadsheet, Plus } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtDate, fmtMoney, fmtMonth, monthParts, periodSummary } from "../../lib/petroWallet";
import { rechargesView } from "../../lib/petroWalletData";
import { DetailHead, EditRechargeButton, EditedBadge, Empty, useWallet } from "./shared";

export default function PetroWalletRecharges() {
  const { t, lang } = useLang();
  const { entries, statement, summary: s, range, isAdmin, openDialog } = useWallet();
  const v = rechargesView(entries, range.from, range.to);
  const ps = periodSummary(statement, range.from, range.to, s.invoices_loaded_to);
  const day = (d) => fmtDate(d, lang);
  const method = (m) => m || "—";

  function exportXlsx() {
    const cols = [
      { key: "date", header: t("petroWallet.pg.rech.date"), width: 12 }, { key: "request", header: t("petroWallet.pg.rech.request"), width: 18 },
      { key: "reference", header: t("petroWallet.pg.rech.reference"), width: 22 }, { key: "method", header: t("petroWallet.pg.rech.method"), width: 16 },
      { key: "amount", header: t("petroWallet.pg.rech.amount"), money: true }, { key: "by", header: t("petroWallet.pg.rech.by"), width: 26 },
      { key: "source", header: t("petroWallet.pg.rech.source"), width: 10 },
    ];
    const rows = [];
    for (const m of v.months) {
      for (const e of m.rows) rows.push({ date: e.entry_date, request: e.request_number, reference: e.payment_reference || "", method: e.method || "", amount: e.amount, by: e.created_by_email || "", source: e.source === "excel" ? "Excel" : "" });
      rows.push({ date: "", request: t("petroWallet.pg.rech.monthTotal", { month: fmtMonth(monthParts(m.month).y, monthParts(m.month).m, lang) }), amount: m.total });
    }
    rows.push({ date: "", request: t("petroWallet.pg.rech.grandTotal"), amount: v.total });
    downloadXlsx(`${t("petroWallet.pg.rech.fileName")}-${range.from}_${range.to}.xlsx`, "Recharges", cols, rows);
  }

  return (
    <>
      <DetailHead title={t("petroWallet.pg.rech.title")} sub={t("petroWallet.pg.rech.sub")} onExport={exportXlsx} exportDisabled={!v.count}>
        {isAdmin && <>
          <button type="button" className="btn btn-primary pw-export" onClick={() => openDialog("entry", "recharge")}><Plus size={15} /> {t("petroWallet.actions.recharge")}</button>
          <button type="button" className="btn pw-export" onClick={() => openDialog("import")}><FileSpreadsheet size={15} /> {t("petroWallet.actions.import")}</button>
        </>}
      </DetailHead>

      <section className="pw-mini-kpis">
        <div><span>{t("petroWallet.pg.rech.walletOpening")}</span><b>{v.opening ? fmtMoney(v.opening.total) : "—"}</b>
          <small>{!v.opening ? "" : v.opening.correction
            ? t("petroWallet.pg.rech.walletOpeningParts", { opening: fmtMoney(v.opening.amount), adj: fmtMoney(v.opening.correction), date: day(v.opening.date) })
            : day(v.opening.date)}</small></div>
        <div><span>{t("petroWallet.pg.rech.periodOpening")}</span><b>{fmtMoney(ps.opening)}</b><small>{t("petroWallet.pg.rech.periodOpeningHint", { date: day(range.from) })}</small></div>
        <div className="good"><span>{t("petroWallet.pg.rech.grandTotal")}</span><b>{fmtMoney(v.total)}</b><small>{t("petroWallet.pg.rech.count", { n: v.count })}</small></div>
      </section>

      <section className="pw-card">
        {!v.count ? <Empty>{t("petroWallet.pg.rech.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.rech.date")}</th>
                <th>{t("petroWallet.pg.rech.request")}</th>
                <th>{t("petroWallet.pg.rech.reference")}</th>
                <th>{t("petroWallet.pg.rech.method")}</th>
                <th className="num-cell">{t("petroWallet.pg.rech.amount")}</th>
                <th>{t("petroWallet.pg.rech.by")}</th>
                {isAdmin && <th aria-label={t("petroWallet.edit.button")} />}
              </tr></thead>
              <tbody>
                {v.months.map(m => {
                  const { y, m: mm } = monthParts(m.month);
                  return (
                    <Fragment key={m.month}>
                      {m.rows.map(e => (
                        <tr key={e.id}>
                          <td className="pw-nowrap">{day(e.entry_date)}</td>
                          <td className="pw-nowrap" dir="ltr"><b>{e.request_number}</b>{e.source === "excel" && <span className="pw-pill pw-pill-sm">{t("petroWallet.statement.fromExcel")}</span>}<EditedBadge entry={e} /></td>
                          <td dir="ltr">{e.payment_reference || "—"}</td>
                          <td>{method(e.method)}</td>
                          <td className="num-cell pw-green">{fmtMoney(e.amount)}</td>
                          <td className="muted" dir="ltr">{e.created_by_email || "—"}</td>
                          {isAdmin && <td className="pw-nowrap"><EditRechargeButton entry={e} /></td>}
                        </tr>
                      ))}
                      <tr className="pw-subtotal">
                        <td colSpan={4}>{t("petroWallet.pg.rech.monthTotal", { month: fmtMonth(y, mm, lang) })} · {t("petroWallet.pg.rech.count", { n: m.rows.length })}</td>
                        <td className="num-cell">{fmtMoney(m.total)}</td>
                        <td colSpan={isAdmin ? 2 : 1} />
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot><tr>
                <td colSpan={4}>{t("petroWallet.pg.rech.grandTotal")} · {t("petroWallet.pg.rech.count", { n: v.count })}</td>
                <td className="num-cell">{fmtMoney(v.total)}</td>
                <td colSpan={isAdmin ? 2 : 1} />
              </tr></tfoot>
            </table>
          </div>
        )}
        {v.adjustments.length > 0 && (
          <p className="wlt-note">{t("petroWallet.pg.rech.adjustments", { n: v.adjustments.length, amount: fmtMoney(v.adjustmentsTotal) })}</p>
        )}
      </section>
    </>
  );
}
