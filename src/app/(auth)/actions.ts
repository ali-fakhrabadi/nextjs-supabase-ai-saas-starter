"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { requireUser, safeNextPath } from "@/lib/auth";
import { openedByEmailLink } from "@/lib/recovery";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface AuthFormState {
  error?: string;
  message?: string;
}

const email = z.email().max(254).transform((e) => e.toLowerCase());
const password = z.string().min(10, "Use at least 10 characters.").max(128);
const credentials = z.object({ email, password });

const CHECK_INBOX = "Check your inbox to confirm your e-mail address. If nothing arrives, wait a few minutes and try again.";

export async function signUp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signUp(parsed.data);
  if (error) {
    // Only an address that already signed up can hit the e-mail limit, so do not say so.
    if (error.code === "over_email_send_rate_limit") return { message: CHECK_INBOX };
    return { error: error.code === "weak_password" ? "Choose a stronger password." : "Sign-up failed." };
  }
  // With confirmed e-mail GoTrue answers the same way for new and for registered addresses.
  if (!data.session) return { message: CHECK_INBOX };
  redirect("/orgs/new");
}

export async function signIn(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  // Same message for every failure: it must not reveal whether an account exists.
  if (!parsed.success) return { error: "Wrong e-mail or password." };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: "Wrong e-mail or password." };
  redirect(safeNextPath(formData.get("next")));
}

export async function signOut() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/");
}

// ----- e-mail links ---------------------------------------------------------------------------

const emailLink = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{20,200}$/),
  type: z.enum(["signup", "recovery"]),
});

/** Redeems the one-time token of a confirmation or recovery e-mail and signs the user in. */
export async function confirmEmailLink(token: string, type: string, _prev: AuthFormState): Promise<AuthFormState> {
  const parsed = emailLink.safeParse({ token, type });
  const invalid = { error: "This link is invalid or has expired. Request a new one." };
  if (!parsed.success) return invalid;

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ token_hash: parsed.data.token, type: parsed.data.type });
  if (error) return invalid;
  redirect(parsed.data.type === "recovery" ? "/reset-password" : "/dashboard");
}

export async function requestPasswordReset(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = email.safeParse(formData.get("email"));
  if (!parsed.success) return { error: "Enter a valid e-mail address." };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data);
  // The answer never depends on the address; the operator sees delivery problems in the log.
  if (error) console.warn("password reset e-mail not sent", { code: error.code, status: error.status });
  return { message: "If an account uses this address, a link to set a new password is on its way." };
}

export async function resetPassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = password.safeParse(formData.get("password"));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };

  const { supabase } = await requireUser();
  const { data: token } = await supabase.auth.getClaims();
  if (!openedByEmailLink(token?.claims.amr)) return { error: "This link has expired. Request a new one." };

  const { error } = await supabase.auth.updateUser({ password: parsed.data });
  if (error) {
    if (error.code === "same_password") return { error: "Choose a password you have not used here before." };
    return { error: error.code === "weak_password" ? "Choose a stronger password." : "Could not change the password." };
  }
  // Whoever knew the old password must not stay signed in.
  const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
  if (signOutError) console.error("other sessions not revoked", { error: signOutError.message });
  redirect("/dashboard");
}
