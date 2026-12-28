// The dialogs of "Supervisors and cards".  Each closes through onDone(message) after a save.
import { useState } from "react";
import { WalletModal } from "./WalletDialogs";
import { useSettlementText } from "../hooks/useSettlementText";
import { accountAction, cardCode, cardMark, cardNo, moveCard, nidOk, saveSupervisor, setCard } from "../lib/supervisorSettlements";
import { riyadhToday } from "../lib/petroWallet";

const startDay = (start) => { const d = riyadhToday(); return d < start ? start : d; };

function Form({ title, onClose, canSave, save, saveLabel, children }) {
  const { t, errorText } = useSettlementText();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (!canSave || saving) return;
    setSaving(true); setError("");
    const err = await save();
    setSaving(false);
    if (err) setError(errorText(err));
  }
  return (
    <WalletModal title={title} onClose={onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        {children}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("dialog.cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !canSave}>{saving ? t("dialog.saving") : saveLabel || t("dialog.save")}</button>
        </div>
      </form>
    </WalletModal>
  );
}

export function SupervisorDialog({ supervisor, onClose, onDone }) {
  const { t } = useSettlementText();
  const [name, setName] = useState(supervisor?.full_name || "");
  const [nid, setNid] = useState(supervisor?.nid || "");
  return (
    <Form title={t(supervisor ? "dialog.editTitle" : "dialog.addTitle")} onClose={onClose} canSave={!!name.trim() && nidOk(nid)}
      save={async () => { const { error } = await saveSupervisor(supervisor?.id, name, nid); if (!error) onDone(t("saved.supervisor")); return error; }}>
      <label className="wlt-field"><span>{t("dialog.name")}</span><input value={name} onChange={(e) => setName(e.target.value)} required autoFocus maxLength={120} /></label>
      <label className="wlt-field"><span>{t("dialog.nid")}</span><input value={nid} onChange={(e) => setNid(e.target.value)} dir="ltr" inputMode="numeric" maxLength={20} required /></label>
      {nid && !nidOk(nid) && <div className="wlt-warn" role="status">{t("dialog.nidBad")}</div>}
      <p className="wlt-help">{t("dialog.nidLogin")}</p>
    </Form>
  );
}

// card: an existing row to edit; otherwise a new card for supervisor
export function CardDialog({ supervisor, card, cards, names, startDate, onClose, onDone }) {
  const { t } = useSettlementText();
  const [code, setCode] = useState(card ? cardCode(card.card_no) : "");
  const [from, setFrom] = useState(card?.valid_from || startDay(startDate));
  const [to, setTo] = useState(card?.valid_to || "");
  const n = cardNo(code);
  const holder = !card && n ? cards.find(c => c.card_no === n && !c.valid_to) : null;
  const mark = n ? cardMark(n) : null;
  return (
    <Form title={`${t(card ? "dialog.editTitleCard" : "dialog.giveTitle")} · ${supervisor.full_name}`} onClose={onClose} canSave={!!n && !!from && (!to || to >= from) && !holder}
      save={async () => { const { error } = await setCard({ id: card?.id, supervisorId: supervisor.id, cardNo: n, from, to }); if (!error) onDone(t("saved.card")); return error; }}>
      <label className="wlt-field"><span>{t("dialog.cardNo")}</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" placeholder="GBE-CRD-" readOnly={!!card} required autoFocus={!card} /><small>{t("dialog.cardHint")}</small></label>
      {code && !n && <div className="wlt-warn" role="status">{t("dialog.cardBad")}</div>}
      {holder && <div className="wlt-warn" role="status">{t("dialog.heldBy", { card: cardCode(n), name: names[holder.supervisor_id] })}</div>}
      {!card && mark && <div className="wlt-warn" role="status">{t(`diff.${mark}`, { cards: cardCode(n) })}</div>}
      <div className="wlt-row2">
        <label className="wlt-field"><span>{t("dialog.from")}</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
        <label className="wlt-field"><span>{t("dialog.to")}</span><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {card && <p className="wlt-help">{t("dialog.editHelp")}</p>}
    </Form>
  );
}

export function MoveCardDialog({ card, supervisors, names, startDate, onClose, onDone }) {
  const { t } = useSettlementText();
  const [to, setTo] = useState("");
  const [from, setFrom] = useState(() => (startDay(startDate) > card.valid_from ? startDay(startDate) : ""));
  return (
    <Form title={`${t("dialog.moveTitle")} · ${cardCode(card.card_no)}`} onClose={onClose} canSave={!!to && !!from && from > card.valid_from}
      save={async () => { const { error } = await moveCard(card.card_no, to, from); if (!error) onDone(t("saved.moved")); return error; }}>
      <label className="wlt-field"><span>{t("dialog.moveTo")}</span>
        <select value={to} onChange={(e) => setTo(e.target.value)} required autoFocus>
          <option value="">{t("dialog.choose")}</option>
          {supervisors.filter(s => s.id !== card.supervisor_id).map(s => <option key={s.id} value={s.id}>{s.full_name}</option>)}
        </select></label>
      <label className="wlt-field"><span>{t("dialog.moveFrom")}</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
      {from && from <= card.valid_from && <div className="wlt-warn" role="status">{t("errors.SUP_PORTAL_CARD_DATES_INVALID")}</div>}
      <p className="wlt-help">{t("dialog.moveHelp", { name: names[card.supervisor_id] })}</p>
    </Form>
  );
}

// create | reset | deactivate | activate.  create and reset answer with a temporary password:
// it lives in this dialog only, and is gone when the dialog closes.
export function AccountDialog({ action, supervisor, onClose, onDone, onSaved }) {
  const { t } = useSettlementText();
  const [password, setPassword] = useState("");
  const [copied, setCopied] = useState(false);
  const name = supervisor.full_name;
  if (password) {
    return (
      <WalletModal title={t("dialog.passwordTitle")} onClose={() => {}}>
        <div className="wlt-modal-body">
          <p className="wlt-help">{t("dialog.passwordHelp", { name })}</p>
          <div className="svs-password"><code dir="ltr">{password}</code>
            <button type="button" className="btn" onClick={() => navigator.clipboard?.writeText(password).then(() => setCopied(true), () => {})}>{t(copied ? "dialog.copied" : "dialog.copy")}</button></div>
          <div className="wlt-modal-foot"><button type="button" className="btn btn-primary" onClick={() => onDone("")}>{t("dialog.done")}</button></div>
        </div>
      </WalletModal>
    );
  }
  return (
    <Form title={t(`dialog.${action}Title`)} onClose={onClose} canSave saveLabel={t("dialog.confirm")}
      save={async () => {
        const { data, error } = await accountAction(action, supervisor.id);
        if (error) { onSaved(); return error; }
        if (action !== "create" && action !== "reset") { onDone(t(action === "activate" ? "saved.activated" : "saved.deactivated")); return null; }
        if (!data?.password) return { message: "ACCOUNTS_FAILED" };
        setPassword(data.password); onSaved();
        return null;
      }}>
      <p className="wlt-help">{t(`dialog.${action}Help`, { name })}</p>
    </Form>
  );
}
