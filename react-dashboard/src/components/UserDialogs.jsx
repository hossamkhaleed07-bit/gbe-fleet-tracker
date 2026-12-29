// The dialogs of the Users page.  A temporary password lives in its dialog only, and is gone
// when that closes.
import { useState } from "react";
import { WalletModal } from "./WalletDialogs";
import { useLang } from "../contexts/LanguageContext";
import AccessChecklist, { ChangeText, showValue } from "./AccessChecklist";
import { GROUPS, PAGES, PAGE_KEYS, accessChanges, allows } from "../lib/access";
import { DEPARTMENTS, PROJECTS, oldRoleOf, rolesFor, saveUser, userAction, usersError } from "../lib/usersAdmin";

function useUsersText() {
  const { t } = useLang();
  return (k, v) => t(`users.${k}`, v);
}

function Form({ title, onClose, saveLabel, danger, wide, save, children }) {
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
    <WalletModal title={title} wide={wide} onClose={saving ? () => {} : onClose}>
      <form className="wlt-modal-body" onSubmit={submit}>
        {children}
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className={wide ? "wlt-modal-foot ua-foot" : "wlt-modal-foot"}>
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
// checklist: false = 082 is not in the database, so only what 081 offered is here
export function UserDialog({ user, checklist, onClose, onDone, onSaved }) {
  const t = useUsersText(), { lang } = useLang();
  const finishing = !!user && !user.registered;
  const [f, setF] = useState({ full_name: user?.full_name || "", email: user?.email || "", role: user?.role || (checklist ? "custom" : "admin"), department: user?.department || "",
    project: (user?.role === "custom" ? user.access?.old_project : user?.project) || "", access: { project: user?.access?.project || "", pages: user?.access?.pages || {} } });
  const [password, setPassword] = useState("");
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const needsProject = f.role === "project_supervisor", name = f.full_name.trim() || f.email;
  const old = oldRoleOf(user), custom = f.role === "custom";
  const was = { role: user?.role, project: user?.project, pages: user?.access?.pages };
  const changes = accessChanges(was, custom ? { role: "custom", ...f.access } : { role: f.role, project: needsProject ? f.project : f.role === user?.role ? user.project : f.role === old ? user.access?.old_project : null });
  const accessChanged = !!user && !finishing && changes.length > 0;
  const helpOf = (r) => t(`access.help.${r !== old ? r : user.role === "custom" ? "back" : "old"}`);
  if (password) return <PasswordDialog password={password} name={name} onDone={() => onDone("")} />;
  return (
    <Form title={finishing ? t("actions.finish") : t(user ? "actions.edit" : "add")} saveLabel={finishing ? t("actions.finish") : t(user ? "save" : "create")} onClose={onClose} wide
      save={async () => {
        const { data, error } = await saveUser(user, f);
        if (error) { onSaved(); return error; }
        if (data?.password) { setPassword(data.password); onSaved(); return null; }
        if (!user) return { message: "FAILED" };
        onDone(t("saved"));
        return null;
      }}>
      {finishing && <div className="wlt-warn" role="status">{t("help.finishNew")}</div>}
      <div className="ua-two">
      <label className="wlt-field"><span>{t("full_name")}</span><input value={f.full_name} onChange={set("full_name")} required autoFocus maxLength={120} /></label>
      <label className="wlt-field"><span>{t("email")}</span><input type="email" dir="ltr" value={f.email} onChange={set("email")} required readOnly={!!user} maxLength={254} autoComplete="off" /></label>
      </div>
      <fieldset className="ua-types"><legend>{t("access.type")}</legend>{rolesFor(user, checklist).map(r => (
        <label key={r}><input type="radio" name="role" value={r} checked={f.role === r} onChange={set("role")} />
          <span><b>{r === old ? t("access.old", { role: t(`roles.${r}`) }) : t(`roles.${r}`)}</b><small>{helpOf(r)}</small></span></label>))}</fieldset>
      {custom && <AccessChecklist t={t} project={f.access.project} pages={f.access.pages} oldRole={old} onChange={(access) => setF(x => ({ ...x, access }))} />}
      {needsProject && <label className="wlt-field"><span>{t("project")}</span>
        <select value={f.project} onChange={set("project")} required><option value="">{t("choose")}</option>{PROJECTS.map(p => <option key={p} value={p}>{p}</option>)}</select><small>{t("projectHelp")}</small></label>}
      <label className="wlt-field"><span>{t("department")}</span>
        <select value={f.department} onChange={set("department")}><option value="">{t("none")}</option>{DEPARTMENTS.map(d => <option key={d} value={d}>{t(`departments.${d}`)}</option>)}</select><small>{t("departmentHelp")}</small></label>
      {(user || custom) && <div className="ua-changes" aria-live="polite"><b>{t("access.changes")}</b>
        {changes.length === 0 ? <p>{t("access.noChange")}</p> : <ul>{changes.map(c => <li key={c.page || c.field}><ChangeText change={c} t={t} lang={lang} shown={showValue(t)} /></li>)}</ul>}</div>}
      {!user && <p className="wlt-help">{t("noMail")}</p>}
      {accessChanged && <div className="wlt-warn" role="status">{t("accessWarn")}</div>}
    </Form>
  );
}

// What this user sees in the menu
export function UserMenuDialog({ user, onClose }) {
  const t = useUsersText(), { project } = user.access;
  const groups = GROUPS.map(g => [g, PAGE_KEYS.filter(k => PAGES[k][0] === g && allows(user.access, k))]).filter(([, l]) => l.length);
  return (
    <WalletModal title={t("access.menu")} onClose={onClose}>
      <div className="wlt-modal-body">
        <p className="wlt-help">{t("access.menuSub", { name: user.full_name || user.email })} ({project ? t("access.oneProject", { p: project }) : t("access.allProjects")})</p>
        {groups.length === 0 ? <p>{t("access.empty")}</p> : <div className="ua-menu">{groups.map(([g, l]) => (
          <div key={g}><h3>{t(`access.groups.${g}`)}</h3>{l.map(k => <div key={k}>{t(`access.pages.${k}`)}{allows(user.access, k, "edit") && <small> ({t("access.level.edit")})</small>}</div>)}</div>))}</div>}
        <div className="wlt-modal-foot"><button type="button" className="btn btn-primary" onClick={onClose}>{t("access.close")}</button></div>
      </div>
    </WalletModal>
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
