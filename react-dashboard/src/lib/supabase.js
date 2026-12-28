import { createClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./supabaseConfig";

export { SUPABASE_URL };
export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
