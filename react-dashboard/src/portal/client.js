import { createClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../lib/supabaseConfig";

// Its own place in the browser: signing in here doesn't sign anybody out of the dashboard.
export const STORAGE_KEY = "gbe-supervisor-portal";
export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: STORAGE_KEY, detectSessionInUrl: false } });
