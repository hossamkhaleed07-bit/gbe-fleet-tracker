import { useState } from "react";
import { useText } from "./i18n";

export const LOGO = `${import.meta.env.BASE_URL}icon-192.png`;
export const home = () => { window.location.hash = "#/"; };

export function Loading() {
  const { t } = useText();
  return <div className="sp-center" role="status"><span className="sp-spinner" aria-hidden="true" /><p>{t("loading")}</p></div>;
}
export function Trouble({ error, onRetry, onLeave }) {
  const { t, errorText } = useText();
  return (
    <div className="sp-center">
      <p role="alert">{errorText(error)}</p>
      <button type="button" className="sp-main" onClick={onRetry}>{t("retry")}</button>
      {onLeave && <button type="button" className="sp-second" onClick={onLeave}>{t("signOut")}</button>}
    </div>
  );
}
export function LangButton({ className = "sp-pill" }) {
  const { t, lang, switchLang } = useText();
  const other = lang === "ar" ? "en" : "ar";
  return <button type="button" className={className} lang={other} dir={other === "ar" ? "rtl" : "ltr"} onClick={switchLang}>{t("other")}</button>;
}
export function Bar({ title, onBack }) {
  const { t } = useText();
  return (
    <header className="sp-bar">
      <button type="button" onClick={onBack} aria-label={t("back")}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 5l7 7-7 7" /></svg>
      </button>
      <h1>{title}</h1>
    </header>
  );
}
export const Money = ({ value }) => <bdi dir="ltr" className="sp-money">{value} <small>SAR</small></bdi>;
export const Alert = ({ children }) => <p role="alert" className="sp-alert">{children}</p>;

export function NidField({ id, label, hint, error, value, onChange, readOnly, wrong, ...rest }) {
  return (
    <div className="sp-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="text" inputMode="numeric" maxLength={10} dir="ltr" value={value} readOnly={readOnly} className={error || wrong ? "bad" : ""}
        aria-invalid={!!error} aria-describedby={error || hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.target.value)} {...rest} />
      {(error || hint) && <span id={`${id}-hint`} className={error ? "sp-bad" : "sp-hint"}>{error || hint}</span>}
    </div>
  );
}
export function PasswordField({ id, label, hint, error, value, onChange, autoComplete }) {
  const { t } = useText();
  const [show, setShow] = useState(false);
  return (
    <div className="sp-field">
      <label htmlFor={id}>{label}</label>
      <div className="sp-password">
        <input id={id} type={show ? "text" : "password"} dir="ltr" value={value} autoComplete={autoComplete} autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={200}
          className={error ? "bad" : ""} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.target.value)} />
        <button type="button" onClick={() => setShow(!show)} aria-pressed={show}>{t(show ? "hide" : "show")}</button>
      </div>
      {(error || hint) && <span id={`${id}-hint`} className={error ? "sp-bad" : "sp-hint"}>{error || hint}</span>}
    </div>
  );
}
