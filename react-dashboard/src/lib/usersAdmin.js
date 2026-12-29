// The Users page (081): dashboard accounts, for system administrators.  Reading goes to two
// admin-only database functions; every change goes through the Edge Function dashboard-users,
// which holds the server key.  A temporary password is in that function's one answer only.
import { sb } from "./supabase";

export const PROJECTS = ["FDP", "ADM", "LMS", "JDL", "MGF"];
export const DEPARTMENTS = ["ceo", "finance", "emu", "fleet", "project_manager"];
export const ROLES = ["admin", "fleet_manager", "project_supervisor", "viewer"];
export const STATES = ["active", "first", "stopped", "unfinished"];
export const STATE_PILL = { active: "green", first: "blue", stopped: "red", unfinished: "orange" };
const FIELDS = ["full_name", "role", "project", "department", "account_status"];

export const ERROR_CODES = [
  "USERS_ADMIN_ONLY", "USERS_NOT_YOURSELF", "USERS_NOT_FOUND", "USERS_PORTAL_ACCOUNT", "USERS_ROLE_INVALID", "USERS_PROJECT_REQUIRED", "USERS_PROJECT_INVALID",
  "USERS_NAME_REQUIRED", "USERS_NAME_INVALID", "USERS_DEPARTMENT_INVALID", "USERS_EMAIL_USED", "USERS_EMAIL_INVALID", "USERS_LAST_ADMIN", "USERS_STOPPED", "USERS_NOT_FINISHED",
  "USERS_SAVED_NOT_FINISHED", "USERS_RESET_AGAIN", "USERS_NOT_INSTALLED", "USERS_SIGNED_OUT", "USERS_NO_ACCESS", "NOT_DEPLOYED", "PASSWORD_RULES", "CURRENT_WRONG", "TRY_LATER", "SIGN_IN_AGAIN",
];
// -> the key under users.errors, or null
export function usersError(error) {
  if (!error) return null;
  const msg = `${error.code || ""} ${error.message || ""}`;
  if (/PGRST202|42883|schema cache/i.test(msg)) return "USERS_NOT_INSTALLED";
  return ERROR_CODES.find(c => new RegExp(`\\b${c}\\b`).test(msg)) || "FAILED";
}
// FunctionsHttpError carries the Response; no answer at all, or 404, means it is not deployed.
export async function functionError(error) {
  const res = error?.context;
  if (typeof res?.status !== "number" || res.status === 404) return { message: "NOT_DEPLOYED" };
  try { const body = await res.json(); if (ERROR_CODES.includes(body?.error)) return { message: body.error, rule: body.rule }; } catch { /* not JSON */ }
  return { message: "FAILED" };
}
async function invoke(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  return error ? { data: null, error: await functionError(error) } : { data, error: null };
}

export const loadUsers = () => sb.rpc("user_admin_list");
export const loadUsersLog = () => sb.rpc("user_admin_log");
// action: create | update | reset | stop | start | finish
export const userAction = (action, userId, fields = {}) => invoke("dashboard-users", { action, ...(userId ? { user_id: userId } : {}), ...fields });
export const choosePassword = (current, next) => invoke("dashboard-password", { current_password: current, new_password: next });

// Offered to everybody: System Administrator.  An old role only to the account that has it.
export const rolesFor = (user) => ROLES.filter(r => r === "admin" || r === user?.role);
export const actionsFor = (user) => (user.is_me ? [] : { stopped: ["start"], unfinished: ["finish"] }[user.state] || ["edit", "reset", "stop"]);

export function filterUsers(users, { q = "", role = "", state = "" } = {}) {
  const find = q.trim().toLowerCase();
  return users.filter(u => (!role || u.role === role) && (!state || u.state === state) && (!find || `${u.full_name || ""} ${u.email || ""}`.toLowerCase().includes(find)));
}
// one line of the log -> [{ field, from, to }];  the first copy and the reactions without fields -> []
export const changesOf = (l) => (l.action === "seeded" ? [] : FIELDS.filter(f => (l.old && f in l.old) || (l.new && f in l.new)).map(f => ({ field: f, from: l.old?.[f] || null, to: l.new?.[f] || null })));

// null = good, or the rule it breaks first (the server checks again)
export function newPasswordProblem(next, again) {
  if ([...next].length < 10 || !/\p{L}/u.test(next) || !/\p{Nd}/u.test(next)) return "rules";
  return next === again ? null : "mismatch";
}
