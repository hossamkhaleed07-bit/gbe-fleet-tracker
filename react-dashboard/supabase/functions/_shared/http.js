// What the three supervisor functions share: CORS, reading a request, one way to answer.
export const ROLE = "portal_supervisor";

// Any origin may call: access depends on the password or the bearer token, never on a cookie.
const cors = (req) => ({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": req.headers.get("access-control-request-headers") || "authorization, x-client-info, apikey, content-type",
  "Vary": "Access-Control-Request-Headers",
});

// An answer for the caller: only a code, never the reason from Supabase.
export class Refusal extends Error {
  constructor(code, status = 400, extra = {}) { super(code); this.code = code; this.status = status; this.extra = extra; }
}

export async function serve(req, name, handle) {
  const send = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  try {
    if (req.method !== "POST") throw new Refusal("BAD_REQUEST", 405);
    let body;
    try { body = await req.json(); } catch { throw new Refusal("BAD_REQUEST"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Refusal("BAD_REQUEST");
    return send(200, await handle(body));
  } catch (e) {
    if (e instanceof Refusal) return send(e.status, { error: e.code, ...e.extra });
    console.error(`${name}: ${e?.step || "unexpected"} ${e?.cause?.code || e?.cause?.status || e?.name || ""}`);
    return send(500, { error: "FAILED" });
  }
}

export const text = (v, max) => { if (typeof v !== "string" || !v || v.length > max) throw new Refusal("BAD_REQUEST"); return v; };
export const bearer = (req) => /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") || "")?.[1] || null;

// Supabase answers { data, error }.  An error here is ours, not the caller's: logged by its step
// and code only, because messages can carry an address or an NID.
export function must({ data, error }, step) {
  if (error) throw Object.assign(new Error(step), { step, cause: error });
  return data;
}
// An error raised by 077 (SUP_PORTAL_...) is for the caller; anything else is ours.
export function orRefuse(result, step) {
  const code = /\bSUP_PORTAL_[A-Z_]+\b/.exec(result.error?.message || "")?.[0];
  if (code) throw new Refusal(code, result.error.code === "42501" ? 403 : 409);
  return must(result, step);
}

// Who is calling, asked of Supabase and not read from the token.
export async function caller(req, service, role) {
  const token = bearer(req);
  const { data, error } = token ? await service.auth.getUser(token) : {};
  if (error && (!error.status || error.status >= 500)) must({ error }, "who is calling");
  if (data?.user?.app_metadata?.role !== role) throw new Refusal(role === "admin" ? "SUP_PORTAL_ADMIN_ONLY" : "SUP_PORTAL_NO_ACCESS", token && data?.user ? 403 : 401);
  return { user: data.user, token };
}

// Is this the password?  -> the session, or null when it is wrong.  A trouble at Supabase is
// not a wrong password.
export async function tryPassword(signIn, email, password) {
  const { data, error } = await signIn(email, password);
  if (!error && data?.session) return data;
  if (error?.code === "invalid_credentials" || error?.code === "user_banned" || (error?.status === 400 && !error.code)) return null;
  if (error?.status === 429) throw new Refusal("TRY_LATER", 503);
  throw Object.assign(new Error("sign in"), { step: "sign in", cause: error });
}
export const tokens = (session) => ({ access_token: session.access_token, refresh_token: session.refresh_token });
