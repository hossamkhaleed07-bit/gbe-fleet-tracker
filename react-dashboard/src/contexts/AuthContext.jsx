import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { sb } from "../lib/supabase";
import { cacheClearAll } from "../lib/fuelInvoiceCache";
import { isPortalAccount } from "../lib/portalAccount";
import { CHECK_EVERY, CHECK_WAITING, FIRST_CHECK_LIMIT, checkAccount } from "../lib/accountGate";

const AuthContext = createContext(null);

// Roles live in app_metadata (role: "admin" | "project_supervisor" |
// "fleet_manager" | "viewer", project: <project name> | null). app_metadata can only be
// written server-side (SQL editor / service role) — unlike user_metadata, which
// the signed-in user can edit themselves, so it must never be used for access.
// Nothing here falls back to user_metadata. No session, or a session without a
// recognised role, gets no privileges at all.
const NO_ACCESS = {
  isAdmin: false, isFleetManager: false, isProjectSupervisor: false, isViewer: false, currentUserProject: null,
  canEditShiftEntries: false, canEditAttendance: false, canSetActiveStatus: false,
};

function scopeFromSession(sess) {
  const meta = sess?.user?.app_metadata;
  if (!meta) return NO_ACCESS;
  const role = meta.role;
  const isAdmin = role === "admin";
  const isFleetManager = role === "fleet_manager";
  const isProjectSupervisor = role === "project_supervisor";
  // viewer: read-only, all projects, a fixed list of pages (see lib/viewerAccess.js).
  // Never has a project of its own, and can write nothing (migration 056).
  const isViewer = role === "viewer";
  if (!isAdmin && !isFleetManager && !isProjectSupervisor && !isViewer) return NO_ACCESS;
  const currentUserProject = isViewer ? null : (meta.project || null);
  // Write access to shift entries / attendance / submission reasons: admins, and
  // project supervisors for their own project's drivers (migration 053). A fleet
  // manager is read-only there, whatever project value they carry.
  const canWriteOps = isAdmin || (isProjectSupervisor && !!currentUserProject);
  // Deactivating / reactivating drivers and vehicles (through set_active_status):
  // admins and fleet managers only.
  const canSetActiveStatus = isAdmin || isFleetManager;
  return {
    isAdmin, isFleetManager, isProjectSupervisor, isViewer, currentUserProject,
    canEditShiftEntries: canWriteOps, canEditAttendance: canWriteOps, canSetActiveStatus,
  };
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined); // undefined = loading, null = logged out
  const [portalRefused, setPortalRefused] = useState(false); // a supervisors' portal account tried to open the dashboard
  const [gate, setGate] = useState({ user: null, state: "checking" });       // 081: is the account of this session still open?
  const [signedOutNote, setSignedOutNote] = useState(null);      // true, or the text to show on the sign-in page
  const gateRef = useRef(gate);
  const roleRefreshTriedRef = useRef(false);
  // Derived from the session on every change, so it can't lag behind it (and is
  // "no access" until the session is known).
  const scope = useMemo(() => scopeFromSession(session), [session]);

  useEffect(() => {
    // Every session comes through here, so a portal account never becomes a dashboard session.
    // "local" ends only this session: the portal keeps its own, under its own storage key.
    const accept = (sess) => {
      if (isPortalAccount(sess)) {
        setPortalRefused(true);
        setSession(null);
        // outside the callback: supabase-js holds a lock while it runs
        setTimeout(() => { sb.auth.signOut({ scope: "local" }).catch(() => {}); }, 0);
        return;
      }
      if (sess) setPortalRefused(false);
      setSession(sess || null);
    };
    sb.auth.getSession().then(({ data }) => accept(data.session));
    const { data: sub } = sb.auth.onAuthStateChange((_event, sess) => accept(sess));
    return () => sub.subscription.unsubscribe();
  }, []);

  // A session created before the roles were copied into app_metadata still
  // carries the old user object. Refresh it once so those users get their role
  // without having to log out and back in (guarded: never loops).
  useEffect(() => {
    if (!session) { roleRefreshTriedRef.current = false; return; }
    if (session.user?.app_metadata?.role || roleRefreshTriedRef.current) return;
    roleRefreshTriedRef.current = true;
    sb.auth.refreshSession().catch(() => {});
  }, [session]);

  // 081: asked on load, on coming back to the tab, and every minute.  The database refuses a
  // closed account by itself; this shows the right screen and renews a token with an old role.
  const userId = session?.user?.id || null;
  const accountGate = userId && gate.user === userId ? gate.state : "checking";
  const putGate = useCallback((user, state) => { gateRef.current = { user, state }; setGate(gateRef.current); }, []);
  const leave = useCallback(async (note = null) => {
    setSignedOutNote(note);
    await cacheClearAll().catch(() => {});
    await sb.auth.signOut({ scope: "local" }).catch(() => {});
  }, []);
  const check = useCallback(async (user) => {
    const { gate: now, renewed } = await checkAccount(sb);
    const { data } = await sb.auth.getSession();
    if (data.session?.user?.id !== user) return;      // somebody else, or nobody, by now
    if (now === "signed_out") { await leave(true); return; }
    if (now === "stopped") await cacheClearAll().catch(() => {});
    const before = gateRef.current;
    // the open page was built for the old role
    if (renewed && now === "open" && before.user === user && before.state !== "checking") { window.location.reload(); return; }
    if (before.user !== user || before.state !== now) putGate(user, now);
  }, [leave, putGate]);
  useEffect(() => {
    if (!userId) return undefined;
    // a slow answer never keeps the dashboard shut
    const limit = setTimeout(() => { if (gateRef.current.user !== userId) putGate(userId, "open"); }, FIRST_CHECK_LIMIT);
    check(userId);
    const back = () => { if (document.visibilityState === "visible") check(userId); };
    document.addEventListener("visibilitychange", back);
    return () => { clearTimeout(limit); document.removeEventListener("visibilitychange", back); };
  }, [userId, check, putGate]);
  useEffect(() => {
    if (!userId) return undefined;
    const timer = setInterval(() => check(userId), accountGate === "waiting" ? CHECK_WAITING : CHECK_EVERY);
    return () => clearInterval(timer);
  }, [userId, accountGate, check]);
  // after choosing a new password: the new session, then ask again
  async function newSession(tokens) {
    const { data, error } = await sb.auth.setSession(tokens);
    if (error || !data?.session) { await leave(true); return; }
    await check(data.session.user.id);
  }

  async function login(email, password) {
    setPortalRefused(false);
    setSignedOutNote(null);
    gateRef.current = { user: null, state: "checking" }; setGate(gateRef.current);
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (!error && isPortalAccount(data?.session)) return { portalAccount: true };
    return error;
  }

  async function logout() {
    await cacheClearAll();
    await sb.auth.signOut();
  }

  return (
    <AuthContext.Provider value={{ session, ...scope, portalRefused, accountGate, signedOutNote, leave, newSession, login, logout, loading: session === undefined }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
