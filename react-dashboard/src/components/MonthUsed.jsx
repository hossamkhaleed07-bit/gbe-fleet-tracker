// One supervisor's fuel total for the chosen month (079), with its split.
import { useSettlementText } from "../hooks/useSettlementText";
import { fmtMoney } from "../lib/petroWallet";

export default function MonthUsed({ used }) {
  const { t, invoices } = useSettlementText();
  if (!used) return <span className="num" dir="ltr">{fmtMoney(0)}</span>;
  const part = (key) => <small>{t(`cards.use.${key}`)} <bdi dir="ltr">{fmtMoney(used[key])}</bdi></small>;
  return (
    <>
      <span className="num" dir="ltr">{fmtMoney(used.total)}</span><small>{invoices(used.invoices)}</small>
      {part("sup_use")}{part("da_use")}
      {used.not_completed_invoices > 0 && part("not_completed")}{used.other_invoices > 0 && part("other")}
    </>
  );
}
