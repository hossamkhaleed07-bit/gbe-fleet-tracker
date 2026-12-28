import { useEffect, useState } from "react";
import { SETTLEMENTS_CHANGED, countPending } from "../lib/supervisorPending";

// Supervisor submissions waiting for an admin (the number beside the menu entry).
// 0 for everybody else, and before 077 is installed.
export function useSupervisorPending(enabled) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const load = () => countPending().then(n => { if (live) setCount(n); });
    load();
    const timer = setInterval(load, 120000);
    window.addEventListener(SETTLEMENTS_CHANGED, load);
    return () => { live = false; clearInterval(timer); window.removeEventListener(SETTLEMENTS_CHANGED, load); };
  }, [enabled]);
  return enabled ? count : 0;
}
