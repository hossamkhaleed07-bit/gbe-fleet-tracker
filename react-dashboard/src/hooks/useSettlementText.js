import { useLang } from "../contexts/LanguageContext";
import { settlementError } from "../lib/supervisorSettlements";

// t() of Supervisor Settlements, with its counted invoices and its error messages.
export function useSettlementText() {
  const { t: all, lang } = useLang();
  const t = (k, v) => all(`supervisorSettlements.${k}`, v);
  const invoices = (n) => t(`invoices.${n === 1 ? "one" : n === 2 ? "two" : n % 100 >= 3 && n % 100 <= 10 ? "few" : "many"}`, { n });
  const errorText = (error) => { const e = settlementError(error); return e ? t(`errors.${e.key}`, { value: e.value }) : ""; };
  return { t, lang, invoices, errorText };
}
