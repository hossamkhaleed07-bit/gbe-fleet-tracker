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
const ask = async (sb) => { try { return gateOf(await sb.rpc("my_account")); } catch { return "open"; } };

// Asks, and renews the token once when it carries an old role or project.
// -> { gate, renewed }:  "waiting" = still old after renewing (a change that is not finished)
export async function checkAccount(sb) {
  const gate = await ask(sb);
  if (gate !== "refresh") return { gate, renewed: false };
  try { const { error } = await sb.auth.refreshSession(); if (error) return { gate: "waiting", renewed: false }; } catch { return { gate: "waiting", renewed: false }; }
  const now = await ask(sb);
  return { gate: now === "refresh" ? "waiting" : now, renewed: true };
}
