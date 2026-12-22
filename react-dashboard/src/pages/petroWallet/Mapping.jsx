// Map cards / branches to projects: every Branch value on the PetroApp invoices (cards
// GBE-CRD-n, project branches, Supervisor / empty) with its project, unmapped first.  An admin
// types the project and saves (066 petroapp_set_branch_project: admin only, every change
// logged); everyone else reads.  066 has no dates: a mapping counts for all of a branch's
// invoices, old ones too (074 adds dated periods).  Opened from the Consumption page's banner.
import { useEffect, useMemo, useState } from "react";
import { Save, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { useToast } from "../../contexts/ToastContext";
import { fmtDate, fmtMoney, petroWalletErrorMessage } from "../../lib/petroWallet";
import { branchClass, loadBranchMapping, normBranch, setBranchProject } from "../../lib/petroWalletData";
import { isProjectName } from "../../lib/invoiceProject";
import { DetailHead, Empty, useWallet } from "./shared";

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

export default function PetroWalletMapping() {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const { isAdmin, services, reloadMapping } = useWallet();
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

  // project names already in use (mapping + service invoices), so a new one is spelled the same
  const names = useMemo(() => {
    const set = new Map();
    for (const x of [...(rows || []).map(r => r.project), ...(services || []).map(s => s.project)]) {
      const n = clean(x); if (isProjectName(n) && !set.has(n.toLowerCase())) set.set(n.toLowerCase(), n);
    }
    return [...set.values()].sort((a, b) => a.localeCompare(b, "en"));
  }, [rows, services]);

  if (error) return <><DetailHead title={k("title")} back="consumption" noRange /><section className="pw-check bad"><TriangleAlert size={18} /><span>{petroWalletErrorMessage(t, error)}</span></section></>;
  if (!rows) return <><DetailHead title={k("title")} back="consumption" noRange /><Empty>{t("petroWallet.loading")}</Empty></>;

  // a card / branch code saved as the project is not a project: still not mapped
  const unmapped = rows.filter(r => !isProjectName(clean(r.project)));
  const shown = onlyUnmapped && unmapped.length ? unmapped : rows;
  const changed = rows.filter(r => r.branch_key in edits && clean(edits[r.branch_key]) !== clean(r.project));
  const codes = changed.filter(r => clean(edits[r.branch_key]) && !isProjectName(edits[r.branch_key]));   // refused
  const remapped = changed.filter(r => isProjectName(clean(r.project)));   // already had a project: its history moves too

  async function save() {
    if (!changed.length || codes.length || saving) return;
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
          <button type="button" className="btn btn-primary" onClick={save} disabled={!changed.length || codes.length > 0 || saving}>
            <Save size={15} /> {saving ? k("saving") : k("save", { n: changed.length })}
          </button>
        )}
      </DetailHead>

      <section className={`pw-check ${unmapped.length ? "warn" : "ok"}`}>
        <TriangleAlert size={18} />
        <span>{unmapped.length ? k("unmappedCount", { n: unmapped.length }) : k("allMapped")} · {k("noDates")}</span>
      </section>
      {codes.length > 0 && (
        <section className="pw-check bad"><TriangleAlert size={18} /><span>{k("notAProject", { names: codes.map(r => clean(edits[r.branch_key])).join(", ") })}</span></section>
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
                        {isAdmin ? (
                          <input className="pw-map-input" list="pw-map-projects" value={v} maxLength={40} placeholder={k("placeholder")}
                            aria-label={k("projectFor", { branch: normBranch(r.branch) || k("empty") })}
                            onChange={e => setEdits(x => ({ ...x, [r.branch_key]: e.target.value }))} />
                        ) : (clean(r.project) || <span className="muted">{k("placeholder")}</span>)}
                        {r.updated_by_email && clean(r.project) && <span className="pw-age">{k("by", { who: r.updated_by_email, date: fmtDate(String(r.updated_at).slice(0, 10), lang) })}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <datalist id="pw-map-projects">{names.map(n => <option key={n} value={n} />)}</datalist>
          </div>
        )}
      </section>
    </>
  );
}
