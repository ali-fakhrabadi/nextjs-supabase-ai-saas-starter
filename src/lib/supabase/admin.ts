import "server-only";

import { createClient } from "@supabase/supabase-js";

import { serverEnv } from "@/lib/env";

/**
 * Service-role client. It bypasses Row Level Security, so it is used in exactly three
 * places: the Stripe webhook, the creation of a Stripe customer for an organization, and the
 * completion of an AI request.
 * Never pass it to code that handles user input without its own authorization check.
 */
export function createSupabaseAdminClient() {
  const env = serverEnv();
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
