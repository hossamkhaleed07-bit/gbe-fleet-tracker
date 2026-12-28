// A supervisor-card invoice nobody has sent (078): to look at only.  There is nothing to
// approve or return until a supervisor sends it.
import { useSettlementText } from "../hooks/useSettlementText";
import { fmtDate, fmtMoney } from "../lib/petroWallet";
import { PILL } from "../lib/supervisorSettlements";

export default function UnsentDetail({ row }) {
  const { t, lang } = useSettlementText();
  const i = row.invoice, ltr = (v) => (v ? <span dir="ltr">{v}</span> : "—");
  return (
    <section className="svs-card svs-detail" aria-label={t("detail.label")}>
      <div className="svs-detail-head">
        <div><h2 dir="ltr">#{i.invoice_number}</h2><span className="svs-soft">{row.supervisor_name || t("unsent.nobody")}</span></div>
        <span dir="ltr" className="svs-total">{fmtMoney(i.cost)} <small>SAR</small></span>
      </div>
      <div><span className={`svs-pill ${PILL[row.status]}`}>{t(`status.${row.status}`)}</span></div>
      <p className="svs-soft">{t(`unsent.${row.status}`)}</p>
      {row.status === "hidden" && <div className="svs-note bad"><b>{t(`problem.${row.problem}`)}</b><br />{t(`fix.${row.problem}`)}</div>}
      {row.status === "not_sent" && row.supervisor_active === false && <div className="svs-note warn">{t("unsent.inactive")}</div>}
      <dl className="svs-facts">
        <div><dt>{t("detail.date")}</dt><dd>{fmtDate(i.entry_date, lang)}</dd></div>
        <div><dt>{t("detail.card")}</dt><dd>{ltr(row.problem === "two_cards" ? `${i.internal_number} / ${i.branch}` : row.card)}</dd></div>
        <div><dt>{t("detail.fuel")}</dt><dd>{ltr(i.fuel_type)}</dd></div>
        <div><dt>Status</dt><dd>{ltr(i.status)}</dd></div>
        <div><dt>Use Type</dt><dd>{ltr(i.use_type)}</dd></div>
        <div><dt>NID</dt><dd>{ltr(i.nid)}{row.driver_name && <small><bdi>{row.driver_name}</bdi></small>}</dd></div>
        <div className="wide"><dt>{t("detail.userName")}</dt><dd>{ltr(i.user_name)}</dd></div>
      </dl>
    </section>
  );
}
