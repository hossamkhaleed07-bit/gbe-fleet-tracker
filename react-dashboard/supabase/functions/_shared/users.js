// What the two functions of the Users page (081) share.
import { Refusal, bearer, must } from "./http.js";

export const ROLES = ["admin", "fleet_manager", "project_supervisor", "viewer", "custom"];

// An error raised by 081 (USERS_...) is for the caller; anything else is ours.
export function orUsers(result, step) {
  const code = /\bUSERS_[A-Z_]+\b/.exec(result.error?.message || "")?.[0];
  if (code) throw new Refusal(code, result.error.code === "42501" ? 403 : 409);
  // 081 is not in the database (yet, or any more)
  if (["PGRST202", "42883"].includes(result.error?.code)) throw new Refusal("USERS_NOT_INSTALLED", 503);
  return must(result, step);
}

// Who is calling, from Supabase's current record of the account and not from the token.
export async function dashboardCaller(req, service, roles, refusal) {
  const token = bearer(req);
  const { data, error } = token ? await service.auth.getUser(token) : {};
  if (error && (!error.status || error.status >= 500)) must({ error }, "who is calling");
  if (!data?.user) throw new Refusal("USERS_SIGNED_OUT", 401);
  if (!roles.includes(data.user.app_metadata?.role)) throw new Refusal(refusal, 403);
  return { user: data.user, token };
}
