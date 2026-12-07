// Settlements: per deduction code settled in the range, totals only; a code opens its
// invoices.  Also the reconciliations page (balance in the app against ours).
import { useNavigate, useParams } from "react-router-dom";
import { Scale } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtDate, fmtMoney } from "../../lib/petroWallet";
import { codeInvoices, settlementsView } from "../../lib/petroWalletData";
import { DetailHead, Empty, InvoiceTable, exportInvoices, rowLink, useWallet, WaitForInvoices } from "./shared";

const NO_CODE = "_none"; // the URL of settled invoices with no deduction code

export default function PetroWalletSettlements() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { all, range, link } = useWallet();
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.set.title")} />;
  // Settled before the status history started (estimated date): their own group, not in the total.
  const v = settlementsView(all.filter(i => !i.estimated), range.from, range.to);
  const vb = settlementsView(all.filter(i => i.estimated), range.from, range.to);
  const day = (d) => fmtDate(d, lang);

  function exportXlsx() {
    const cols = [
      { key: "code", header: t("petroWallet.pg.set.code"), width: 22 }, { key: "date", header: t("petroWallet.pg.set.date"), width: 12 },
      { key: "estimated", header: t("petroWallet.pg.estimated"), width: 10 }, { key: "people", header: t("petroWallet.pg.set.people"), width: 9 },
      { key: "count", header: t("petroWallet.pg.cost.invoices"), width: 9 }, { key: "total", header: t("petroWallet.pg.set.total"), money: true },
    ];
    const rows = [...v.rows, ...vb.rows].map(r => ({ code: r.code || t("petroWallet.pg.set.noCode"), date: r.date, estimated: r.estimated ? "✓" : "", people: r.people, count: r.count, total: r.total }));
    downloadXlsx(`${t("petroWallet.pg.set.fileName")}-${range.from}_${range.to}.xlsx`, "Settlements", cols, rows);
  }

  return (
    <>
      <DetailHead title={t("petroWallet.pg.set.title")} sub={t("petroWallet.pg.set.sub")} onExport={exportXlsx} exportDisabled={!v.rows.length && !vb.rows.length} />
      {[v, vb].map((g, gi) => (gi === 1 && !g.rows.length) ? null : (
      <section className="pw-card" key={gi}>
        {gi === 1 && <header className="pw-card-head"><div><h3>{t("petroWallet.pg.acc.beforeTitle")}</h3><p>{t("petroWallet.pg.acc.beforeSub")}</p></div></header>}
        {!g.rows.length ? <Empty>{t("petroWallet.pg.set.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.set.code")}</th>
                <th>{t("petroWallet.pg.set.date")}</th>
                <th className="num-cell">{t("petroWallet.pg.set.people")}</th>
                <th className="num-cell">{t("petroWallet.pg.set.total")}</th>
              </tr></thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r.code || NO_CODE} {...rowLink(() => navigate(link(`settlements/${encodeURIComponent(r.code || NO_CODE)}`)))}>
                    <td>{r.code ? <span className="pw-code" dir="ltr">{r.code}</span> : <span className="pw-pill warn">{t("petroWallet.pg.set.noCode")}</span>}
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}</span></td>
                    <td className="pw-nowrap">{day(r.date)}{r.estimated && <span className="pw-pill pw-pill-sm" title={t("petroWallet.pg.estimatedHint")}>{t("petroWallet.pg.estimated")}</span>}</td>
                    <td className="num-cell">{r.people}</td>
                    <td className="num-cell"><b>{fmtMoney(r.total)}</b></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td colSpan={3}>{t("petroWallet.pg.total")} · {t("petroWallet.pg.set.codes", { n: g.rows.length })}</td>
                <td className="num-cell">{fmtMoney(g.total)}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
        {gi === 1 && <p className="wlt-note">{t("petroWallet.pg.estimatedHint")}</p>}
      </section>
      ))}
    </>
  );
}

