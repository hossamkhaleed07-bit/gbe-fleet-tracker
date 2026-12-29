// Is this account still open?  (081)  The database refuses a closed account on its own; this
// only chooses the right screen.  Without 081 in the database, or when the question fails, the
// dashboard carries on exactly as before.
export const CHECK_EVERY = 60_000, CHECK_WAITING = 10_000;      // ms
export const FIRST_CHECK_LIMIT = 3_000;      // the first page never waits longer than this

// -> "open" | "change_password" | "stopped" | "signed_out" | "refresh"
export function gateOf({ data, error } = {}) {
  if (error) return "open";
  return ["change_password", "stopped", "signed_out", "refresh"].includes(data?.state) ? data.state : "open";
}
// access: the pages of a custom account (082); null = the answer had none; undefined = no answer
const ask = async (sb) => {
  try { const r = await sb.rpc("my_account"); return { gate: gateOf(r), access: r.error ? undefined : r.data?.access || null }; } catch { return { gate: "open", access: undefined }; }
};
// A custom account opens only with its checklist in hand.  No answer keeps the one it had.
export function customGate(gate, access, had) {
  if (gate !== "open") return { gate, access: null };
  const now = access === undefined ? had : access;
  return now ? { gate, access: now } : { gate: "waiting", access: null };
}

// Asks, and renews the token once when it carries an old role or project.
// -> { gate, access, renewed }:  "waiting" = still old after renewing (a change that is not finished)
export async function checkAccount(sb) {
  const { gate, access } = await ask(sb);
  if (gate !== "refresh") return { gate, access, renewed: false };
  try { const { error } = await sb.auth.refreshSession(); if (error) return { gate: "waiting", renewed: false }; } catch { return { gate: "waiting", renewed: false }; }
  const now = await ask(sb);
  return { gate: now.gate === "refresh" ? "waiting" : now.gate, access: now.access, renewed: true };
}
