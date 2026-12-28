// The number of supervisor submissions waiting for an admin.  On its own, so the menu does
// not load the whole Supervisor Settlements library.
import { sb } from "./supabase";

export const SETTLEMENTS_CHANGED = "supervisor-settlements-changed";
export const WAITING = ["submitted", "resubmitted"];
export async function countPending() {
  const { count, error } = await sb.from("supervisor_settlements").select("id", { count: "exact", head: true }).in("status", WAITING);
  return error ? 0 : count || 0;
}
