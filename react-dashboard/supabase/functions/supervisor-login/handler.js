// Sign-in of a supervisor: NID + password -> a session.  Open to signed-out visitors.
//   { nid, password } -> { access_token, refresh_token }
//   401 LOGIN_FAILED: unknown NID, wrong password or inactive account, never which
//   429 LOCKED + locked_until: 5 tries in 15 minutes, for unknown NIDs too
import { ROLE, Refusal, must, serve, text, tokens, tryPassword } from "../_shared/http.js";

export const MIN_MS = 1200;     // every refusal takes at least this long

export const handler = ({ service, signIn, wait }) => (req) => serve(req, "supervisor-login", async (body) => {
  const started = Date.now();
  try {
    const nid = text(body.nid, 40), password = text(body.password, 200);
    // counted before the password is tried, so many guesses at once cannot slip through
    const begin = must(await service.rpc("supervisor_login_begin", { p_nid: nid }), "begin");
    if (!begin.allowed) throw new Refusal("LOCKED", 429, { locked_until: begin.locked_until });

    const user = begin.user_id && must(await service.auth.admin.getUserById(begin.user_id), "account").user;
    // an unknown NID goes the same way, with an address that doesn't exist
    const found = await tryPassword(signIn, user ? user.email : `${crypto.randomUUID()}@portal.invalid`, password);
    if (!found || found.user.id !== begin.user_id || found.user.app_metadata?.role !== ROLE) throw new Refusal("LOGIN_FAILED", 401);

    must(await service.rpc("supervisor_login_done", { p_nid: nid }), "done");
    return tokens(found.session);
  } catch (e) {
    await wait(Math.max(0, MIN_MS - (Date.now() - started)));
    throw e;
  }
});
