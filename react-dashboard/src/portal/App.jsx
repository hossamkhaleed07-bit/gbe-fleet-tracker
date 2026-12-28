import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sb } from "./client";
import { fmtTime, loadInvoices, loadMe, signOut } from "./data";
import { Lang, translate } from "./i18n";
import ChangePassword from "./ChangePassword";
import Invoice from "./Invoice";
import Invoices from "./Invoices";
import Login from "./Login";
import { Loading, Trouble } from "./ui";

const LANG_KEY = "gbe-supervisor-portal-lang";
const readLang = () => { try { return localStorage.getItem(LANG_KEY) === "en" ? "en" : "ar"; } catch { return "ar"; } };

// "#/" the list;  "#/invoice/<id>" one invoice;  "#/invoice/<id>/confirm" its last step before
// sending.  In the address so the phone's back button works.
function readRoute() {
  const m = /^#\/invoice\/([0-9a-f-]{36})(\/confirm)?$/i.exec(window.location.hash);
  return m && { id: m[1], confirm: !!m[2] };
}

export default function App() {
  const [lang, setLang] = useState(readLang);
  const text = useMemo(() => {
    const t = (key, vars) => translate(lang, key, vars);
    const errorText = (e) => { const k = `error.${e.code}`, s = t(k, { time: e.locked_until ? fmtTime(e.locked_until, lang) : "" }); return s === k ? t("error.FAILED") : s; };
    const switchLang = () => { const next = lang === "ar" ? "en" : "ar"; try { localStorage.setItem(LANG_KEY, next); } catch { /* private window */ } setLang(next); };
    return { t, lang, switchLang, errorText };
  }, [lang]);
  useEffect(() => {
    Object.assign(document.documentElement, { lang, dir: lang === "ar" ? "rtl" : "ltr" });
    document.title = text.t("title");
  }, [lang, text]);
  return <Lang.Provider value={text}><Session /></Lang.Provider>;
}

function Session() {
  const [user, setUser] = useState();              // undefined: not known yet;  null: signed out
  const [notice, setNotice] = useState(null);      // why the sign-in page is showing
  const [temporary, setTemporary] = useState("");  // the password just typed, for the first change; in memory only
  const leaving = useRef(false);
  useEffect(() => {
    sb.auth.getSession().then(({ data }) => setUser(data.session?.user.id ?? null));
    const { data } = sb.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        if (!leaving.current) setNotice(n => n ?? "login.ended");
        leaving.current = false;
        setTemporary("");
        window.location.hash = "#/";
      }
      if (event !== "INITIAL_SESSION") setUser(session?.user.id ?? null);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  const leave = useCallback((why = null) => { leaving.current = true; setNotice(why); signOut(); }, []);

  if (user === undefined) return <Loading />;
  if (!user) return <Login notice={notice} onDone={(password) => { setNotice(null); setTemporary(password); }} />;
  return <Portal key={user} temporary={temporary} onLeave={leave} onChanged={() => setTemporary("")} />;
}

function Portal({ temporary, onLeave, onChanged }) {
  const [me, setMe] = useState(null);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [route, setRoute] = useState(readRoute);
  const [filters, setFilters] = useState({ tab: "all", q: "", from: "", to: "" });

  // every refusal of the database about the person, wherever it shows up
  const refused = useCallback((e) => {
    if (e?.code === "NO_ACCESS") { onLeave("error.NO_ACCESS"); return true; }
    if (e?.code === "PASSWORD_CHANGE_REQUIRED") { setMe(m => ({ ...m, must_change_password: true })); return true; }
    return false;
  }, [onLeave]);
  const load = useCallback(async () => {
    setError(null);
    const who = await loadMe();
    if (who.error) { if (!refused(who.error)) setError(who.error); return; }
    if (who.data.must_change_password) { setMe(who.data); return; }
    const list = await loadInvoices();
    if (list.error) { if (!refused(list.error)) setError(list.error); return; }
    setMe(who.data);
    setRows(list.data);
  }, [refused]);

  // sent: the list says so at once, then loads the rest
  const sent = (id, state) => { setRows(l => l.map(r => (r.invoice_id === id ? { ...r, state } : r))); load(); };

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const go = () => { setRoute(readRoute()); window.scrollTo(0, 0); };
    // the office may have replied while the phone was in a pocket; not in the middle of an invoice
    const back = () => { if (document.visibilityState === "visible" && !readRoute()) load(); };
    window.addEventListener("hashchange", go);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("hashchange", go); document.removeEventListener("visibilitychange", back); };
  }, [load]);

  if (me?.must_change_password) {
    return <ChangePassword nid={me.nid} temporary={temporary} onLeave={onLeave} onDone={() => { onChanged(); setMe(null); setRows(null); load(); }} />;
  }
  if (error && !rows) return <Trouble error={error} onRetry={load} onLeave={() => onLeave()} />;
  if (!me || !rows) return <Loading />;
  if (route) return <Invoice key={route.id} me={me} row={rows.find(r => r.invoice_id === route.id)} confirm={route.confirm} onRefused={refused} onSent={sent} reload={load} />;
  return <Invoices me={me} rows={rows} filters={filters} setFilters={setFilters} error={error} onRetry={load} onLeave={() => onLeave()} onRefused={refused} />;
}
