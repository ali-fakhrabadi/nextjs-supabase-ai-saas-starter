import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { serverEnv } from "@/lib/env";

import { sessionCookieOptions } from "./cookies";

/**
 * Supabase client acting as the signed-in user (anon key + the user's session cookie).
 * Every query it makes is subject to Row Level Security.
 */
export async function createSupabaseServerClient() {
  // Reading cookies first marks the route as dynamic, so it is never prerendered at build time.
  const cookieStore = await cookies();
  const env = serverEnv();
  return createServerClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, sessionCookieOptions(options, env.SITE_URL));
          }
        } catch {
          // Called from a Server Component: the proxy refreshes the session instead.
        }
      },
    },
  });
}
