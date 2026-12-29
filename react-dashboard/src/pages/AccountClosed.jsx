// What a closed account sees instead of the dashboard (081): choose a password, stopped, or
// waiting for a change of access to finish.  The database refuses its data in any case.
import { useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useLang } from "../contexts/LanguageContext";
import { choosePassword, newPasswordProblem, usersError } from "../lib/usersAdmin";

// noPages: an open account whose checklist is empty (082)
export default function AccountClosed({ noPages = false }) {
  const { accountGate, leave, newSession } = useAuth();
  const message = noPages ? "noPages" : accountGate === "stopped" ? "stopped" : "waiting";
  const { t: all, toggleLang } = useLang();
  const t = (k) => all(`users.${k}`);
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const problem = newPasswordProblem(f.next, f.again);
    if (problem) { setError(t(`rules.${problem}`)); return; }
    setBusy(true); setError("");
    const { data, error: err } = await choosePassword(f.current, f.next);
    if (!err) { await newSession(data); return; }
    if (err.message === "SIGN_IN_AGAIN" || err.message === "USERS_SIGNED_OUT") { await leave(t("errors.SIGN_IN_AGAIN")); return; }
    setBusy(false); setError(err.rule ? t(`rules.${err.rule}`) : t(`errors.${usersError(err)}`));
  }

  return (
    <div id="login-screen">
      <img src={`${import.meta.env.BASE_URL}logo.png`} alt="GBE Logistics" className="login-logo" onError={(e) => { e.currentTarget.style.display = "none"; }} />
      {accountGate === "change_password" ? (
        <>
          <h1>{t("first.title")}</h1><p className="sub">{t("first.help")}</p>
          <form onSubmit={submit}>
            {["current", "next", "again"].map(k => (
              <div className="field" key={k}><label htmlFor={`pw-${k}`}>{t(`first.${k}`)}</label>
                <input id={`pw-${k}`} type="password" dir="ltr" required autoComplete={k === "current" ? "current-password" : "new-password"} value={f[k]} onChange={(e) => setF(x => ({ ...x, [k]: e.target.value }))} />
                {k === "next" && <p className="sub" style={{ margin: "0.35rem 0 0" }}>{t("rules.rules")}</p>}</div>
            ))}
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t("saving") : t("first.go")}</button>{" "}
            <button type="button" className="btn" disabled={busy} onClick={() => leave()}>{t("first.out")}</button>
            {error && <div id="login-error" role="alert" style={{ display: "block" }}>{error}</div>}
          </form>
        </>
      ) : (
        <div role="status">
          <h1>{t(`${message}.title`)}</h1><p className="sub">{t(`${message}.help`)}</p>
          <button type="button" className="btn btn-primary" onClick={() => leave()}>{t("stopped.back")}</button>
        </div>
      )}
      <p><button type="button" className="btn" onClick={toggleLang}>{all("layout.languageToggle")}</button></p>
    </div>
  );
}
