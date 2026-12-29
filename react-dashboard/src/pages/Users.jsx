// "Users" (081), admins only: the dashboard's accounts.  Supervisor portal accounts never
// appear here; they are in "Supervisors and cards".
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { ChangeText, showValue } from "../components/AccessChecklist";
import { UserActionDialog, UserDialog, UserMenuDialog } from "../components/UserDialogs";
import { countPages } from "../lib/access";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import { ROLES, STATES, STATE_PILL, actionsFor, changesOf, filterUsers, loadAccess, loadUsers, loadUsersLog, usersError } from "../lib/usersAdmin";
import "../wallet.css";
import "../supervisor.css";

export default function Users() {
  const { isAdmin } = useAuth();
  const { t: all, lang } = useLang();
  const { showToast } = useToast();
  const [data, setData] = useState({ loading: true, error: null, users: [], log: [], checklist: false });
  const [filters, setFilters] = useState({ q: "", role: "", state: "" });
  const [dialog, setDialog] = useState(null);      // { type: "user" | "action" | "menu", user?, action? }
  const [version, setVersion] = useState(0);
  const t = (k, v) => all(`users.${k}`, v);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let live = true;
    Promise.all([loadUsers(), loadUsersLog(), loadAccess()]).then(([u, l, a]) => {
      if (live) setData({ loading: false, error: u.error || l.error || a.error, users: (u.data || []).map(x => ({ ...x, access: a.data?.[x.id] || null })), log: l.data || [], checklist: !!a.data });
    });
    return () => { live = false; };
  }, [version, isAdmin]);

  const rows = useMemo(() => filterUsers(data.users, filters), [data.users, filters]);
  if (!isAdmin) return <Navigate to="/overview" replace />;

  const reload = () => setVersion(v => v + 1);
  const close = () => setDialog(null);
  const done = (message) => { close(); if (message) showToast(message); reload(); };
  const set = (k) => (e) => setFilters(f => ({ ...f, [k]: e.target.value }));
  const when = (at, options) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { timeZone: "Asia/Riyadh", ...options }).format(new Date(at));
  const day = { day: "numeric", month: "short", year: "numeric" }, hour = { hour: "2-digit", minute: "2-digit" };
  const shown = showValue(t);
  const open = (action, user) => setDialog(action === "edit" || (action === "finish" && !user.registered) ? { type: "user", user } : { type: "action", action, user });

  return (
    <div className="svs">
      <div className="svs-head">
        <div className="svs-title"><h2>{t("title")}</h2><p className="svs-soft">{t("sub")}</p></div>
        {!data.loading && !data.error && <button type="button" className="svs-btn primary" onClick={() => setDialog({ type: "user", user: null })}><Plus size={17} /> {t("add")}</button>}
      </div>
      {data.loading ? <div className="svs-card svs-empty" role="status">{t("loading")}</div> : data.error ? (
        <div className="svs-card svs-empty"><p className="svs-note bad" role="alert">{t(`errors.${usersError(data.error)}`)}</p>
          <button type="button" className="svs-btn" onClick={() => { setData(d => ({ ...d, loading: true })); reload(); }}>{t("retry")}</button></div>
      ) : (
        <>
          <section className="svs-card">
            <div className="svs-filters">
              <label className="wide">{t("search")}<input type="search" value={filters.q} onChange={set("q")} /></label>
              <label>{t("role")}<select value={filters.role} onChange={set("role")}><option value="">{t("allRoles")}</option>{[...ROLES, ...(data.checklist ? ["custom"] : [])].map(r => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select></label>
              <label>{t("account_status")}<select value={filters.state} onChange={set("state")}><option value="">{t("allStates")}</option>{STATES.map(s => <option key={s} value={s}>{t(`states.${s}`)}</option>)}</select></label>
            </div>
            {rows.length === 0 ? <p className="svs-empty">{t("empty")}</p> : (
              <div className="svs-scroll"><table className="svs-table svs-users">
                <thead><tr>{["full_name", "role", "project", ...(data.checklist ? ["access.title"] : []), "department", "account_status", "last"].map(k => <th key={k}>{t(k)}</th>)}<th /></tr></thead>
                <tbody>{rows.map(u => (
                  <tr key={u.id}>
                    <th scope="row">{u.full_name || <span className="svs-soft">{t("noName")}</span>}{u.is_me && <span className="svs-soft"> ({t("you")})</span>}<small><bdi>{u.email}</bdi></small></th>
                    <td>{t(`roles.${u.role || "none"}`)}</td><td>{u.role === "custom" ? shown("project", u.access?.project || "all") : u.project || "—"}</td>
                    {data.checklist && <td>{u.role === "admin" ? t("access.everything") : u.role === "custom" ? t("access.count", countPages(u.access?.pages)) : "—"}</td>}
                    <td>{shown("department", u.department)}</td>
                    <td><span className={`svs-pill ${STATE_PILL[u.state]}`}>{t(`states.${u.state}`)}</span></td>
                    <td className="nowrap">{u.last_sign_in_at ? <>{when(u.last_sign_in_at, day)}<small>{when(u.last_sign_in_at, hour)}</small></> : t("never")}</td>
                    <td>{u.is_me ? <span className="svs-soft">{t("self")}</span> : <div className="svs-row-actions">{u.access && <button type="button" onClick={() => setDialog({ type: "menu", user: u })}>{t("access.menu")}</button>}{actionsFor(u).map(a => (
                      <button key={a} type="button" className={a === "stop" ? "bad" : ""} onClick={() => open(a, u)}>{t(`actions.${a}`)}</button>))}</div>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </section>
          <section className="svs-card">
            <header><h3>{t("log")}</h3><p>{t("logSub")}</p></header>
            <ul className="svs-log">{data.log.map(l => (
              <li key={l.id}><span><b>{t(`logActions.${l.action}`)}</b> · <bdi>{l.target_email}</bdi>{changesOf(l).map(c => (
                <span key={c.page || c.field}> · <ChangeText change={c} t={t} lang={lang} shown={shown} created={l.action === "created"} /></span>))}</span>
                <span className="svs-soft">{when(l.at, { ...day, ...hour })} · {t("by")} <bdi>{l.actor_email}</bdi></span></li>
            ))}</ul>
          </section>
        </>
      )}
      {/* outside the page: a tall dialog must cover the top bar too */}
      {createPortal(<>
        {dialog?.type === "user" && <UserDialog user={dialog.user} checklist={data.checklist} onClose={close} onDone={done} onSaved={reload} />}
        {dialog?.type === "menu" && <UserMenuDialog user={dialog.user} onClose={close} />}
        {dialog?.type === "action" && <UserActionDialog action={dialog.action} user={dialog.user} onClose={close} onDone={done} onSaved={reload} />}
      </>, document.body)}
    </div>
  );
}
