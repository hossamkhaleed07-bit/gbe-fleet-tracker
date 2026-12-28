// A supervisor chooses a new password (always after a first sign-in or a reset).
//   { current_password, new_password } + the supervisor's own token -> a new session
//   400 PASSWORD_RULES + rule;  401 CURRENT_WRONG (counts towards the lock);  429 LOCKED
//   409 SIGN_IN_AGAIN: the password was changed, but the new session could not be made
import { passwordProblem } from "../_shared/password.js";
import { ROLE, Refusal, caller, must, orRefuse, serve, text, tokens, tryPassword } from "../_shared/http.js";

export const handler = ({ service, as, signIn }) => (req) => serve(req, "supervisor-password", async (body) => {
  const { user, token } = await caller(req, service, ROLE);
  const current = text(body.current_password, 200), next = text(body.new_password, 200);
  // 077 answers only an active supervisor whose session still exists
  const me = orRefuse(await as(token).rpc("supervisor_portal_me"), "me");
  const rule = passwordProblem(next, me.nid, current);
  if (rule) throw new Refusal("PASSWORD_RULES", 400, { rule });

  const begin = must(await service.rpc("supervisor_login_begin", { p_nid: me.nid }), "begin");
  if (!begin.allowed) throw new Refusal("LOCKED", 429, { locked_until: begin.locked_until });
  if (begin.user_id !== user.id) throw new Refusal("SUP_PORTAL_NO_ACCESS", 403);
  if (!await tryPassword(signIn, user.email, current)) throw new Refusal("CURRENT_WRONG", 401);

  const saved = await service.auth.admin.updateUserById(user.id, { password: next });      // ends every session
  if (saved.error?.code === "weak_password") throw new Refusal("PASSWORD_RULES", 400, { rule: "weak" });
  if (saved.error?.code === "same_password") throw new Refusal("PASSWORD_RULES", 400, { rule: "same" });
  must(saved, "save");
  try {
    must(await service.rpc("supervisor_password_changed", { p_user_id: user.id }), "changed");
    must(await service.rpc("supervisor_login_done", { p_nid: me.nid }), "done");
    return tokens((await tryPassword(signIn, user.email, next)).session);
  } catch (e) {
    console.error(`supervisor-password: after saving, ${e?.step || e?.code || e?.name}`);
    throw new Refusal("SIGN_IN_AGAIN", 409);
  }
});
