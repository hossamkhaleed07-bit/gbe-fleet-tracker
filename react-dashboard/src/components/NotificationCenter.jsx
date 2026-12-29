import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { sb } from "../lib/supabase";
import { useLang } from "../contexts/LanguageContext";
import { formatLocalDateTime } from "../lib/calc";
import { useAuth } from "../contexts/AuthContext";
import { dmy, fmtKm } from "../lib/oilChanges";
import { PETRO_WALLET_CHANGED, fmtMoney, loadSummary as loadPetroSummary, lowBalanceNote } from "../lib/petroWallet";

const STORAGE_KEY = "gbe-notifications-v1";
const MAX_STORED = 50;
// PetroApp low-balance alert (066): worked out from the wallet, not stored.  Marking it
// read hides it until the next day or until days left change.
const PETRO_READ_KEY = "gbe-petro-wallet-low-read";
const PETRO_REFRESH_MS = 30 * 60 * 1000;
const readPetroKey = () => { try { return localStorage.getItem(PETRO_READ_KEY); } catch { return null; } };
const savePetroKey = (k) => { try { localStorage.setItem(PETRO_READ_KEY, k); } catch { /* storage unavailable */ } };

function playNotificationSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const now = ctx.currentTime;
    [880, 660].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + i * 0.14;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.18);
    });
  } catch { /* audio unavailable (autoplay-blocked or unsupported) — notification still shows visually */ }
}

function loadStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveStored(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_STORED)));
  } catch { /* storage unavailable, notifications just won't persist */ }
}

