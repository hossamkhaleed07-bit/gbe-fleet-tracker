// An admin makes, resets, stops or restarts a supervisor's account.
//   { action: "create" | "reset", supervisor_id }        -> { password }, shown once, kept nowhere
//   { action: "deactivate" | "activate", supervisor_id } -> {}
// 077's functions are called with the admin's own token, so the log names the real person and
// the database checks the role again.
import { randomPassword } from "../_shared/password.js";
import { ROLE, Refusal, caller, must, orRefuse, serve, text } from "../_shared/http.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FOREVER = "876000h";      // 100 years

export const handler = ({ service, as }) => (req) => serve(req, "supervisor-accounts", async (body) => {
  const { token } = await caller(req, service, "admin");
  const action = ACTIONS[Object.hasOwn(ACTIONS, body.action) ? body.action : ""], id = text(body.supervisor_id, 40);
  if (!action || !UUID.test(id)) throw new Refusal("BAD_REQUEST");
  const admin = as(token);
  const read = () => admin.from("supervisors").select("id,user_id").eq("id", id).maybeSingle();
  const supervisor = must(await read(), "supervisor");
  if (!supervisor) throw new Refusal("SUP_PORTAL_SUPERVISOR_NOT_FOUND", 409);
  return action({ id, supervisor, admin, read, accounts: service.auth.admin });
});

const ACTIONS = {
  async create({ id, supervisor, admin, read, accounts }) {
    if (supervisor.user_id) throw new Refusal("SUP_PORTAL_ALREADY_LINKED", 409);
    const password = randomPassword();
    // the address says nothing about the person and cannot receive mail
    const { user } = must(await accounts.createUser({
      email: `${crypto.randomUUID()}@portal.invalid`, password, email_confirm: true, app_metadata: { role: ROLE } }), "create");
    const linked = await admin.rpc("supervisor_admin_link_account", { p_supervisor: id, p_user_id: user.id });
    if (linked.error) {
      // no answer is not a "no": look before removing the account
      const now = await read();
      if (now.error || now.data?.user_id === user.id) {
        if (now.error) orRefuse(linked, "link");      // unknown: the unlinked account opens nothing
      } else {
        must(await accounts.deleteUser(user.id), "undo create");
        orRefuse(linked, "link");
      }
    }
    return { password };
  },
  async reset({ id, admin, accounts }) {
    // first the database refuses the old session, then the password changes (which ends it).
    // If the second step fails the account stays blocked and the reset is repeated.
    const user = orRefuse(await admin.rpc("supervisor_admin_mark_reset", { p_supervisor: id }), "mark reset");
    const password = randomPassword();
    must(await accounts.updateUserById(user, { password }), "new password");
    return { password };
  },
  async deactivate({ id, admin, accounts }) {
    const user = orRefuse(await admin.rpc("supervisor_admin_set_active", { p_supervisor: id, p_active: false }), "deactivate");
    // the database already refuses this account everywhere, sign-in included; the ban is a second lock
    const ban = user && await accounts.updateUserById(user, { ban_duration: FOREVER });
    if (ban?.error) console.error(`supervisor-accounts: ban ${ban.error.code || ban.error.status || ""}`);
    return {};
  },
  async activate({ id, supervisor, admin, accounts }) {
    if (!supervisor.user_id) throw new Refusal("SUP_PORTAL_ACCOUNT_REQUIRED", 409);
    // unban first: if the next step fails the database still refuses the account
    must(await accounts.updateUserById(supervisor.user_id, { ban_duration: "none" }), "unban");
    orRefuse(await admin.rpc("supervisor_admin_set_active", { p_supervisor: id, p_active: true }), "activate");
    return {};
  },
};