export function PetroWalletCode() {
  const { t } = useLang();
  const { code: raw } = useParams();
  const code = raw === NO_CODE ? "" : raw;
  const { all } = useWallet();
  if (!all) return <WaitForInvoices title={code ? <span dir="ltr">{code}</span> : t("petroWallet.pg.set.noCode")} back="settlements" />;
  const list = codeInvoices(all, code);
  return (
    <>
      <DetailHead noRange title={code ? <span dir="ltr">{code}</span> : t("petroWallet.pg.set.noCode")} sub={t("petroWallet.pg.set.codeSub")} back="settlements"
        onExport={() => exportInvoices(t, `${code || "no-code"}.xlsx`, list)} exportDisabled={!list.length} />
      <section className="pw-card">
        <InvoiceTable list={list} show={["branch", "person", "settledOn"]} />
      </section>
    </>
  );
}

export function PetroWalletChecks() {
  const { t, lang } = useLang();
  const { checks, isAdmin, openDialog } = useWallet();
  const day = (v) => fmtDate(v, lang);
  const dateTime = (v) => (v ? `${fmtDate(v, lang)} · ${new Date(v).toLocaleTimeString(lang === "ar" ? "ar-u-nu-latn" : "en-GB", { hour: "2-digit", minute: "2-digit" })}` : "");
  const last = checks[0];

  function exportXlsx() {
    const cols = [
      { key: "date", header: t("petroWallet.recon.colDate"), width: 12 }, { key: "app", header: t("petroWallet.recon.colApp"), money: true },
      { key: "ours", header: t("petroWallet.recon.colOurs"), money: true }, { key: "diff", header: t("petroWallet.recon.colDiff"), money: true },
      { key: "loaded", header: t("petroWallet.recon.colLoadedTo"), width: 14 }, { key: "note", header: t("petroWallet.recon.colNote"), width: 30 },
      { key: "by", header: t("petroWallet.recon.colBy"), width: 26 },
    ];
    const rows = checks.map(c => ({ date: c.checked_on, app: Number(c.app_balance), ours: Number(c.system_balance), diff: Number(c.difference),
      loaded: c.invoices_loaded_to || "", note: c.note || "", by: c.created_by_email || "" }));
    downloadXlsx(`${t("petroWallet.pg.checks.fileName")}.xlsx`, "Checks", cols, rows);
  }

  return (
    <>
      <DetailHead noRange title={t("petroWallet.recon.title")} sub={t("petroWallet.recon.sub")} onExport={exportXlsx} exportDisabled={!checks.length}>
        {isAdmin && <button type="button" className="btn pw-export" onClick={() => openDialog("reconcile")}><Scale size={15} /> {t("petroWallet.actions.reconcile")}</button>}
      </DetailHead>
      <section className="pw-card">
        {!checks.length ? <Empty>{t("petroWallet.recon.none")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.recon.colDate")}</th>
                <th className="num-cell">{t("petroWallet.recon.colApp")}</th>
                <th className="num-cell">{t("petroWallet.recon.colOurs")}</th>
                <th className="num-cell">{t("petroWallet.recon.colDiff")}</th>
                <th>{t("petroWallet.recon.colLoadedTo")}</th>
                <th>{t("petroWallet.recon.colNote")}</th>
                <th>{t("petroWallet.recon.colBy")}</th>
              </tr></thead>
              <tbody>
                {checks.map(c => {
                  const d = Number(c.difference);
                  return (
                    <tr key={c.id}>
                      <td className="pw-nowrap">{day(c.checked_on)}</td>
                      <td className="num-cell">{fmtMoney(c.app_balance)}</td>
                      <td className="num-cell">{fmtMoney(c.system_balance)}</td>
                      <td className="num-cell">{d === 0 ? <span className="pw-pill ok">{t("petroWallet.recon.match")}</span>
                        : <span className="pw-pill bad">{d > 0 ? "+" : ""}{fmtMoney(d)}</span>}</td>
                      <td className="pw-nowrap">{day(c.invoices_loaded_to)}</td>
                      <td className="reason">{c.note || ""}</td>
                      <td className="muted">{c.created_by_email || "—"}<span className="wlt-recon-formula">{dateTime(c.created_at)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {last && Number(last.difference) !== 0 && <p className="wlt-note">{t("petroWallet.recon.diffHint")}</p>}
      </section>
    </>
  );
}
