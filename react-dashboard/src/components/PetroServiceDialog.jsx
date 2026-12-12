// Add a PetroApp service invoice (068): the receipt, its lines, the PDF, and in the same save
// the reversing adjustment (when the amount was first entered as an adjustment by mistake)
// and the oil change (create one, or link the one already recorded).
import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import { useLang } from "../contexts/LanguageContext";
import { useToast } from "../contexts/ToastContext";
import {
  addServiceInvoice, fmtDate, fmtMoney, loadServiceVehicles, parseAmount3, petroWalletErrorMessage, reversibleAdjustments, riyadhToday,
  serviceLinesCheck, serviceOilMatches, uploadServicePdf,
} from "../lib/petroWallet";
import { WalletModal } from "./WalletDialogs";

const EMPTY_LINE = { description: "", quantity: "1", before_vat: "", vat: "", total: "" };
const money3 = (n) => Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

export function PetroServiceDialog({ summary, entries, cards = [], onClose, onDone }) {
  const { t, lang } = useLang();
  const { showToast } = useToast();
  const today = riyadhToday();
  const [vehicles, setVehicles] = useState(null);
  const [f, setF] = useState({
    receipt: "", date: today, plate: "", odometer: "", providerName: "", city: "", type: "oil_change", project: "", card: "", note: "",
    reverse: false, reverseId: "", reverseNote: "", oilAction: "create", oilId: "", interval: "", force: false,
  });
  const [lines, setLines] = useState([{ ...EMPTY_LINE }, { ...EMPTY_LINE }, { ...EMPTY_LINE }]);
  const [file, setFile] = useState(null);
  const [matches, setMatches] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const setLine = (i, k) => (e) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, [k]: e.target.value } : l)));

  useEffect(() => { loadServiceVehicles().then(r => setVehicles(r.data || [])); }, []);
  const vehicle = useMemo(() => (vehicles || []).find(v => v.vehicle_plate === f.plate.trim()) || null, [vehicles, f.plate]);
  // the vehicle's project and change distance, when the plate is picked (still editable)
  useEffect(() => {
    if (!vehicle) return;
    setF(s => ({ ...s, project: s.project || vehicle.project || "", interval: s.interval || (vehicle.interval ? String(vehicle.interval) : "") }));
  }, [vehicle]);

  const chk = serviceLinesCheck(lines);
  const candidates = reversibleAdjustments(entries, chk.total, f.date);
  const sameDay = candidates.filter(e => e.entry_date === f.date);
  // the picked adjustment counts only while it still matches the total
  const reverseId = candidates.some(c => c.id === f.reverseId) ? f.reverseId : "";

  const odo = parseAmount3(f.odometer);
  const isOil = f.type === "oil_change";
  // the same oil change already recorded? (asked again when the plate, date or odometer change)
  useEffect(() => {
    if (!isOil || !vehicle || !f.date || !odo) { setMatches([]); return undefined; }
    let live = true;
    const id = setTimeout(async () => {
      const { data } = await serviceOilMatches(vehicle.vehicle_plate, f.date, odo);
      if (!live) return;
      const list = data || [];
      setMatches(list);
      const free = list.find(m => !m.linked_receipt);
      setF(s => ({ ...s, oilAction: free ? "link" : "create", oilId: free ? free.oil_change_id : "", force: false }));
    }, 350);
    return () => { live = false; clearTimeout(id); };
  }, [isOil, vehicle, f.date, odo]);

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (chk.errors.length) {
      const x = chk.errors[0];
      setError(t(`petroWallet.errors.${x.code}`, { value: x.line })); return;
    }
    if (!chk.lines.length) { setError(t("petroWallet.errors.PETRO_SERVICE_NO_LINES")); return; }
    if (f.odometer.trim() && odo == null) { setError(t("petroWallet.errors.PETRO_SERVICE_BAD_VALUE")); return; }
    if (f.reverse && !reverseId) { setError(t("petroWallet.svc.dlg.pickAdjustment")); return; }
    let oil = null;
    if (isOil && f.oilAction === "create") {
      const km = parseInt(f.interval, 10);
      if (!(km > 0)) { setError(t("petroWallet.errors.PETRO_SERVICE_OIL_INTERVAL_REQUIRED")); return; }
      oil = { action: "create", interval_km: km, force: f.force };
    } else if (isOil && f.oilAction === "link") {
      if (!f.oilId) { setError(t("petroWallet.errors.PETRO_SERVICE_OIL_NOT_FOUND")); return; }
      oil = { action: "link", oil_change_id: f.oilId };
    }
    setSaving(true);
    const { data, error: err } = await addServiceInvoice({
      invoice: {
        receipt_number: f.receipt.trim(), invoice_date: f.date, vehicle_plate: f.plate.trim(), odometer: odo, provider_name: f.providerName,
        provider_city: f.city, service_type: f.type, project: f.project, card: f.card, note: f.note,
      },
      lines: chk.lines, reverseEntryId: f.reverse ? reverseId : null, reverseNote: f.reverse ? f.reverseNote : null, oil,
    });
    if (err) { setSaving(false); setError(petroWalletErrorMessage(t, err)); return; }
    if (file) {
      const up = await uploadServicePdf(data.id, f.receipt.trim(), file);
      if (up.error) showToast(t("petroWallet.svc.dlg.pdfFailed"), "error");
    }
    setSaving(false);
    showToast(t("petroWallet.svc.dlg.saved"));
    onDone();
  }

  const reverseDefault = t("petroWallet.svc.dlg.reverseDefault", { receipt: f.receipt.trim() || "…" });
  const plates = (vehicles || []).map(v => v.vehicle_plate);

  return (
    <WalletModal title={t("petroWallet.svc.dlg.title")} onClose={onClose} wide>
      <form className="wlt-modal-body" onSubmit={submit}>
        <p className="wlt-help">{t("petroWallet.svc.dlg.help")}</p>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.svc.receipt")}</span>
            <input value={f.receipt} onChange={set("receipt")} required autoFocus dir="ltr" /></label>
          <label className="wlt-field"><span>{t("petroWallet.svc.date")}</span>
            <input type="date" value={f.date} min={summary?.opening_date} max={today} onChange={set("date")} required /></label>
        </div>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.svc.plate")}</span>
            <input value={f.plate} onChange={set("plate")} list="pw-svc-plates" required dir="ltr" placeholder={vehicles ? "" : t("petroWallet.loading")} />
            <datalist id="pw-svc-plates">{plates.map(p => <option key={p} value={p} />)}</datalist>
            {f.plate.trim() && vehicles && !vehicle && <small className="pw-bad-text">{t("petroWallet.errors.PETRO_SERVICE_VEHICLE_NOT_FOUND", { value: f.plate.trim() })}</small>}
          </label>
          <label className="wlt-field"><span>{t("petroWallet.svc.odometer")}{isOil ? " *" : ""}</span>
            <input inputMode="numeric" value={f.odometer} onChange={set("odometer")} required={isOil} dir="ltr" /></label>
        </div>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.svc.provider")}</span><input value={f.providerName} onChange={set("providerName")} /></label>
          <label className="wlt-field"><span>{t("petroWallet.svc.city")}</span><input value={f.city} onChange={set("city")} /></label>
        </div>
        <div className="wlt-row2">
          <label className="wlt-field"><span>{t("petroWallet.svc.type")}</span>
            <select value={f.type} onChange={set("type")}>
              <option value="oil_change">{t("petroWallet.svc.types.oil_change")}</option>
              <option value="other">{t("petroWallet.svc.types.other")}</option>
            </select></label>
          <label className="wlt-field"><span>{t("petroWallet.svc.project")}</span>
            <input value={f.project} onChange={set("project")} required placeholder={vehicle && !vehicle.project ? t("petroWallet.svc.dlg.noProject") : ""} />
            <small className="muted">{t("petroWallet.svc.dlg.projectHint")}</small></label>
        </div>
        <label className="wlt-field"><span>{t("petroWallet.svc.card")}</span>
          <input value={f.card} onChange={set("card")} list="pw-svc-cards" dir="ltr" />
          <datalist id="pw-svc-cards">{cards.map(c => <option key={c} value={c} />)}</datalist>
          <small className="muted">{t("petroWallet.svc.dlg.cardHint")}</small></label>

        <div className="pw-svc-lines">
          <table className="pw-table">
            <thead><tr>
              <th>{t("petroWallet.svc.line.description")}</th><th className="num-cell">{t("petroWallet.svc.line.qty")}</th>
              <th className="num-cell">{t("petroWallet.svc.line.beforeVat")}</th><th className="num-cell">{t("petroWallet.svc.line.vat")}</th>
              <th className="num-cell">{t("petroWallet.svc.line.total")}</th><th />
            </tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td><input value={l.description} onChange={setLine(i, "description")} aria-label={t("petroWallet.svc.line.description")} /></td>
                  <td><input inputMode="decimal" value={l.quantity} onChange={setLine(i, "quantity")} dir="ltr" aria-label={t("petroWallet.svc.line.qty")} /></td>
                  <td><input inputMode="decimal" value={l.before_vat} onChange={setLine(i, "before_vat")} dir="ltr" placeholder="0.000" aria-label={t("petroWallet.svc.line.beforeVat")} /></td>
                  <td><input inputMode="decimal" value={l.vat} onChange={setLine(i, "vat")} dir="ltr" placeholder="0.000" aria-label={t("petroWallet.svc.line.vat")} /></td>
                  <td><input inputMode="decimal" value={l.total} onChange={setLine(i, "total")} dir="ltr" placeholder={t("petroWallet.svc.line.auto")} aria-label={t("petroWallet.svc.line.total")} /></td>
                  <td>{lines.length > 1 && <button type="button" className="pw-hero-icon" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} aria-label={t("petroWallet.svc.line.remove")}><Trash2 size={14} /></button>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr>
              <td colSpan={2}><button type="button" className="pw-link" onClick={() => setLines(ls => [...ls, { ...EMPTY_LINE }])}><Plus size={14} /> {t("petroWallet.svc.line.add")}</button></td>
              <td className="num-cell" dir="ltr">{money3(chk.subtotal)}</td><td className="num-cell" dir="ltr">{money3(chk.vat)}</td>
              <td className="num-cell" dir="ltr"><b>{money3(chk.total)}</b></td><td />
            </tr></tfoot>
          </table>
          {chk.errors.map(x => <small key={x.line} className="pw-bad-text">{t(`petroWallet.errors.${x.code}`, { value: x.line })}</small>)}
        </div>

        {(candidates.length > 0 || f.reverse) && (
          <div className={"pw-svc-box" + (sameDay.length ? " warn" : "")}>
            <label className="wlt-check"><input type="checkbox" checked={f.reverse} onChange={set("reverse")} /> <b>{t("petroWallet.svc.dlg.reverse")}</b></label>
            {!f.reverse && sameDay.length > 0 && <p className="wlt-help"><TriangleAlert size={14} /> {t("petroWallet.svc.dlg.reverseSuggest", { amount: fmtMoney(sameDay[0].amount), date: fmtDate(sameDay[0].entry_date, lang) })}</p>}
            {f.reverse && <>
              <label className="wlt-field"><span>{t("petroWallet.svc.dlg.reverseWhich")}</span>
                <select value={reverseId} onChange={set("reverseId")} required>
                  <option value="">—</option>
                  {candidates.map(c => <option key={c.id} value={c.id}>{fmtDate(c.entry_date, lang)} · {fmtMoney(c.amount)} · {c.note}</option>)}
                </select></label>
              <label className="wlt-field"><span>{t("petroWallet.svc.dlg.reverseReason")}</span>
                <textarea value={f.reverseNote} onChange={set("reverseNote")} placeholder={reverseDefault} /></label>
              <p className="wlt-help">{t("petroWallet.svc.dlg.reverseHelp")}</p>
            </>}
          </div>
        )}

        {isOil && (
          <div className={"pw-svc-box" + (matches.length ? " warn" : "")}>
            <b>{t("petroWallet.svc.dlg.oilTitle")}</b>
            {matches.length > 0 && (
              <div>
                <p className="wlt-help"><TriangleAlert size={14} /> {t("petroWallet.svc.dlg.oilMatches")}</p>
                <ul className="pw-svc-matches">
                  {matches.map(m => (
                    <li key={m.oil_change_id}>
                      {m.change_date ? fmtDate(m.change_date, lang) : t("petroWallet.svc.dlg.noDate")} · <span dir="ltr">{Number(m.change_odo).toLocaleString("en-US")} km</span>
                      {m.exact && <span className="pw-pill warn pw-pill-sm">{t("petroWallet.svc.dlg.exact")}</span>}
                      {m.linked_receipt && <span className="pw-age">{t("petroWallet.svc.dlg.linkedTo", { receipt: m.linked_receipt })}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="pw-svc-radios">
              {matches.some(m => !m.linked_receipt) && (
                <label className="wlt-check"><input type="radio" name="oil" checked={f.oilAction === "link"} onChange={() => setF(s => ({ ...s, oilAction: "link", oilId: s.oilId || matches.find(m => !m.linked_receipt)?.oil_change_id || "" }))} /> {t("petroWallet.svc.dlg.oilLink")}</label>
              )}
              <label className="wlt-check"><input type="radio" name="oil" checked={f.oilAction === "create"} onChange={() => setF(s => ({ ...s, oilAction: "create" }))} /> {t("petroWallet.svc.dlg.oilCreate")}</label>
              <label className="wlt-check"><input type="radio" name="oil" checked={f.oilAction === "none"} onChange={() => setF(s => ({ ...s, oilAction: "none" }))} /> {t("petroWallet.svc.dlg.oilNone")}</label>
            </div>
            {f.oilAction === "link" && matches.filter(m => !m.linked_receipt).length > 1 && (
              <label className="wlt-field"><span>{t("petroWallet.svc.dlg.oilWhich")}</span>
                <select value={f.oilId} onChange={set("oilId")}>
                  {matches.filter(m => !m.linked_receipt).map(m => <option key={m.oil_change_id} value={m.oil_change_id}>{m.change_date || "—"} · {Number(m.change_odo).toLocaleString("en-US")} km</option>)}
                </select></label>
            )}
            {f.oilAction === "create" && <>
              <label className="wlt-field"><span>{t("petroWallet.svc.dlg.interval")}</span>
                <input inputMode="numeric" value={f.interval} onChange={set("interval")} dir="ltr" required /></label>
              {odo && parseInt(f.interval, 10) > 0 && <p className="wlt-help">{t("petroWallet.svc.dlg.nextAt", { km: (odo + parseInt(f.interval, 10)).toLocaleString("en-US") })}</p>}
              {matches.length > 0 && <label className="wlt-check"><input type="checkbox" checked={f.force} onChange={set("force")} /> {t("petroWallet.svc.dlg.force")}</label>}
            </>}
          </div>
        )}

        <label className="wlt-field"><span>{t("petroWallet.svc.pdf")}</span>
          <input type="file" accept="application/pdf,image/*" onChange={e => setFile(e.target.files?.[0] || null)} /></label>
        <label className="wlt-field"><span>{t("petroWallet.dialog.note")}</span><textarea value={f.note} onChange={set("note")} /></label>
        <p className="wlt-help">{t("petroWallet.svc.dlg.appendOnly")}</p>
        {error && <div className="wlt-error" role="alert">{error}</div>}
        <div className="wlt-modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("petroWallet.dialog.cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !chk.total}>{saving ? t("petroWallet.dialog.saving") : t("petroWallet.svc.dlg.save", { amount: money3(chk.total) })}</button>
        </div>
      </form>
    </WalletModal>
  );
}
