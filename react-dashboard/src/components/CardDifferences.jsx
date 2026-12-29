import { Link } from "react-router-dom";
import { useSettlementText } from "../hooks/useSettlementText";
import { cardCode } from "../lib/supervisorSettlements";
import { fmtMoney } from "../lib/petroWallet";

// Where supervisor_cards and the project reports' list differ (nothing is changed automatically).
// short: one line with a link to the cards screen, where each difference is spelled out.
export default function CardDifferences({ diff, short, link }) {
  const { t, invoices } = useSettlementText();
  if (short) {
    const parts = [["shortProject", diff.project], ["shortNobody", diff.nobody], ["shortUnlisted", diff.unlisted]].filter(([, l]) => l.length).map(([k, l]) => t(`diff.${k}`, { n: l.length }));
    return parts.length > 0 && (
      <div className="svs-note warn split"><span>{t("diff.short")} {parts.join(" · ")}</span>{link && <Link to="/fuel-invoice/supervisor-settlements/cards">{t("diff.show")}</Link>}</div>
    );
  }
  const codes = (list) => list.map(cardCode).join(", ");
  return (
    <>
      {diff.project.length > 0 && <div className="svs-note bad">{t("diff.project", { cards: codes(diff.project) })}</div>}
      {diff.nobody.length > 0 && (
        <div className={"svs-note " + (diff.nobodyInvoices ? "bad" : "warn")}>
          {t("diff.nobody", { cards: codes(diff.nobody) })}
          {diff.nobodyInvoices > 0 && <> {t("diff.nobodyWaiting", { n: invoices(diff.nobodyInvoices), total: fmtMoney(diff.nobodyTotal) })}</>}
        </div>
      )}
      {diff.unlisted.length > 0 && <div className="svs-note warn">{t("diff.unlisted", { cards: codes(diff.unlisted) })}</div>}
    </>
  );
}
