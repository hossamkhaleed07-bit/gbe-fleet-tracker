// The directory name of the NID being typed, or of the one already sent (078).  Information
// only: no answer, no name or the daily limit never stops sending.
import { useEffect, useState } from "react";
import { nidOk } from "../lib/settlementFormat";
import { loadDriverName } from "./data";
import { useText } from "./i18n";

// -> null, or { state: looking | found (with name) | no_name | missing | limited | failed }
export function useDriver(row, nid, on, onRefused) {
  const [answers, setAnswers] = useState({});      // by NID; in memory only, gone with the page
  const id = row?.invoice_id;
  const sent = row?.use_type === "DA Use" && row.nid === nid;      // his own sent NID: not a counted lookup
  const wanted = on && nidOk(nid);
  useEffect(() => {
    const had = answers[nid];
    if (!wanted || (had && had.state !== "failed")) return undefined;
    let live = true;
    loadDriverName(id, sent ? null : nid).then(({ data, error }) => {
      if (live && !onRefused?.(error)) setAnswers(a => ({ ...a, [nid]: error ? { state: "failed" } : data }));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one question per NID, not one per answer
  }, [id, nid, wanted, sent]);
  return wanted ? answers[nid] || { state: "looking" } : null;
}

export const hasDriver = (driver) => ["looking", "found", "no_name", "missing"].includes(driver?.state);
export function DriverName({ driver }) {
  const { t } = useText();
  if (!hasDriver(driver)) return null;
  return <span role="status" className={`sp-driver ${driver.state}`}>{t(`driver.${driver.state}`)}{driver.state === "found" && <> <bdi>{driver.name}</bdi></>}</span>;
}
