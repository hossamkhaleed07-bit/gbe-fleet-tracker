// One submission: original against proposed, flags, history, and approve / return / close.
import { useEffect, useState } from "react";
import { useSettlementText } from "../hooks/useSettlementText";
import { approvalBlock, approve, closeSettlement, fmtAt, invoiceOf, isWaiting, loadHistory, returnToSupervisor } from "../lib/supervisorSettlements";
import { fmtDate, fmtMoney } from "../lib/petroWallet";

const FIELD_NAME = {
  data_source: "Data Source", invoice_number: "Invoice Number", internal_number: "Internal Number", branch: "Branch", entry_date: "Date", cost: "Cost", amount: "Amount",
  vat: "VAT", fuel_type: "Fuel Type", card_type: "Card Type", user_name: "User Name", status: "Status", use_type: "Use Type", nid: "NID", deduction_code: "Deduction Code",
};
const fieldNames = (keys) => keys.map(k => FIELD_NAME[k] || k).join(", ");

// Approved, then the invoice was changed (080): what the supervisor sent next to what it says now.
function Changes({ fields, sent, now }) {
  const { t } = useSettlementText();
  const show = (f, v) => (v == null ? <span className="svs-soft">{t("detail.blank")}</span> : <span dir="ltr">{f === "cost" ? fmtMoney(v) : v}</span>);
  return (
    <div className="svs-changes">
      <div className="svs-note warn"><b>{t("changed.mark")}</b><br />{t("changed.why")}</div>
      <table className="svs-compare">
        <thead><tr><th scope="col">{t("detail.field")}</th><th scope="col">{t("changed.sent")}</th><th scope="col">{t("changed.now")}</th></tr></thead>
        <tbody>{["use_type", "nid", "cost"].map(f => (
          <tr key={f} className={fields.includes(f) ? "on" : ""}><th scope="row">{FIELD_NAME[f]}</th><td>{show(f, sent[f])}</td><td>{show(f, now[f])}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export default function SettlementDetail({ row, canEdit, onChanged }) {
  const { t, lang, errorText } = useSettlementText();
  const [mode, setMode] = useState("idle");        // idle | return | close
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [history, setHistory] = useState([]);

  useEffect(() => {
    let live = true;
    loadHistory(row.invoice_id).then(r => { if (live) setHistory(r.data || []); });
    return () => { live = false; };
  }, [row.invoice_id, row.version]);

  const invoice = invoiceOf(row);
  const original = row.original || {};
  const block = isWaiting(row) ? approvalBlock(row) : null;
  const canClose = canEdit && (isWaiting(row) || row.status === "returned");
  const blank = <span className="svs-soft">{t("detail.blank")}</span>;

  async function run(action, done) {
    setBusy(true); setError("");
    const { error: err } = await action();
    setBusy(false);
    if (err) {
      setError(errorText(err).replace(/\(([a-z_, ]+)\)/, (_, list) => `(${fieldNames(list.split(", "))})`));
      // somebody else acted, or the invoice changed: show what it is now
      if (/CHANGED|SETTLED|DELETED|NOT_FOUND/.test(err.message || "")) onChanged();
      return;
    }
    setMode("idle"); setComment(""); setResult(t(`result.${done}`));
    onChanged();
  }
  const cancel = () => { setMode("idle"); setComment(""); setError(""); };
  const text = comment.trim();

  return (
    <section className="svs-card svs-detail" aria-label={t("detail.label")}>
      <div className="svs-detail-head">
        <div>
          <h2 dir="ltr">#{invoice.invoice_number}</h2>
          <span className="svs-soft">{t("detail.sent", { name: row.supervisor_name, at: fmtAt(row.submitted_at, lang) })}</span>
        </div>
        <span dir="ltr" className="svs-total">{fmtMoney(invoice.cost)} <small>SAR</small></span>
      </div>

      {row.changed && <Changes {...row.changed} />}

      <table className="svs-compare">
        <thead><tr><th scope="col">{t("detail.field")}</th><th scope="col">{t("detail.original")}</th><th scope="col">{t("detail.proposed")}</th></tr></thead>
        <tbody>
          <tr><th scope="row">Use Type</th><td>{original.use_type ? <span dir="ltr">{original.use_type}</span> : blank}</td><td><b dir="ltr">{row.proposed_use_type}</b></td></tr>
          <tr><th scope="row">NID</th><td>{original.nid ? <span dir="ltr">{original.nid}</span> : blank}</td>
            <td><b dir="ltr">{row.proposed_nid}</b>
              {row.directory_state === "found"
                ? <div className="svs-good">{t("detail.found", { name: row.directory_name })}</div>
                : <div className="svs-bad">{t(`detail.${row.directory_state}`)}</div>}
              {row.proposed_use_type === "SUP Use" && <div className="svs-soft">{t("detail.ownNid")}</div>}</td></tr>
          <tr><th scope="row">Status</th><td>{original.status ? <span dir="ltr">{original.status}</span> : blank}</td>
            <td><b dir="ltr">Being Processed</b><div className="svs-soft">{t("detail.auto")}</div></td></tr>
        </tbody>
      </table>

      {["own_nid", "warning_accepted", "user_name_other_nid", "user_name_no_nid"].filter(f => row.flags.includes(f)).map(f => (
        <div key={f} className="svs-note warn">{t(`flag.${f}`)}</div>
      ))}
      {block && !result && <div className="svs-note bad" role="status">{t(`block.${block}`, { fields: fieldNames(row.changed_fields || []) })}</div>}

     <div className="svs-text"><span>{t("detail.notes")}</span><p>{row.supervisor_note || t("detail.noNotes")}</p></div>
      {row.admin_note && <div className="svs-text"><span>{t("detail.adminNote")}</span><p>{row.admin_note}</p></div>}

      {result && <p role="status" className="svs-note good">{result}</p>}
      {error && <p role="alert" className="svs-note bad">{error}</p>}

      {mode !== "idle" && canClose && (
        <label className="svs-comment">
          <span>{t(mode === "return" ? "action.returnReason" : "action.closeReason")}</span>
          <textarea rows={3} maxLength={1000} autoFocus value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t(mode === "return" ? "action.returnHint" : "action.closeHint")} />
          {mode === "close" && <small>{t("action.closeHelp")}</small>}
        </label>
      )}
      {canClose && (
        <div className="svs-actions">
          {mode === "idle" && isWaiting(row) && (
            <>
              <button type="button" className="svs-btn primary" disabled={busy || !!block} onClick={() => run(() => approve(row), "approved")}>{busy ? t("action.working") : t("action.approve")}</button>
              <button type="button" className="svs-btn" disabled={busy || block === "deleted" || block === "settled"} onClick={() => { setMode("return"); setError(""); }}>{t("action.return")}</button>
            </>
          )}
          {mode === "idle" && <button type="button" className="svs-link" disabled={busy} onClick={() => { setMode("close"); setError(""); }}>{t("action.close")}</button>}
          {mode === "return" && <button type="button" className="svs-btn danger" disabled={busy || !text} onClick={() => run(() => returnToSupervisor(row, text), "returned")}>{busy ? t("action.working") : t("action.sendReturn")}</button>}
          {mode === "close" && <button type="button" className="svs-btn danger" disabled={busy || !text} onClick={() => run(() => closeSettlement(row, text), "closed")}>{busy ? t("action.working") : t("action.sendClose")}</button>}
          {mode !== "idle" && <button type="button" className="svs-btn" disabled={busy} onClick={cancel}>{t("action.cancel")}</button>}
        </div>
      )}

      <dl className="svs-facts">
        <div><dt>{t("detail.date")}</dt><dd>{fmtDate(invoice.entry_date, lang)}</dd></div>
        <div><dt>{t("detail.card")}</dt><dd dir="ltr">{row.card}</dd></div>
        <div><dt>{t("detail.fuel")}</dt><dd dir="ltr">{invoice.fuel_type || "—"}</dd></div>
        <div className="wide"><dt>{t("detail.userName")}</dt><dd dir="ltr">{invoice.user_name || "—"}</dd></div>
      </dl>


      {history.length > 0 && (
        <div className="svs-history">
          <h3>{t("detail.history")}</h3>
          <ul>{[...history].reverse().map(h => (
            <li key={h.id}><span>{t(`event.${h.action}`)}{h.by_email && <small dir="ltr"> {h.by_email}</small>}</span><span className="svs-soft">{fmtAt(h.at, lang)}</span>
              {!h.by_supervisor && h.note && <p>{h.note}</p>}</li>
          ))}</ul>
        </div>
      )}
    </section>
  );
}
