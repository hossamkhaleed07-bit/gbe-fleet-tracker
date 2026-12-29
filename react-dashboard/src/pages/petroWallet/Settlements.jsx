// Settlements: per deduction code settled in the range, totals only; a code opens its
// invoices.  A code's real settlement date is set here (admins, 070); until then its date is
// estimated and it sits in its own group ("settled before tracking"), never in the period's
// settled total.  Also the reconciliations page (balance in the app against ours).
import { useNavigate, useParams } from "react-router-dom";
import { CalendarCheck, FileSpreadsheet, Scale, Upload } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtDate, fmtMoney } from "../../lib/petroWallet";
import { downloadSettlementsWorkbook } from "../../lib/petroSettlements";
import { codeInvoices, codeKey, settlementsView } from "../../lib/petroWalletData";
import { riyadhStamp } from "../../lib/petroWalletEditHistory";
import { DetailHead, Empty, InvoiceTable, Person, exportInvoices, rowLink, useWallet, WaitForInvoices } from "./shared";

const NO_CODE = "_none"; // the URL of settled invoices with no deduction code
const riyadhNow = () => `${riyadhStamp(new Date().toISOString())} (Riyadh)`;

// "estimated" / "set" next to a settlement date.
function DateSource({ source }) {
  const { t } = useLang();
  if (source === "estimate") return <span className="pw-pill pw-pill-sm warn" title={t("petroWallet.pg.estimatedHint")}>{t("petroWallet.pg.estimated")}</span>;
  if (source === "set") return <span className="pw-pill pw-pill-sm ok">{t("petroWallet.pg.set.source.set")}</span>;
  return null;
}

function SetDateButton({ code, label }) {
  const { t } = useLang();
  const { canEdit, openDialog } = useWallet();
  if (!canEdit) return null;
  if (label) return <button type="button" className="btn pw-export" onClick={() => openDialog("settlementDate", code || "")}><CalendarCheck size={15} /> {t("petroWallet.pg.set.setDate")}</button>;
  return (
    <button type="button" className="pw-icon-btn" title={t("petroWallet.pg.set.setDate")} aria-label={`${t("petroWallet.pg.set.setDate")} ${code}`}
      onClick={(e) => { e.stopPropagation(); openDialog("settlementDate", code); }}><CalendarCheck size={14} /></button>
  );
}

// The half-month settlement sheet (071): export it, then import the filled codes.
function SheetButtons() {
  const { t } = useLang();
  const { canEdit, openDialog } = useWallet();
  if (!canEdit) return null;
  return (
    <>
      <button type="button" className="btn pw-export" onClick={() => openDialog("settlementSheet", "export")}><FileSpreadsheet size={15} /> {t("petroWallet.pg.sheet.exportBtn")}</button>
      <button type="button" className="btn pw-export" onClick={() => openDialog("settlementSheet", "import")}><Upload size={15} /> {t("petroWallet.pg.sheet.importBtn")}</button>
    </>
  );
}

