import { useState } from "react";
import { nidDigits, nidOk } from "../lib/settlementFormat";
import { signIn } from "./data";
import { useText } from "./i18n";
import { Alert, LOGO, LangButton, NidField, PasswordField } from "./ui";

export default function Login({ notice, onDone }) {
  const { t, errorText } = useText();
  const [nid, setNid] = useState("");
  const [password, setPassword] = useState("");
  const [bad, setBad] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const go = async (e) => {
    e.preventDefault();
    const wrong = { nid: !nidOk(nid) && t("login.needNid"), password: !password && t("login.needPassword") };
    setBad(wrong);
    if (busy || wrong.nid || wrong.password) return;
    setBusy(true);
    setError(null);
    onDone(password);      // kept for the first password change; before the session opens and this page goes
    const failed = await signIn(nid, password);
    if (failed) { onDone(""); setError(failed); setPassword(""); setBusy(false); }
  };
  return (
    <main className="sp-page">
      <div className="sp-hero">
        <div className="sp-split"><img src={LOGO} alt="GBE Logistics" width="60" height="60" /><LangButton /></div>
        <div><h1>{t("title")}</h1><p>{t("tagline")}</p></div>
      </div>
      <form className="sp-login" onSubmit={go} noValidate>
        {error ? <Alert>{errorText(error)}</Alert> : notice && <Alert>{t(notice)}</Alert>}
        <NidField id="nid" label={t("login.nid")} value={nid} onChange={(v) => setNid(nidDigits(v))} error={bad.nid} autoComplete="username" />
        <PasswordField id="pw" label={t("login.password")} value={password} onChange={setPassword} error={bad.password} autoComplete="current-password" />
        <button type="submit" className="sp-main" disabled={busy}>{t(busy ? "login.going" : "login.go")}</button>
        <p className="sp-hint center">{t("login.forgot")}</p>
      </form>
      <p className="sp-foot">{t("login.lockHint")}</p>
    </main>
  );
}
