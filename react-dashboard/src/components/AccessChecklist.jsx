// The checklist of a "Custom access" account: one project or all, and each page's View / Edit.
import { useState } from "react";
import { GROUPS, OLD_ROLE_PAGES, PAGES, PAGE_KEYS, allowedPages, hasEdit, needsAll } from "../lib/access";
import { PROJECTS } from "../lib/usersAdmin";

export default function AccessChecklist({ t, project, pages, oldRole, onChange }) {
  const [started, setStarted] = useState(false);
  const put = (next, start = false) => { setStarted(start); onChange({ project, pages: allowedPages(next, project) }); };
  function tick(page, level, on) {
    const next = { ...pages };
    if (level === "edit") next[page] = on ? "edit" : "view";
    else if (on) next[page] = "view"; else delete next[page];
    put(next, started);
  }
  const note = (page) => {
    if (!project) return "";
    if (needsAll(page, project)) return t(PAGES[page][2] === "refused" ? "access.needsAll" : "access.onlyFor", { p: PAGES[page][2] });
    return PAGES[page][2] === "company" ? t("access.showsAll") : "";
  };
  return (
    <div className="ua-access">
      <label className="wlt-field"><span>{t("project")}</span>
        <select value={project} onChange={(e) => onChange({ project: e.target.value, pages: allowedPages(pages, e.target.value) })}>
          <option value="">{t("access.allProjects")}</option>{PROJECTS.map(p => <option key={p} value={p}>{t("access.oneProject", { p })}</option>)}</select></label>
      <div className="ua-links">
        {OLD_ROLE_PAGES[oldRole] && <button type="button" onClick={() => put(OLD_ROLE_PAGES[oldRole], true)}>{t("access.start")}</button>}
        <button type="button" onClick={() => put(Object.fromEntries(PAGE_KEYS.map(k => [k, pages[k] || "view"])))}>{t("access.viewAll")}</button>
        <button type="button" onClick={() => put({})}>{t("access.clear")}</button>
      </div>
      {started && <p className="wlt-warn">{t("access.startNote")}</p>}
      <table className="ua-pages">
        <thead><tr><th scope="col">{t("access.page")}</th><th scope="col">{t("access.level.view")}</th><th scope="col">{t("access.level.edit")}</th></tr></thead>
        {GROUPS.map(g => (
          <tbody key={g}>
            <tr className="group"><th colSpan={3} scope="rowgroup">{t(`access.groups.${g}`)}</th></tr>
            {PAGE_KEYS.filter(k => PAGES[k][0] === g).map(k => {
              const off = needsAll(k, project), name = t(`access.pages.${k}`), tag = note(k);
              const box = (level) => (
                <label><input type="checkbox" checked={level === "view" ? !!pages[k] : pages[k] === "edit"} disabled={off} onChange={(e) => tick(k, level, e.target.checked)} aria-label={`${name}: ${t(`access.level.${level}`)}`} /></label>
              );
              return (
                <tr key={k}><th scope="row" className={off ? "off" : undefined}>{name}{tag && <span className="svs-pill orange">{tag}</span>}</th>
                  <td>{box("view")}</td><td>{hasEdit(k) ? box("edit") : <small>{t("access.viewOnly")}</small>}</td></tr>
              );
            })}
          </tbody>
        ))}
      </table>
      <p className="wlt-help">{t("access.rules")}</p>
      {Object.keys(pages).length === 0 && <p className="wlt-warn">{t("access.nothing")}</p>}
    </div>
  );
}

// "Role: Viewer → Custom access", for the dialog and the log
export function ChangeText({ change: c, t, lang, shown, created }) {
  const name = c.field === "page" ? t(`access.pages.${c.page}`) : t(c.field);
  return <>{name}: {!created && <><bdi>{shown(c.field, c.from)}</bdi> {lang === "ar" ? "←" : "→"} </>}<bdi>{shown(c.field, c.to)}</bdi></>;
}
export const showValue = (t) => (field, v) => {
  if (!v) return "—";
  if (field === "role") return t(`roles.${v}`);
  if (field === "project") return v === "all" ? t("access.allProjects") : v;
  if (field === "page") return t(`access.level.${v}`);
  if (field === "department") return t(`departments.${v}`);
  return field === "account_status" ? t(`states.${v}`) : v;
};