export default function PetroWalletSettlements() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { all, range, link, isAdmin, canEdit, userEmail } = useWallet();
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.set.title")} />;
  // Settled with an estimated date: their own group (by the invoices' period), not in the total.
  const v = settlementsView(all.filter(i => !i.estimated), range.from, range.to);
  const vb = settlementsView(all.filter(i => i.estimated), range.from, range.to);
  const day = (d) => fmtDate(d, lang);
  const span = (r) => (r.first === r.last ? day(r.first) : `${day(r.first)} – ${day(r.last)}`);

  const exportXlsx = () => downloadSettlementsWorkbook({ tracked: v, before: vb }, { from: range.from, to: range.to, by: userEmail, at: riyadhNow(), isAdmin });

  return (
    <>
      <DetailHead title={t("petroWallet.pg.set.title")} sub={t("petroWallet.pg.set.sub")} onExport={exportXlsx} exportDisabled={!v.rows.length && !vb.rows.length}>
        <SheetButtons />
        <SetDateButton label />
      </DetailHead>
      {[v, vb].map((g, gi) => (gi === 1 && !g.rows.length) ? null : (
      <section className="pw-card" key={gi}>
        {gi === 1 && <header className="pw-card-head"><div><h3>{t("petroWallet.pg.acc.beforeTitle")}</h3><p>{t("petroWallet.pg.acc.beforeSub")}</p></div></header>}
        {!g.rows.length ? <Empty>{t("petroWallet.pg.set.empty")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.set.code")}</th>
                <th>{t("petroWallet.pg.set.people")}</th>
                <th>{t("petroWallet.pg.set.invoiceDates")}</th>
                <th>{t("petroWallet.pg.set.date")}</th>
                <th className="num-cell">{t("petroWallet.pg.set.total")}</th>
                {canEdit && <th aria-label={t("petroWallet.pg.set.setDate")} />}
              </tr></thead>
              <tbody>
                {g.rows.map(r => (
                  <tr key={r.code || NO_CODE} {...rowLink(() => navigate(link(`settlements/${encodeURIComponent(r.code || NO_CODE)}`)))}>
                    <td>{r.code ? <span className="pw-code" dir="ltr">{r.code}</span> : <span className="pw-pill warn">{t("petroWallet.pg.set.noCode")}</span>}
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}</span></td>
                    <td>{r.people > 1 ? t("petroWallet.pg.set.peopleN", { n: r.people }) : <Person p={r.person} />}</td>
                    <td className="pw-nowrap muted">{span(r)}</td>
                    <td className="pw-nowrap">{day(r.date)}<DateSource source={r.source} /></td>
                    <td className="num-cell"><b>{fmtMoney(r.total)}</b></td>
                    {canEdit && <td>{r.code && <SetDateButton code={r.code} />}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td colSpan={4}>{t("petroWallet.pg.total")} · {t("petroWallet.pg.set.codes", { n: g.rows.length })}</td>
                <td className="num-cell">{fmtMoney(g.total)}</td>
                {canEdit && <td />}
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
  const { t, lang } = useLang();
  const { code: raw } = useParams();
  const code = raw === NO_CODE ? "" : raw;
  const { all, settlementDates } = useWallet();
  if (!all) return <WaitForInvoices title={code ? <span dir="ltr">{code}</span> : t("petroWallet.pg.set.noCode")} back="settlements" />;
  const list = codeInvoices(all, code);
  const log = code ? (settlementDates || []).filter(d => (d.code_key || codeKey(d.deduction_code)) === codeKey(code)).sort((a, b) => Number(b.id) - Number(a.id)) : [];
  const first = list[0];
  return (
    <>
      <DetailHead noRange title={code ? <span dir="ltr">{code}</span> : t("petroWallet.pg.set.noCode")} sub={t("petroWallet.pg.set.codeSub")} back="settlements"
        onExport={() => exportInvoices(t, `${code || "no-code"}.xlsx`, list)} exportDisabled={!list.length}>
        {code && list.length > 0 && <SetDateButton code={code} label />}
      </DetailHead>
      {code && first && (
        <section className="pw-card">
          <p className="pw-settle-now">
            <b>{t("petroWallet.pg.set.date")}:</b> {fmtDate(first.settledOn, lang)}<DateSource source={first.dateSource} />
            {first.dateSource === "set" && log[0] && <span className="muted"> · {t("petroWallet.pg.set.setBy", { by: log[0].set_by_email || "—", at: riyadhStamp(log[0].set_at) })}</span>}
          </p>
          {first.dateSource === "estimate" && <p className="wlt-note">{t("petroWallet.pg.estimatedHint")}</p>}
          <h4>{t("petroWallet.pg.set.log")}</h4>
          {!log.length ? <p className="muted">{t("petroWallet.pg.set.logEmpty")}</p> : (
            <div className="pw-table-wrap">
              <table className="pw-table pw-history">
                <thead><tr>
                  <th>{t("petroWallet.pg.set.logWhen")}</th><th>{t("petroWallet.pg.set.logWho")}</th>
                  <th>{t("petroWallet.pg.set.logDate")}</th><th>{t("petroWallet.pg.set.logNote")}</th>
                </tr></thead>
                <tbody>
                  {log.map((d, n) => (
                    <tr key={d.id}>
                      <td className="pw-nowrap" dir="ltr">{riyadhStamp(d.set_at)}</td>
                      <td dir="ltr">{d.set_by_email || "—"}</td>
                      <td className="pw-nowrap">{fmtDate(d.settled_on, lang)}{n > 0 && <span className="pw-pill pw-pill-sm">{t("petroWallet.pg.set.replaced")}</span>}</td>
                      <td>{d.note || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      <section className="pw-card">
        <InvoiceTable list={list} show={["branch", "person", "settledOn"]} />
      </section>
    </>
  );
}

export function PetroWalletChecks() {
  const { t, lang } = useLang();
  const { checks, canEdit, openDialog } = useWallet();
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
        {canEdit && <button type="button" className="btn pw-export" onClick={() => openDialog("reconcile")}><Scale size={15} /> {t("petroWallet.actions.reconcile")}</button>}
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
