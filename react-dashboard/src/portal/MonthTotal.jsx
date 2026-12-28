// The supervisor's fuel total for a month (079), under his name.  Totals only, for the whole
// calendar month in Riyadh; the list below still starts at the portal's start date.
import { useEffect, useState } from "react";
import { fmtMonth, heldInMonth, loadMonth, money, monthStart, riyadhToday } from "./data";
import { useText } from "./i18n";

// fresh: changes whenever the invoices were loaded again, so the total is too
export default function MonthTotal({ cards, fresh, onRefused }) {
  const { t, lang } = useText();
  const [previous, setPrevious] = useState(false);
  const [tries, setTries] = useState(0);
  const [loaded, setLoaded] = useState({ previous: null, data: null, failed: false });
  useEffect(() => {
    let live = true;
    loadMonth(previous).then(({ data, error }) => {
      if (live && !onRefused(error)) setLoaded(had => (error && had.previous === previous && had.data ? had : { previous, data, failed: !!error }));
    });
    return () => { live = false; };
  }, [previous, fresh, tries, onRefused]);
  const { data, failed } = loaded.previous === previous ? loaded : { data: null, failed: false };
  const month = data?.month || monthStart(riyadhToday(), previous);
  const none = data && data.invoices === 0 && !heldInMonth(cards, month);
  const part = (key) => <span>{t(`month.${key}`)} <bdi dir="ltr">{money(data[key])}</bdi></span>;
  return (
    <section className="sp-month" aria-label={t("month.label")}>
      <div className="sp-split">
        <p role="status">{t("month.title", { month: fmtMonth(month, lang) })} {data && !none && <span className="sp-month-sum"><b dir="ltr">{money(data.total)}</b> {t("month.sar")}</span>}
          {!data && !failed && <span>{t("loading")}</span>}</p>
        <button type="button" onClick={() => setPrevious(!previous)}>{t(previous ? "month.current" : "month.previous")}</button>
      </div>
      {failed && <p className="sp-month-note">{t("month.failed")} <button type="button" onClick={() => { setLoaded({ previous: null, data: null, failed: false }); setTries(n => n + 1); }}>{t("retry")}</button></p>}
      {none && <p className="sp-month-note">{t("month.noCard")}</p>}
      {data && !none && <p className="sp-month-parts">{part("sup_use")}{part("da_use")}{data.not_completed_invoices > 0 && part("not_completed")}</p>}
      {data?.other_invoices > 0 && <p className="sp-month-parts">{part("other")}</p>}
    </section>
  );
}
