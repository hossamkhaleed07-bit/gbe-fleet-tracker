// Map cards / branches to projects: every Branch value on the PetroApp invoices with its
// project, unmapped first.  Supervisor cards and Branches that are a project themselves are
// fixed (invoiceProject.js) and only shown; for the rest an admin picks one of the PROJECTS and
// saves (066 petroapp_set_branch_project: admin only, every change logged); everyone else reads.
// 066 has no dates: a mapping counts for all of a branch's invoices, old ones too (074 adds
// dated periods).  Opened from the Consumption page's banner.
import { useEffect, useMemo, useState } from "react";
import { Save, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { useToast } from "../../contexts/ToastContext";
import { fmtDate, fmtMoney, petroWalletErrorMessage } from "../../lib/petroWallet";
import { branchClass, loadBranchMapping, normBranch, setBranchProject } from "../../lib/petroWalletData";
import { PROJECTS, isSupervisorCard, projectName, sameBranchKey } from "../../lib/invoiceProject";
import { DetailHead, Empty, useWallet } from "./shared";

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

export default function PetroWalletMapping() {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const { isAdmin, all, reloadMapping } = useWallet();
  const k = (key, vars) => t(`petroWallet.cons.map.${key}`, vars);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [edits, setEdits] = useState({});
  const [onlyUnmapped, setOnlyUnmapped] = useState(true);
  const [saving, setSaving] = useState(false);

  async function load() {
    const r = await loadBranchMapping();
    if (r.error) { setError(r.error); return; }
    setError(null); setRows(r.data || []); setEdits({});
  }
  useEffect(() => { load(); }, []);

  // Branches with invoices the shared rule cannot place (the same ones as the page's warning)
  const notPlaced = useMemo(() => new Set((all || []).filter(i => !i.project).map(i => sameBranchKey(i.branch))), [all]);

  if (error) return <><DetailHead title={k("title")} back="consumption" noRange /><section className="pw-check bad"><TriangleAlert size={18} /><span>{petroWalletErrorMessage(t, error)}</span></section></>;
  if (!rows) return <><DetailHead title={k("title")} back="consumption" noRange /><Empty>{t("petroWallet.loading")}</Empty></>;

  // fixed: a supervisor card or a project itself; its saved mapping, if any, is not used
  const fixed = (r) => (isSupervisorCard(r.branch) ? k("supervisorCard") : projectName(r.branch));
  const saved = (r) => clean(r.project);
  const unmapped = rows.filter(r => !fixed(r) && !projectName(r.project) && notPlaced.has(sameBranchKey(r.branch)));
  const ignored = rows.filter(r => fixed(r) && saved(r) && (isSupervisorCard(r.branch) || projectName(saved(r)) !== projectName(r.branch)));   // "JDL" on JDL Van is the same project
  const shown = onlyUnmapped && unmapped.length ? unmapped : rows;
  const changed = rows.filter(r => r.branch_key in edits && clean(edits[r.branch_key]) !== saved(r));
  const remapped = changed.filter(r => !fixed(r) && projectName(r.project));   // already had a project: its history moves too

  async function save() {
    if (!changed.length || saving) return;
    setSaving(true);
    let done = 0;
    for (const r of changed) {
      const res = await setBranchProject(r.branch ?? "", clean(edits[r.branch_key]));
      if (res.error) { showToast(petroWalletErrorMessage(t, res.error), "error"); break; }
      done += 1;
    }
    setSaving(false);
    if (done) showToast(k("saved", { n: done }));
    await Promise.all([load(), done ? reloadMapping?.() : null]);   // every wallet page uses the new mapping
  }

  const cls = (b) => k(`cls.${branchClass(b)}`);
  return (
    <>
      <DetailHead title={k("title")} sub={k("sub")} back="consumption" noRange>
        {isAdmin && (
          <button type="button" className="btn btn-primary" onClick={save} disabled={!changed.length || saving}>
            <Save size={15} /> {saving ? k("saving") : k("save", { n: changed.length })}
          </button>
        )}
      </DetailHead>

      <section className={`pw-check ${unmapped.length ? "warn" : "ok"}`}>
        <TriangleAlert size={18} />
        <span>{unmapped.length ? k("unmappedCount", { n: unmapped.length }) : k("allMapped")} · {k("noDates")}</span>
      </section>
      {ignored.length > 0 && (
        <section className="pw-check warn"><TriangleAlert size={18} /><span>{k("ignoredCount", { n: ignored.length, names: ignored.map(r => `${normBranch(r.branch)} → ${saved(r)}`).join(", ") })}</span></section>
      )}
      {remapped.length > 0 && (
        <section className="pw-check bad"><TriangleAlert size={18} /><span>{k("remapWarn", { names: remapped.map(r => normBranch(r.branch) || k("empty")).join(", ") })}</span></section>
      )}

      <section className="pw-card">
        <header className="pw-card-head">
          <div className="pw-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={onlyUnmapped} className={onlyUnmapped ? "active" : undefined} onClick={() => setOnlyUnmapped(true)}>{k("tabUnmapped", { n: unmapped.length })}</button>
            <button type="button" role="tab" aria-selected={!onlyUnmapped} className={!onlyUnmapped ? "active" : undefined} onClick={() => setOnlyUnmapped(false)}>{k("tabAll", { n: rows.length })}</button>
          </div>
          {!isAdmin && <span className="muted">{k("readOnly")}</span>}
        </header>
        {!rows.length ? <Empty>{k("none")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table pw-map-table">
              <thead><tr>
                <th>{k("branch")}</th><th className="pw-hide-sm">{k("class")}</th>
                <th className="num-cell">{k("invoices")}</th><th className="num-cell">{k("sar")}</th>
                <th className="pw-hide-sm">{k("last")}</th><th>{k("project")}</th>
              </tr></thead>
              <tbody>
                {shown.map(r => {
                  const v = r.branch_key in edits ? edits[r.branch_key] : (r.project || "");
                  const dirty = r.branch_key in edits && clean(edits[r.branch_key]) !== clean(r.project);
                  return (
                    <tr key={r.branch_key} className={dirty ? "pw-map-dirty" : undefined}>
                      <td><b dir="ltr">{normBranch(r.branch) || k("empty")}</b></td>
                      <td className="pw-hide-sm"><span className="pw-chip">{cls(r.branch)}</span></td>
                      <td className="num-cell">{Number(r.invoices || 0).toLocaleString("en-US")}</td>
                      <td className="num-cell">{fmtMoney(r.sar)}</td>
                      <td className="pw-hide-sm pw-nowrap">{r.last_invoice ? fmtDate(r.last_invoice, lang) : "—"}</td>
                      <td>
                        {fixed(r) ? (
                          <>
                            <span className={isSupervisorCard(r.branch) ? "muted" : undefined}>{fixed(r)}</span>
                            {ignored.includes(r) && (
                              <span className="pw-age">
                                {dirty ? k("clearing") : k("ignored", { project: saved(r) })}{" "}
                                {isAdmin && !dirty && <button type="button" className="pw-link" onClick={() => setEdits(x => ({ ...x, [r.branch_key]: "" }))}>{k("clear")}</button>}
                              </span>
                            )}
                          </>
                        ) : isAdmin ? (
                          <select className="pw-map-input" value={projectName(v) || ""}
                            aria-label={k("projectFor", { branch: normBranch(r.branch) || k("empty") })}
                            onChange={e => setEdits(x => ({ ...x, [r.branch_key]: e.target.value }))}>
                            <option value="">{k("placeholder")}</option>
                            {PROJECTS.map(n => <option key={n} value={n}>{n}</option>)}
                          </select>
                        ) : (projectName(r.project) || <span className="muted">{k("placeholder")}</span>)}
                        {r.updated_by_email && clean(r.project) && <span className="pw-age">{k("by", { who: r.updated_by_email, date: fmtDate(String(r.updated_at).slice(0, 10), lang) })}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
