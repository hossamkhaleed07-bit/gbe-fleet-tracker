import { useState } from "react";
import { passwordProblem } from "../../supabase/functions/_shared/password.js";
import { changePassword } from "./data";
import { useText } from "./i18n";
import { Alert, LOGO, LangButton, PasswordField } from "./ui";

// The first sign-in, and the first one after a reset.  Nothing else opens before it.
export default function ChangePassword({ nid, temporary, onDone, onLeave }) {
  const { t, errorText } = useText();
  const [askCurrent, setAskCurrent] = useState(!temporary);      // typed a moment ago: don't ask twice
  const [current, setCurrent] = useState(temporary);
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [bad, setBad] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    const rule = passwordProblem(next, nid, current);
    const wrong = { current: !current && t("login.needPassword"), next: rule && t(`rule.${rule}`), again: !rule && next !== again && t("first.mismatch") };
    setBad(wrong);
    if (busy || wrong.current || wrong.next || wrong.again) return;
    setBusy(true);
    setError(null);
    const failed = await changePassword(current, next);
    if (!failed) { onDone(); return; }
    setBusy(false);
    if (failed.code === "SIGN_IN_AGAIN" || failed.code === "NO_ACCESS") onLeave(`error.${failed.code}`);
    else if (failed.code === "PASSWORD_RULES") setBad({ next: t(`rule.${failed.rule}`) });
    else { if (failed.code === "CURRENT_WRONG") { setAskCurrent(true); setCurrent(""); } setError(failed); }
  };
  return (
    <main className="sp-page">
      <div className="sp-hero">
        <div className="sp-split"><img src={LOGO} alt="GBE Logistics" width="60" height="60" />
          <div className="sp-row"><LangButton /><button type="button" className="sp-pill" onClick={() => onLeave()}>{t("signOut")}</button></div></div>
        <div><h1>{t("first.title")}</h1><p>{t("first.why")}</p></div>
      </div>
      <form className="sp-login" onSubmit={save} noValidate>
        {error && <Alert>{errorText(error)}</Alert>}
        {askCurrent && <PasswordField id="current" label={t("first.current")} value={current} onChange={setCurrent} error={bad.current} autoComplete="current-password" />}
        <PasswordField id="next" label={t("first.next")} value={next} onChange={setNext} error={bad.next} hint={t("first.rules")} autoComplete="new-password" />
        <PasswordField id="again" label={t("first.again")} value={again} onChange={setAgain} error={bad.again} autoComplete="new-password" />
        <button type="submit" className="sp-main" disabled={busy}>{t(busy ? "first.saving" : "first.save")}</button>
      </form>
    </main>
  );
}
