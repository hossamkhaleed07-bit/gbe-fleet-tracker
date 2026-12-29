// An admin adds, edits, stops or restarts a dashboard account, or gives it a new password.
//   { action: "create", email, full_name, role, project, department }            -> { password }
//   { action: "update", user_id, full_name, role, project, department }          -> {}
//   { action: "reset", user_id }                                                 -> { password }
//   { action: "stop" | "start", user_id }                                        -> {}
//   { action: "finish", user_id, [full_name, role, project, department] }        -> {} or { password }
// Custom access (082): with role "custom", create, update and finish take { scope, project, pages, seen }
// instead of a role's project, and go to user_access_save.  Any other role, and a page opened
// before 082 (it sends no pages), works as in 081.
// A password is in that one answer and nowhere else.
//
// Every change goes to the database first, with the admin's own token: it checks the admin again,
// writes the log, and refuses the account's old token from there on.  Then Supabase's sign-in
// system gets the same role, project and status.  If that second step fails the account stays
// closed, 409 USERS_SAVED_NOT_FINISHED, and "finish" repeats it.  Nothing is ever deleted.
import { randomPassword } from "../_shared/password.js";
import { Refusal, must, serve, text } from "../_shared/http.js";
import { dashboardCaller, orUsers } from "../_shared/users.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FOREVER = "876000h";      // 100 years

export const handler = ({ service, as }) => (req) => serve(req, "dashboard-users", async (body) => {
  const { token } = await dashboardCaller(req, service, ["admin"], "USERS_ADMIN_ONLY");
  const action = Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
  if (!action) throw new Refusal("BAD_REQUEST");
  const id = body.action === "create" ? null : text(body.user_id, 40);
  if (id && !UUID.test(id)) throw new Refusal("BAD_REQUEST");
  return action({ id, body, admin: as(token), accounts: service.auth.admin });
});

const optional = (v, max) => (v === undefined || v === null || v === "" ? null : text(v, max));
const details = (b) => ({ p_full_name: text(b.full_name, 400), p_role: text(b.role, 40), p_project: optional(b.project, 40), p_department: optional(b.department, 40) });

// { fuel_invoices: "edit", ... }: the database checks the names and levels
function pagesOf(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length > 100 || Object.values(v).some(x => typeof x !== "string")) throw new Refusal("BAD_REQUEST");
  return v;
}
const access = (b) => ({ p_scope: text(b.scope, 20), p_project: optional(b.project, 40), p_pages: pagesOf(b.pages) });
const seen = (v) => (v ? { scope: text(v.scope, 20), project: optional(v.project, 40), pages: pagesOf(v.pages) } : null);
const checklist = (b) => b.role === "custom" && b.pages !== undefined;
// The body is read and refused here, before anything is made or saved.
const saving = (b) => (checklist(b)
  ? ["user_access_save", { p_full_name: text(b.full_name, 400), p_department: optional(b.department, 40), ...access(b), p_seen: seen(b.seen) }]
  : ["user_admin_save", details(b)]);
const save = (admin, id, [fn, values]) => admin.rpc(fn, { p_user: id, ...values });
const checkNew = (admin, email, b) => (checklist(b)
  ? admin.rpc("user_access_check_new", { p_email: email, ...access(b) })
  : admin.rpc("user_admin_check_new", { p_email: email, p_role: text(b.role, 40), p_project: optional(b.project, 40) }));

// The second step.  From here on the change is saved, so a failure is "not finished", not "failed".
async function finishing(step) {
  try { return await step(); } catch (e) {
    console.error(`dashboard-users: not finished, ${e?.step || e?.code || e?.name} ${e?.cause?.code || e?.cause?.status || ""}`);
    throw new Refusal("USERS_SAVED_NOT_FINISHED", 409);
  }
}

// Writes the saved role, project and status to the sign-in system, and only what differs.
async function apply(accounts, id, row) {
  const { user } = must(await accounts.getUserById(id), "read account");
  const { role, project, ...others } = user.app_metadata || {};
  const change = {};
  if (role !== row.role || (project || null) !== row.project) change.app_metadata = { role: row.role, project: row.project };      // null removes it
  const stopped = row.account_status === "suspended";
  if (stopped !== new Date(user.banned_until || 0) > new Date()) change.ban_duration = stopped ? FOREVER : "none";
  if (Object.keys(change).length === 0) return user;
  const { user: now } = must(await accounts.updateUserById(id, change), "write account");
  // Supabase merges app_metadata: the other keys must still be there
  const lost = Object.keys(others).filter(k => JSON.stringify(now.app_metadata?.[k]) !== JSON.stringify(others[k]));
  if (lost.length) must(await accounts.updateUserById(id, { app_metadata: { ...others, role: row.role, project: row.project } }), "put back other keys");
  return user;
}

// closes the account, sets the password, and closes it again: nothing done in between can lift the mark
async function givePassword(admin, accounts, id) {
  const password = randomPassword();
  must(await accounts.updateUserById(id, { password }), "new password");
  must(await admin.rpc("user_admin_mark_reset", { p_user: id, p_again: true }), "mark again");
  return { password };
}

const ACTIONS = {
  async create({ body, admin, accounts }) {
    const email = text(body.email, 254).trim().toLowerCase(), values = saving(body);
    orUsers(await checkNew(admin, email, body), "check");
    const password = randomPassword();
    // no role yet: whatever fails after this, the account opens nothing
    const made = await accounts.createUser({ email, password, email_confirm: true });
    if (made.error?.code === "email_exists") throw new Refusal("USERS_EMAIL_USED", 409);
    const { user } = must(made, "create");
    return finishing(async () => {
      const row = must(await save(admin, user.id, values), "save new");
      await apply(accounts, user.id, row);
      return { password };
    });
  },
  async update({ id, body, admin, accounts }) {
    const row = orUsers(await save(admin, id, saving(body)), "save");
    return finishing(async () => { await apply(accounts, id, row); return {}; });
  },
  async reset({ id, admin, accounts }) {
    orUsers(await admin.rpc("user_admin_mark_reset", { p_user: id }), "mark");
    try { return await givePassword(admin, accounts, id); } catch (e) {
      console.error(`dashboard-users: reset, ${e?.step || e?.name} ${e?.cause?.code || e?.cause?.status || ""}`);
      throw new Refusal("USERS_RESET_AGAIN", 409);      // closed until the reset is repeated
    }
  },
  stop: (x) => setActive(x, false),
  start: (x) => setActive(x, true),
  async finish({ id, body, admin, accounts }) {
    let row = orUsers(await admin.rpc("user_admin_read", { p_user: id }), "read saved");
    if (!row) row = orUsers(await save(admin, id, saving(body)), "save");
    return finishing(async () => {
      const before = await apply(accounts, id, row);
      // its creation stopped halfway, so nobody has seen its password
      return row.must_change_password && row.account_status === "active" && !before.app_metadata?.role ? givePassword(admin, accounts, id) : {};
    });
  },
};
async function setActive({ id, admin, accounts }, active) {
  const row = orUsers(await admin.rpc("user_admin_set_active", { p_user: id, p_active: active }), active ? "start" : "stop");
  return finishing(async () => { await apply(accounts, id, row); return {}; });
}