export default function NotificationCenter() {
  const { t } = useLang();
  const { isAdmin, isFleetManager, isCustom, can, canOpen } = useAuth();
  // a custom account (082) hears only about the pages of its checklist
  const canOil = isFleetManager || can("oil_changes"), canPetro = isFleetManager || can("petroapp_wallet"), markOil = isFleetManager || can("oil_changes", "edit");
  const fuelPath = !isCustom || can("fuel_approver") ? "/fuel-approver" : can("fuel_requests") ? "/fuel-approval" : null;
  const canShift = !isCustom || can("form_response");
  const navigate = useNavigate();
  const location = useLocation();
  const [notifications, setNotifications] = useState(loadStored);
  // Unread admin notifications kept in the database (a fleet manager deactivated /
  // reactivated a driver or vehicle). Only admins can read them; marking one read
  // goes through mark_admin_notifications_read.
  const [dbNotes, setDbNotes] = useState([]);
  // Oil-change alerts (daily job, migration 058): admins and fleet managers.
  const [oilNotes, setOilNotes] = useState([]);
  const [petroLow, setPetroLow] = useState(null);
  const [petroReadKey, setPetroReadKey] = useState(readPetroKey);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [headerEl, setHeaderEl] = useState(null);
  const rootRef = useRef(null);

  useEffect(() => {
    // Prefer the bell slot in the Layout hero nav; fall back to the page header.
    setHeaderEl(document.getElementById("fx-bell-slot") || document.querySelector(".content-header"));
  }, [location.pathname]);

  useEffect(() => {
    saveStored(notifications);
  }, [notifications]);

  function addNotification(entry) {
    const full = { id: `${Date.now()}-${Math.random()}`, read: false, time: new Date().toISOString(), ...entry };
    setNotifications(list => [full, ...list].slice(0, MAX_STORED));
    setToast(full);
    playNotificationSound();
  }

  useEffect(() => {
    if (!fuelPath) return undefined;
    const channel = sb
      .channel("notifications_reinforcement_requests")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "reinforcement_requests" }, payload => {
        const r = payload.new;
        addNotification({
          type: "fuel",
          title: t("notifications.fuelTitle"),
          subtitle: t("notifications.fuelSubtitle", { name: r.full_name, amount: r.amount ?? "—" }),
          path: fuelPath,
        });
      })
      .subscribe();
    return () => { sb.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fuelPath]);

  useEffect(() => {
    if (!canShift) return undefined;
    const channel = sb
      .channel("notifications_shift_entries")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "shift_entries" }, payload => {
        const r = payload.new;
        const typeLabel = r.shift_type === "start" ? t("records.typeStart") : t("records.typeEnd");
        addNotification({
          type: "shift",
          title: t("notifications.shiftTitle", { type: typeLabel }),
          subtitle: t("notifications.shiftSubtitle", { name: r.full_name, plate: r.vehicle_plate || "—" }),
          path: "/form-response",
        });
      })
      .subscribe();
    return () => { sb.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canShift]);

  function dbNoteToItem(r) {
    const typeLabel = t(r.target_type === "vehicle" ? "notifications.typeVehicle" : "notifications.typeDriver");
    const name = r.target_label || r.target_key;
    const by = r.acted_by_email || "—";
    return {
      id: `db-${r.id}`,
      dbId: r.id,
      type: "active",
      read: !!r.is_read,
      time: r.created_at,
      title: t(r.kind === "deactivate" ? "notifications.activeDeactivated" : "notifications.activeReactivated", { type: typeLabel }),
      subtitle: r.reason
        ? t("notifications.activeSubtitleReason", { name, by, reason: r.reason })
        : t("notifications.activeSubtitle", { name, by }),
      path: r.target_type === "vehicle" ? "/fleet" : "/drivers",
    };
  }

  function oilNoteToItem(r) {
    const left = r.remaining_km == null ? null : Number(r.remaining_km);
    const when = r.expected_date ? ` · expected ${dmy(r.expected_date)}` : "";
    const head = r.kind === "overdue" ? "Oil change overdue"
      : r.kind === "unanswered" ? "Driver notified, no oil change recorded"
      : "Oil change soon";
    const detail = r.kind === "overdue" && left != null ? `${fmtKm(Math.abs(left))} km over`
      : left != null ? `${fmtKm(left)} km left${when}` : "";
    return {
      id: `oil-${r.id}`,
      oilId: r.id,
      type: "oil",
      read: !!r.is_read,
      time: r.created_at,
      title: head,
      subtitle: `${r.vehicle_plate}${detail ? " — " + detail : ""}`,
      path: `/fleet/oil-changes?plate=${encodeURIComponent(r.vehicle_plate)}`,
    };
  }

  async function fetchOilNotes() {
    const { data } = await sb.from("oil_notifications")
      .select("id,kind,vehicle_plate,remaining_km,expected_date,created_at,is_read")
      .eq("is_read", false)
      .order("created_at", { ascending: false })
      .limit(MAX_STORED);
    if (data) setOilNotes(data);
  }

  useEffect(() => {
    if (!canOil) { setOilNotes([]); return undefined; }
    fetchOilNotes();
    const channel = sb
      .channel("notifications_oil")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "oil_notifications" }, payload => {
        const r = payload.new;
        setOilNotes(list => (list.some(x => x.id === r.id) ? list : [r, ...list].slice(0, MAX_STORED)));
        setToast(oilNoteToItem(r));
        playNotificationSound();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "oil_notifications" }, payload => {
        const r = payload.new;
        setOilNotes(list => (r.is_read ? list.filter(x => x.id !== r.id) : list.map(x => (x.id === r.id ? { ...x, ...r } : x))));
      })
      .subscribe();
    return () => { sb.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canOil]);

  // Admin and fleet manager: on load, whenever the PetroApp wallet page (re)loads, and
  // every 30 minutes.  Any error (066 not run yet) = no alert.
  useEffect(() => {
    if (!canPetro) { setPetroLow(null); return undefined; }
    let alive = true;
    const check = async () => {
      const { data, error } = await loadPetroSummary();
      if (alive) setPetroLow(error ? null : lowBalanceNote(data));
    };
    check();
    const timer = setInterval(check, PETRO_REFRESH_MS);
    window.addEventListener(PETRO_WALLET_CHANGED, check);
    return () => { alive = false; clearInterval(timer); window.removeEventListener(PETRO_WALLET_CHANGED, check); };
  }, [canPetro]);

  const petroItem = petroLow && {
    id: `petro-low-${petroLow.key}`,
    petroKey: petroLow.key,
    type: "petro",
    read: petroReadKey === petroLow.key,
    time: new Date().toISOString(),
    title: t("petroWallet.bell.low"),
    subtitle: petroLow.daysLeft == null || petroLow.balance <= 0
      ? t("petroWallet.bell.emptySub", { balance: fmtMoney(petroLow.balance) })
      : t("petroWallet.bell.lowSub", { n: petroLow.daysLeft, balance: fmtMoney(petroLow.balance) }),
    path: "/fuel-invoice/petroapp-wallet",
  };

  function markPetroRead() {
    if (!petroLow) return;
    savePetroKey(petroLow.key);
    setPetroReadKey(petroLow.key);
  }

  async function fetchDbNotes() {
    const { data } = await sb.from("admin_notifications")
      .select("id,kind,target_type,target_key,target_label,reason,acted_by_email,created_at,is_read")
      .eq("is_read", false)
      .order("created_at", { ascending: false })
      .limit(MAX_STORED);
    if (data) setDbNotes(data);
  }

  useEffect(() => {
    if (!isAdmin) { setDbNotes([]); return undefined; }
    fetchDbNotes();
    const channel = sb
      .channel("notifications_admin_active_status")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "admin_notifications" }, payload => {
        const r = payload.new;
        setDbNotes(list => (list.some(x => x.id === r.id) ? list : [r, ...list].slice(0, MAX_STORED)));
        setToast(dbNoteToItem(r));
        playNotificationSound();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "admin_notifications" }, payload => {
        const r = payload.new;
        setDbNotes(list => (r.is_read ? list.filter(x => x.id !== r.id) : list.map(x => (x.id === r.id ? { ...x, ...r } : x))));
      })
      .subscribe();
    return () => { sb.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  // Database-backed notes (admins) first, then the local live-event ones, newest first.
  // The PetroApp alert stays on top while unread.
  const items = [...(petroItem ? [petroItem] : []), ...[...dbNotes.map(dbNoteToItem), ...oilNotes.map(oilNoteToItem), ...notifications.filter(n => canOpen(n.path))]
    .sort((a, b) => new Date(b.time) - new Date(a.time))]
    .slice(0, MAX_STORED);
  const unreadCount = items.filter(n => !n.read).length;

  async function markDbRead(ids) {
    setDbNotes(list => (ids ? list.filter(x => !ids.includes(x.id)) : []));
    const { error } = await sb.rpc("mark_admin_notifications_read", { p_ids: ids });
    if (error) fetchDbNotes(); // could not save: show what is really still unread
  }

  async function markOilRead(ids) {
    setOilNotes(list => (ids ? list.filter(x => !ids.includes(x.id)) : []));
    if (!markOil) return;      // View only: put away on this screen, still unread for the others
    const { error } = await sb.rpc("mark_oil_notifications_read", { p_ids: ids });
    if (error) fetchOilNotes();
  }

  function markAllRead() {
    setNotifications(list => list.map(n => ({ ...n, read: true })));
    if (isAdmin && dbNotes.length) markDbRead(null);
    if (canOil && oilNotes.length) markOilRead(null);
    markPetroRead();
  }

  function handleItemClick(n) {
    if (n.petroKey) markPetroRead();
    else if (n.dbId) markDbRead([n.dbId]);
    else if (n.oilId) markOilRead([n.oilId]);
    else setNotifications(list => list.map(x => (x.id === n.id ? { ...x, read: true } : x)));
    setOpen(false);
    navigate(n.path);
  }

  const bell = (
    <div className="notif-bell-wrap" ref={rootRef}>
      <button className="notif-bell-btn" onClick={() => setOpen(o => !o)} aria-label={t("notifications.title")}>
        🔔
        {unreadCount > 0 && <span className="notif-badge">{unreadCount > 9 ? "9+" : unreadCount}</span>}
      </button>
      {open && (
        <div className="notif-panel">
          <div className="notif-panel-header">
            <span>{t("notifications.title")}</span>
            {unreadCount > 0 && <button className="notif-mark-all" onClick={markAllRead}>{t("notifications.markAllRead")}</button>}
          </div>
          <div className="notif-list">
            {!items.length ? (
              <div className="notif-empty">{t("notifications.empty")}</div>
            ) : items.map(n => (
              <button key={n.id} className={"notif-item" + (n.read ? "" : " unread")} onClick={() => handleItemClick(n)}>
                <span className="notif-item-icon">{n.type === "fuel" ? "⛽" : n.type === "active" ? "🔄" : n.type === "oil" ? "🛢️" : n.type === "petro" ? "💳" : "📝"}</span>
                <span className="notif-item-body">
                  <span className="notif-item-title">{n.title}</span>
                  <span className="notif-item-subtitle">{n.subtitle}</span>
                  <span className="notif-item-time">{formatLocalDateTime(n.time)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      {headerEl && createPortal(bell, headerEl)}
      {toast && createPortal(
        <div className="reinforcement-toast">
          <span className="reinforcement-toast-icon">{toast.type === "fuel" ? "⛽" : toast.type === "active" ? "🔄" : toast.type === "oil" ? "🛢️" : "📝"}</span>
          <span>{toast.title}: {toast.subtitle}</span>
          <button className="btn btn-primary" onClick={() => { navigate(toast.path); setToast(null); }}>{t("fuel.openRequest")}</button>
          <button className="btn" onClick={() => setToast(null)}>{t("common.close")}</button>
        </div>,
        document.body
      )}
    </>
  );
}
