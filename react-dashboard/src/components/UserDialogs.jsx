// The dialogs of the Users page.  A temporary password lives in its dialog only, and is gone
// when that closes.
import { useState } from "react";
import { WalletModal } from "./WalletDialogs";
import { useLang } from "../contexts/LanguageContext";
import { DEPARTMENTS, PROJECTS, rolesFor, userAction, usersError } from "../lib/usersAdmin";

function useUsersText() {
  const { t } = useLang();
  return (k, v) => t(`users.${k}`, v);
}

function Form({ title, onClose, saveLabel, danger, save, children }) {
  const t = useUsersText();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (saving) return;
    setSaving(true); setError("");
    const err = await save();
    if (err) { setSaving(false); setError(t(`errors.${usersError(err)}`)); }
  }
  return (
    <WalletModal title={title} onClose={saving ? () => {} : onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        {children}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>{t("cancel")}</button>
          <button type="submit" className={danger ? "btn btn-danger" : "btn btn-primary"} disabled={saving}>{saving ? t("saving") : saveLabel}</button>
        </div>
      </form>
    </WalletModal>
  );
}

function PasswordDialog({ password, name, onDone }) {
  const t = useUsersText();
  const [copied, setCopied] = useState(false);
  return (
    <WalletModal title={t("passwordTitle")} onClose={() => {}}>
      <div className="wlt-modal-body">
        <p className="wlt-help">{t("passwordHelp", { name })}</p>
        <div className="svs-password"><code dir="ltr">{password}</code>
          <button type="button" className="btn" onClick={() => navigator.clipboard?.writeText(password).then(() => setCopied(true), () => {})}>{t(copied ? "copied" : "copy")}</button></div>
        <div className="wlt-modal-foot"><button type="button" className="btn btn-primary" onClick={onDone}>{t("done")}</button></div>
      </div>
    </WalletModal>
  );
}

// user: null = a new one.  An account without a row yet (registered: false) is finished here too.
export function UserDialog({ user, onClose, onDone, onSaved }) {
  const t = useUsersText();
  const finishing = !!user && !user.registered;
  const [f, setF] = useState({ full_name: user?.full_name || "", email: user?.email || "", role: user?.role || "admin", project: user?.project || "", department: user?.department || "" });
  const [password, setPassword] = useState("");
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const needsProject = f.role === "project_supervisor", name = f.full_name.trim() || f.email;
  const accessChanged = !!user && !finishing && (f.role !== user.role || (needsProject && f.project !== (user.project || "")));
  if (password) return <PasswordDialog password={password} name={name} onDone={() => onDone("")} />;
  return (
    <Form title={finishing ? t("actions.finish") : t(user ? "actions.edit" : "add")} saveLabel={finishing ? t("actions.finish") : t(user ? "save" : "create")} onClose={onClose}
      save={async () => {
        const { data, error } = await userAction(!user ? "create" : finishing ? "finish" : "update", user?.id,
          { full_name: f.full_name, role: f.role, project: needsProject ? f.project : "", department: f.department, ...(user ? {} : { email: f.email }) });
        if (error) { onSaved(); return error; }
        if (data?.password) { setPassword(data.password); onSaved(); return null; }
        if (!user) return { message: "FAILED" };
        onDone(t("saved"));
        return null;
      }}>
      {finishing && <div className="wlt-warn" role="status">{t("help.finishNew")}</div>}
      <label className="wlt-field"><span>{t("full_name")}</span><input value={f.full_name} onChange={set("full_name")} required autoFocus maxLength={120} /></label>
      <label className="wlt-field"><span>{t("email")}</span><input type="email" dir="ltr" value={f.email} onChange={set("email")} required readOnly={!!user} maxLength={254} autoComplete="off" /></label>
      <label className="wlt-field"><span>{t("role")}</span>
        <select value={f.role} onChange={set("role")} required>{rolesFor(user).map(r => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select>
        {f.role === "admin" && user?.role !== "admin" && <small>{t("adminWarn")}</small>}</label>
      {needsProject && <label className="wlt-field"><span>{t("project")}</span>
        <select value={f.project} onChange={set("project")} required><option value="">{t("choose")}</option>{PROJECTS.map(p => <option key={p} value={p}>{p}</option>)}</select><small>{t("projectHelp")}</small></label>}
      <label className="wlt-field"><span>{t("department")}</span>
        <select value={f.department} onChange={set("department")}><option value="">{t("none")}</option>{DEPARTMENTS.map(d => <option key={d} value={d}>{t(`departments.${d}`)}</option>)}</select><small>{t("departmentHelp")}</small></label>
      {!user && <p className="wlt-help">{t("noMail")}</p>}
      {accessChanged && <div className="wlt-warn" role="status">{t("accessWarn")}</div>}
    </Form>
  );
}

// reset | stop | start | finish
export function UserActionDialog({ action, user, onClose, onDone, onSaved }) {
  const t = useUsersText();
  const [password, setPassword] = useState("");
  const name = user.full_name || user.email;
  if (password) return <PasswordDialog password={password} name={name} onDone={() => onDone("")} />;
  return (
    <Form title={t(`actions.${action}`)} saveLabel={t("confirm")} danger={action === "stop"} onClose={onClose}
      save={async () => {
        const { data, error } = await userAction(action, user.id);
        if (error) { onSaved(); return error; }
        if (data?.password) { setPassword(data.password); onSaved(); return null; }
        if (action === "reset") return { message: "FAILED" };
        onDone(t("saved"));
        return null;
      }}>
      <p className="wlt-help">{t(`help.${action}`, { name })}</p>
    </Form>
  );
}
