// Cost: every Branch value of the range's invoices in one of three tables — projects,
// cards (GBE-CRD-xx; G B E-2 is GBE-CRD-2), other (Supervisor, Management, empty) — and
// their grand total, which is the period's Spent.
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronDown, CircleCheck, TriangleAlert } from "lucide-react";
import { useLang } from "../../contexts/LanguageContext";
import { downloadXlsx, fmtMoney, periodSummary } from "../../lib/petroWallet";
import { cardPeople, costView, inRange, servicesView, sumOf } from "../../lib/petroWalletData";
import { projectText, spentByProject } from "../../lib/invoiceProject";
import { DetailHead, Empty, InvoiceTable, Person, ProjectCell, exportInvoices, rowLink, useWallet, WaitForInvoices } from "./shared";

export default function PetroWalletCost() {
  const { t } = useLang();
  const navigate = useNavigate();
  const { all, statement, summary: s, range, link, services, resolver } = useWallet();
  const [supOpen, setSupOpen] = useState(false);
  if (!all) return <WaitForInvoices title={t("petroWallet.pg.cost.title")} />;
  const inv = inRange(all, range.from, range.to);
  const v = costView(inv);
  // Spent by project: fuel + services, with the ONE project rule (the Consumption page uses the same function)
  const bp = spentByProject(inv, servicesView(services || [], range.from, range.to).list, resolver);
  const ps = periodSummary(statement, range.from, range.to, s.invoices_loaded_to);
  const diff = Math.round((v.grand.total - ps.spent) * 100) / 100;
  const otherNames = v.other.branches.map(b => b.branch || t("petroWallet.pg.cost.emptyBranch")).join(" · ");

  function exportXlsx() {
    const cols = [
      { key: "group", header: t("petroWallet.pg.cost.group"), width: 12 }, { key: "branch", header: t("petroWallet.pg.inv.branch"), width: 16 },
      { key: "count", header: t("petroWallet.pg.cost.invoices"), width: 9 }, { key: "total", header: t("petroWallet.pg.cost.total"), money: true },
      { key: "company", header: t("petroWallet.pg.cost.company"), money: true }, { key: "advances", header: t("petroWallet.pg.cost.advances"), money: true },
      { key: "sup", header: "SUP Use", money: true }, { key: "da", header: "DA Use", money: true }, { key: "otherUse", header: t("petroWallet.pg.cost.otherUse"), money: true },
      { key: "open", header: t("petroWallet.pg.cost.open"), money: true }, { key: "settled", header: t("petroWallet.pg.cost.settled"), money: true },
      { key: "unclassified", header: t("petroWallet.pg.kind.unclassified"), money: true },
      { key: "project", header: t("petroWallet.pg.cost.projectCol"), width: 22 },
    ];
    const pt = (l) => projectText(l || [], t("petroWallet.pg.cost.notPlaced"));
    const g = { project: t("petroWallet.pg.cost.project"), card: t("petroWallet.pg.cost.card"), other: t("petroWallet.pg.cost.other") };
    const rows = [
      ...v.projects.map(r => ({ group: g.project, ...r, project: pt(r.projects) })),
      ...v.cards.map(r => ({ group: g.card, branch: r.card, ...r, project: pt(r.projects) })),
      ...v.other.branches.map(r => ({ group: g.other, ...r, branch: r.branch || t("petroWallet.pg.cost.emptyBranch"), project: pt(r.projects) })),
      { group: t("petroWallet.pg.cost.grand"), branch: "", ...v.grand },
      {},
      ...bp.rows.map(r => ({ group: t("petroWallet.pg.cost.byProject"), branch: r.project, count: r.count, total: r.total, project: r.project })),
      ...(bp.supervisor.count ? [{ group: t("petroWallet.pg.cost.byProject"), branch: t("petroWallet.pg.cost.supervisorCards"), count: bp.supervisor.count, total: bp.supervisor.total, project: t("petroWallet.pg.cost.supervisorCards") }] : []),
      ...(bp.notPlaced.total ? [{ group: t("petroWallet.pg.cost.byProject"), branch: t("petroWallet.pg.cost.notPlaced"), count: bp.notPlaced.count, total: bp.notPlaced.total }] : []),
      { group: t("petroWallet.pg.cost.byProjectTotal"), branch: "", count: bp.total.count, total: bp.total.total },
    ];
    downloadXlsx(`${t("petroWallet.pg.cost.fileName")}-${range.from}_${range.to}.xlsx`, "Cost", cols, rows);
  }

  return (
    <>
      <DetailHead title={t("petroWallet.pg.cost.title")} sub={t("petroWallet.pg.cost.sub")} onExport={exportXlsx} exportDisabled={!v.grand.count} />

      <section className={`pw-check ${diff === 0 ? "ok" : "bad"}`}>
        {diff === 0 ? <CircleCheck size={18} /> : <TriangleAlert size={18} />}
        <span>
          <bdi dir="ltr">{fmtMoney(v.projectTotals.total)} + {fmtMoney(v.cardTotals.total)} + {fmtMoney(v.other.total)} = <b>{fmtMoney(v.grand.total)}</b></bdi>{" "}
          {diff === 0 ? t("petroWallet.pg.cost.checkOk", { spent: fmtMoney(ps.spent) }) : t("petroWallet.pg.cost.checkBad", { spent: fmtMoney(ps.spent), diff: fmtMoney(diff) })}
        </span>
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.cost.byProject")}</h3><p>{t("petroWallet.pg.cost.byProjectSub")}</p></div></header>
        {!bp.total.count && !bp.total.serviceCount ? <Empty>{t("petroWallet.pg.cost.noRows")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table pw-by-project">
              <thead><tr>
                <th>{t("petroWallet.pg.cost.projectCol")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.fuel")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.services")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.total")}</th>
              </tr></thead>
              <tbody>
                {bp.rows.map(r => (
                  <tr key={r.key}>
                    <td><b dir="ltr">{r.project}</b><span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count + r.serviceCount })}</span></td>
                    <td className="num-cell">{fmtMoney(r.fuel)}</td>
                    <td className="num-cell">{fmtMoney(r.services)}</td>
                    <td className="num-cell"><b>{fmtMoney(r.total)}</b></td>
                  </tr>
                ))}
                {bp.supervisor.count > 0 && (
                  <tr className="pw-row-link" tabIndex={0} aria-expanded={supOpen} onClick={() => setSupOpen(o => !o)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSupOpen(o => !o); } }}>
                    <td><ChevronDown size={14} className={`pw-chev${supOpen ? " open" : ""}`} /> <b>{t("petroWallet.pg.cost.supervisorCards")}</b>
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: bp.supervisor.count })}</span></td>
                    <td className="num-cell">{fmtMoney(bp.supervisor.fuel)}</td>
                    <td className="num-cell">{fmtMoney(bp.supervisor.services)}</td>
                    <td className="num-cell"><b>{fmtMoney(bp.supervisor.total)}</b></td>
                  </tr>
                )}
                {supOpen && bp.supervisor.cards.map(c => (
                  <tr key={c.card} className="pw-sub-row">
                    <td><span dir="ltr">{c.card}</span><span className="pw-age">{t("petroWallet.pg.inv.count", { n: c.count })}</span></td>
                    <td className="num-cell">{fmtMoney(c.fuel)}</td><td className="num-cell">{fmtMoney(c.services)}</td><td className="num-cell">{fmtMoney(c.total)}</td>
                  </tr>
                ))}
                {bp.notPlaced.total !== 0 && (
                  <tr>
                    <td><span className="pw-orange">{t("petroWallet.pg.cost.notPlaced")}</span><span className="pw-age">{t("petroWallet.pg.inv.count", { n: bp.notPlaced.count + bp.notPlaced.serviceCount })}</span></td>
                    <td className="num-cell">{fmtMoney(bp.notPlaced.fuel)}</td>
                    <td className="num-cell">{fmtMoney(bp.notPlaced.services)}</td>
                    <td className="num-cell pw-orange"><b>{fmtMoney(bp.notPlaced.total)}</b></td>
                  </tr>
                )}
              </tbody>
              <tfoot><tr>
                <td>{t("petroWallet.pg.cost.byProjectTotal")}</td>
                <td className="num-cell">{fmtMoney(bp.total.fuel)}</td>
                <td className="num-cell">{fmtMoney(bp.total.services)}</td>
                <td className="num-cell">{fmtMoney(bp.total.total)}{Math.round(bp.total.total * 100) === Math.round(ps.spent * 100) ? " ✓" : ""}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.cost.projects")}</h3><p>{t("petroWallet.pg.cost.projectsSub")}</p></div></header>
        {!v.projects.length ? <Empty>{t("petroWallet.pg.cost.noRows")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.inv.branch")}</th>
                <th>{t("petroWallet.pg.cost.projectCol")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.total")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.company")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.advances")}</th>
                <th className="pw-split-col">{t("petroWallet.ov.projects.split")}</th>
              </tr></thead>
              <tbody>
                {v.projects.map(p => (
                  <tr key={p.branch} {...rowLink(() => navigate(link(`cost/project/${encodeURIComponent(p.branch)}`)))}>
                    <td><b dir="ltr">{p.branch}</b><span className="pw-age">{t("petroWallet.pg.inv.count", { n: p.count })}</span></td>
                    <td><ProjectCell list={p.projects} /></td>
                    <td className="num-cell"><b>{fmtMoney(p.total)}</b></td>
                    <td className="num-cell">{fmtMoney(p.company)}</td>
                    <td className="num-cell">{fmtMoney(p.advances)}</td>
                    <td className="pw-split-col"><SplitBar p={p} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td>{t("petroWallet.pg.cost.projectsTotal")}</td>
                <td />
                <td className="num-cell">{fmtMoney(v.projectTotals.total)}</td>
                <td className="num-cell">{fmtMoney(v.projectTotals.company)}</td>
                <td className="num-cell">{fmtMoney(v.projectTotals.advances)}</td>
                <td className="pw-split-col"><SplitBar p={v.projectTotals} /></td>
              </tr></tfoot>
            </table>
          </div>
        )}
        <div className="pw-legend">
          <span><i className="company" />{t("petroWallet.ov.projects.legendCompany")}</span>
          <span><i className="advances" />{t("petroWallet.ov.projects.legendAdvances")}</span>
          {v.grand.unclassified > 0 && <span><i className="unclassified" />{t("petroWallet.ov.projects.legendUnclassified")}</span>}
        </div>
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.cost.cards")}</h3><p>{t("petroWallet.pg.cost.cardsSub")}</p></div></header>
        {!v.cards.length ? <Empty>{t("petroWallet.pg.cost.noRows")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.cost.card")}</th>
                <th>{t("petroWallet.pg.cost.projectCol")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.total")}</th>
                <th className="num-cell">SUP Use</th>
                <th className="num-cell">DA Use</th>
                <th className="num-cell">{t("petroWallet.pg.cost.otherUse")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.open")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.settled")}</th>
              </tr></thead>
              <tbody>
                {v.cards.map(c => (
                  <tr key={c.card} {...rowLink(() => navigate(link(`cost/card/${encodeURIComponent(c.card)}`)))}>
                    <td><span className="pw-code" dir="ltr">{c.card}</span><span className="pw-age">{t("petroWallet.pg.inv.count", { n: c.count })}</span></td>
                    <td><ProjectCell list={c.projects} /></td>
                    <td className="num-cell"><b>{fmtMoney(c.total)}</b></td>
                    <td className="num-cell">{fmtMoney(c.sup)}</td>
                    <td className="num-cell">{fmtMoney(c.da)}</td>
                    <td className="num-cell">{fmtMoney(c.otherUse)}</td>
                    <td className={"num-cell" + (c.open > 0 ? " pw-orange" : " muted")}>{fmtMoney(c.open)}</td>
                    <td className="num-cell">{fmtMoney(c.settled)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td>{t("petroWallet.pg.cost.cardsTotal")}</td>
                <td />
                <td className="num-cell">{fmtMoney(v.cardTotals.total)}</td>
                <td className="num-cell">{fmtMoney(v.cardTotals.sup)}</td>
                <td className="num-cell">{fmtMoney(v.cardTotals.da)}</td>
                <td className="num-cell">{fmtMoney(v.cardTotals.otherUse)}</td>
                <td className="num-cell">{fmtMoney(v.cardTotals.open)}</td>
                <td className="num-cell">{fmtMoney(v.cardTotals.settled)}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
      </section>

      <section className="pw-card">
        <header className="pw-card-head"><div><h3>{t("petroWallet.pg.cost.other")}</h3><p>{t("petroWallet.pg.cost.otherSub")}</p></div></header>
        <div className="pw-table-wrap">
          <table className="pw-table">
            <thead><tr>
              <th>{t("petroWallet.pg.cost.group")}</th>
              <th>{t("petroWallet.pg.cost.projectCol")}</th>
              <th className="num-cell">{t("petroWallet.pg.cost.total")}</th>
              <th className="num-cell">{t("petroWallet.pg.cost.company")}</th>
              <th className="num-cell">{t("petroWallet.pg.cost.advances")}</th>
            </tr></thead>
            <tbody>
              <tr {...(v.other.count ? rowLink(() => navigate(link("cost/other"))) : {})}>
                <td><b>{t("petroWallet.pg.cost.other")}</b><span className="pw-age">{v.other.count ? `${otherNames} · ${t("petroWallet.pg.inv.count", { n: v.other.count })}` : t("petroWallet.pg.cost.noRows")}</span></td>
                <td><ProjectCell list={v.other.projects} /></td>
                <td className="num-cell"><b>{fmtMoney(v.other.total)}</b></td>
                <td className="num-cell">{fmtMoney(v.other.company)}</td>
                <td className="num-cell">{fmtMoney(v.other.advances)}</td>
              </tr>
            </tbody>
            <tfoot>
              <tr className="pw-grand">
                <td>{t("petroWallet.pg.cost.grand")}<span className="pw-age">{t("petroWallet.pg.inv.count", { n: v.grand.count.toLocaleString("en-US") })}</span></td>
                <td />
                <td className="num-cell">{fmtMoney(v.grand.total)}</td>
                <td className="num-cell">{fmtMoney(v.grand.company)}</td>
                <td className="num-cell">{fmtMoney(v.grand.advances)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {v.grand.unclassified > 0 && <p className="wlt-note">{t("petroWallet.pg.cost.unclassifiedNote", { amount: fmtMoney(v.grand.unclassified) })}</p>}
      </section>
    </>
  );
}

export function SplitBar({ p }) {
  const total = Number(p.total) || 0;
  const pct = (x) => (total > 0 ? (Number(x) / total) * 100 : 0);
  const c = pct(p.company); const a = pct(p.advances); const u = pct(p.unclassified);
  return (
    <div className="pw-split" title={`${Math.round(c)}% / ${Math.round(a)}%${u ? ` / ${Math.round(u)}%` : ""}`}>
      <div className="pw-bar">
        {c > 0 && <i className="company" style={{ width: `${c}%` }} />}
        {a > 0 && <i className="advances" style={{ width: `${a}%` }} />}
        {u > 0 && <i className="unclassified" style={{ width: `${u}%` }} />}
      </div>
      <span className="pw-split-pct">{Math.round(c)}%</span>
    </div>
  );
}

// One card: the supervisor, each driver, and the other use types.
export function PetroWalletCard() {
  const { t } = useLang();
  const navigate = useNavigate();
  const { card } = useParams();
  const { all, range, link } = useWallet();
  if (!all) return <WaitForInvoices title={<span dir="ltr">{card}</span>} back="cost" />;
  const list = inRange(all, range.from, range.to);
  const rows = cardPeople(list, card);
  const tot = { total: sumOf(rows, (r) => r.total), open: sumOf(rows, (r) => r.open), settled: sumOf(rows, (r) => r.settled) };
  const invoices = list.filter(i => i.cls === "card" && i.branch === card);

  return (
    <>
      <DetailHead title={<span dir="ltr">{card}</span>} sub={t("petroWallet.pg.card.sub")} back="cost"
        onExport={() => exportInvoices(t, `${card}-${range.from}_${range.to}.xlsx`, invoices)} exportDisabled={!invoices.length} />
      <section className="pw-card">
        {!rows.length ? <Empty>{t("petroWallet.pg.cost.noRows")}</Empty> : (
          <div className="pw-table-wrap">
            <table className="pw-table">
              <thead><tr>
                <th>{t("petroWallet.pg.inv.person")}</th>
                <th>{t("petroWallet.pg.card.role")}</th>
                <th className="num-cell">{t("petroWallet.pg.card.consumed")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.open")}</th>
                <th className="num-cell">{t("petroWallet.pg.cost.settled")}</th>
              </tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.key} {...(r.type === "person" ? rowLink(() => navigate(link(`advances/${r.person}`))) : {})}>
                    <td>{r.type === "person" ? <Person p={{ ...r, card, cardOnly: !r.nidLast4 }} /> : r.type === "noNid" ? <b>{t("petroWallet.pg.card.noNid")}</b> : <b>{r.useType || t("petroWallet.pg.card.noUseType")}</b>}</td>
                    <td>{r.type === "use" ? <span className="pw-pill ok">{t("petroWallet.pg.card.useRow")}</span>
                      : r.type === "noNid" ? <span className="pw-pill warn">DA Use</span> : r.role === "supervisor" ? <span className="pw-pill">SUP Use</span> : <span className="pw-pill">DA Use</span>}
                      <span className="pw-age">{t("petroWallet.pg.inv.count", { n: r.count })}</span></td>
                    <td className="num-cell"><b>{fmtMoney(r.total)}</b></td>
                    <td className={"num-cell" + (r.open > 0 ? " pw-orange" : " muted")}>{fmtMoney(r.open)}</td>
                    <td className="num-cell">{fmtMoney(r.settled)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td colSpan={2}>{t("petroWallet.pg.total")}</td>
                <td className="num-cell">{fmtMoney(tot.total)}</td>
                <td className="num-cell">{fmtMoney(tot.open)}</td>
                <td className="num-cell">{fmtMoney(tot.settled)}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
        <p className="wlt-note">{t("petroWallet.pg.card.note")}</p>
      </section>
    </>
  );
}

// A project's invoices, or the "other" ones.
export function PetroWalletProject({ other = false }) {
  const { t } = useLang();
  const { branch } = useParams();
  const { all, range } = useWallet();
  if (!all) return <WaitForInvoices title={other ? t("petroWallet.pg.cost.other") : branch} back="cost" />;
  const list = inRange(all, range.from, range.to).filter(i => (other ? i.cls === "other" : i.cls === "project" && i.branch === branch))
    .sort((a, b) => b.date.localeCompare(a.date));
  const title = other ? t("petroWallet.pg.cost.other") : branch;
  return (
    <>
      <DetailHead title={<span dir={other ? undefined : "ltr"}>{title}</span>} sub={other ? t("petroWallet.pg.cost.otherSub") : t("petroWallet.pg.project.sub")} back="cost"
        onExport={() => exportInvoices(t, `${other ? "other" : branch}-${range.from}_${range.to}.xlsx`, list)} exportDisabled={!list.length} />
      <section className="pw-card">
        <InvoiceTable list={list} show={other ? ["branch", "person"] : ["person"]} />
      </section>
    </>
  );
}
