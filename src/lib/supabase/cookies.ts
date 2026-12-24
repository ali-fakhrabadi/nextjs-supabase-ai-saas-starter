import type { CookieOptions } from "@supabase/ssr";

const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/**
 * Tightens the options @supabase/ssr picks for the session cookie (readable by scripts, valid for
 * 400 days). No browser code needs the cookie here, so it is HttpOnly. Every refresh extends it,
 * so 30 days only ends sessions that were not used for a month.
 */
export function sessionCookieOptions(options: CookieOptions, siteUrl: string | undefined): CookieOptions {
  return {
    ...options,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: siteUrl?.startsWith("https://") ?? true,
    // 0 deletes the cookie and must stay 0.
    maxAge: options.maxAge === undefined ? MAX_AGE_SECONDS : Math.min(options.maxAge, MAX_AGE_SECONDS),
  };
}
