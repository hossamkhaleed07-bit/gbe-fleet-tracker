// Somebody with a dashboard account chooses a new password (always after a temporary one).
//   { current_password, new_password } + his own token -> a new session
//   400 PASSWORD_RULES + rule;  401 CURRENT_WRONG;  403 USERS_STOPPED
//   409 SIGN_IN_AGAIN: the password was changed, but the new session could not be made
import { passwordProblem } from "../_shared/password.js";
import { Refusal, must, serve, text, tokens, tryPassword } from "../_shared/http.js";
import { ROLES, dashboardCaller, orUsers } from "../_shared/users.js";

export const handler = ({ service, as, signIn }) => (req) => serve(req, "dashboard-password", async (body) => {
  const { user, token } = await dashboardCaller(req, service, ROLES, "USERS_NO_ACCESS");
  const current = text(body.current_password, 200), next = text(body.new_password, 200);
  const { state } = orUsers(await as(token).rpc("my_account"), "my account");
  if (state === "stopped") throw new Refusal("USERS_STOPPED", 403);
  if (state === "signed_out") throw new Refusal("USERS_SIGNED_OUT", 401);
  const rule = passwordProblem(next, null, current);
  if (rule) throw new Refusal("PASSWORD_RULES", 400, { rule });

  // read before the password is tried: if an admin gives a new one meanwhile, the mark stays
  const resetAt = must(await service.rpc("user_password_begin", { p_user: user.id }), "begin");
  if (!await tryPassword(signIn, user.email, current)) throw new Refusal("CURRENT_WRONG", 401);

  const saved = await service.auth.admin.updateUserById(user.id, { password: next });      // ends every session
  if (saved.error?.code === "weak_password") throw new Refusal("PASSWORD_RULES", 400, { rule: "weak" });
  if (saved.error?.code === "same_password") throw new Refusal("PASSWORD_RULES", 400, { rule: "same" });
  must(saved, "save");
  try {
    if (!must(await service.rpc("user_password_changed", { p_user: user.id, p_reset_at: resetAt }), "changed")) throw new Refusal("RESET_MEANWHILE");
    return tokens((await tryPassword(signIn, user.email, next)).session);
  } catch (e) {
    console.error(`dashboard-password: after saving, ${e?.step || e?.code || e?.name}`);
    throw new Refusal("SIGN_IN_AGAIN", 409);
  }
});
