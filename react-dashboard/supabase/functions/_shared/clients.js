// The real connections.  The server key stays in this process: it is read from the
// function's own environment and never sent anywhere but Supabase.
import { createClient } from "npm:@supabase/supabase-js@2.112.4";

const url = Deno.env.get("SUPABASE_URL");
const anon = Deno.env.get("SUPABASE_ANON_KEY");
const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

export const clients = () => ({
  service: createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth }),
  // the database sees the person who called, with that person's own rights
  as: (token) => createClient(url, anon, { auth, global: { headers: { Authorization: `Bearer ${token}` } } }),
  // a client of its own: signing in would change who `service` is
  signIn: (email, password) => createClient(url, anon, { auth }).auth.signInWithPassword({ email, password }),
  wait: (ms) => new Promise(r => setTimeout(r, ms)),
});
