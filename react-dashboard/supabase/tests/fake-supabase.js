// Stands in for Supabase Auth and its client, on a PGlite database with the real 077.  Used by
// the tests of the Edge Functions: accounts, bans and sessions behave as Supabase documents.
//   run(role, claims, sql, params) -> rows, or throws the database's error
//   real: true (081) -> accounts are also rows of auth.users, and a token keeps the role it was
//   made with until it is refreshed, as on Supabase
export function fakeSupabase(run, { real = false } = {}) {
  const users = new Map(), sessions = new Map(), fail = new Map(), calls = [], made = new Map();
  const mirror = (u) => real && run("postgres", null, `insert into auth.users (id, email, raw_app_meta_data, banned_until) values ($1, $2, $3, $4)
    on conflict (id) do update set raw_app_meta_data = excluded.raw_app_meta_data, banned_until = excluded.banned_until`, [u.id, u.email, u.app_metadata, u.banned_until || null]);
  const fault = (step) => { calls.push(step); const e = fail.get(step); if (e) fail.delete(step); return e ? { data: { user: null, session: null }, error: e } : null; };
  const answer = async (fn) => { try { return { data: await fn(), error: null }; } catch (e) { return { data: null, error: { message: e.message, code: e.code, hint: e.hint } }; } };
  const endSessions = async (id) => { for (const [t, u] of sessions) if (u === id) sessions.delete(t); await run("postgres", null, "delete from auth.sessions where user_id = $1", [id]); };

  const db = (role, claims) => ({
    rpc: async (name, args = {}) => {
      const lost = fail.get(`lost ${name}`), f = lost ? null : fault(name); if (f) return { data: null, error: f.error };
      const k = Object.keys(args);
      const r = await answer(async () => (await run(role, claims, `select public.${name}(${k.map((x, i) => `${x} => $${i + 1}`)}) as r`, Object.values(args)))[0].r);
      if (lost) { fail.delete(`lost ${name}`); return { data: null, error: lost }; }     // done, but the answer never came
      return r;
    },
    from: (table) => ({ select: (cols) => ({ eq: (c, v) => ({ maybeSingle: async () => {
      const f = fault(`read ${table}`); if (f) return { data: null, error: f.error };
      return answer(async () => (await run(role, claims, `select ${cols} from public.${table} where ${c} = $1`, [v]))[0] ?? null);
    } }) }) }),
  });
  const claimsOf = (token) => { if (real) return made.get(token) || {}; const u = users.get(sessions.get(token)); return { sub: u?.id, session_id: token, email: u?.email, app_metadata: u?.app_metadata }; };
  const sign = (token, u) => made.set(token, structuredClone({ sub: u.id, session_id: token, email: u.email, app_metadata: u.app_metadata }));

  return {
    users, sessions, fail, calls, claimsOf,
    addUser: (u) => { const user = { id: crypto.randomUUID(), app_metadata: {}, ...u }; users.set(user.id, user); return user; },
    async open(user) {      // a new session; its id doubles as the token
      const id = crypto.randomUUID(); sessions.set(id, user.id); sign(id, user);
      await run("postgres", null, "insert into auth.sessions (id, user_id) values ($1, $2)", [id, user.id]);
      return id;
    },
    refresh(token) { sign(token, users.get(sessions.get(token))); },
    deps() {
      const self = this, waits = [];
      return {
        waits, wait: async (ms) => { waits.push(ms); },
        as: (token) => db("authenticated", claimsOf(token)),
        async signIn(email, password) {
          const f = fault("signIn"); if (f) return f;
          const user = [...users.values()].find(u => u.email === email);
          if (!user || user.password !== password) return { data: { session: null }, error: { code: "invalid_credentials", status: 400 } };
          if (user.banned) return { data: { session: null }, error: { code: "user_banned", status: 400 } };
          const token = await self.open(user);
          return { data: { user, session: { access_token: token, refresh_token: `r-${token}` } }, error: null };
        },
        service: { ...db("service_role", {}), auth: {
          getUser: async (token) => fault("getUser") || (sessions.has(token) ? { data: { user: users.get(sessions.get(token)) }, error: null }
            : { data: { user: null }, error: { code: "session_not_found", status: 403 } }),
          admin: {
            getUserById: async (id) => fault("getUserById") || { data: { user: structuredClone(users.get(id)) }, error: null },
            createUser: async ({ email, password, app_metadata, email_confirm }) => {
              const f = fault("createUser"); if (f) return f;
              if (real && [...users.values()].some(u => u.email === email)) return { data: { user: null }, error: { code: "email_exists", status: 422 } };
              const user = self.addUser({ email, password, app_metadata: real ? { provider: "email", providers: ["email"], ...app_metadata } : app_metadata, email_confirm });
              await mirror(user);
              return { data: { user }, error: null };
            },
            deleteUser: async (id) => fault("deleteUser") || (users.delete(id), { data: {}, error: null }),
            updateUserById: async (id, { password, ban_duration, app_metadata }) => {
              const f = fault(password ? "set password" : app_metadata ? "set role" : "ban"); if (f) return f;
              const user = users.get(id);
              if (password) { user.password = password; await endSessions(id); }
              if (ban_duration) { user.banned = ban_duration !== "none"; user.banned_until = user.banned ? new Date(Date.now() + 3.15e12).toISOString() : undefined; }
              if (app_metadata) user.app_metadata = Object.fromEntries(Object.entries({ ...user.app_metadata, ...app_metadata }).filter(([, v]) => v !== null));      // merged; null removes a key
              if (ban_duration || app_metadata) await mirror(user);
              return { data: { user }, error: null };
            },
          },
        } },
      };
    },
  };
}
