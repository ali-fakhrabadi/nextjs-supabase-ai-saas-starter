"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { chatCompletion, AiProviderError } from "@/lib/ai/client";
import { creditErrorMessage } from "@/lib/ai/errors";
import { buildSummaryMessages, parseSummary, SummaryFormatError } from "@/lib/ai/summarize";
import { requireMembership, requireUser } from "@/lib/auth";
import { serverEnv } from "@/lib/env";
import { stripeClient } from "@/lib/stripe/client";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export interface FormState {
  error?: string;
  message?: string;
  inviteLink?: string;
}

const orgName = z.string().trim().min(2, "Use 2 to 80 characters.").max(80, "Use 2 to 80 characters.");

// ----- organizations --------------------------------------------------------------------------

export async function createOrganization(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = orgName.safeParse(formData.get("name"));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("create_organization", { p_name: parsed.data });
  if (error) {
    return { error: error.message === "organization_limit_reached" ? "You can own up to 10 organizations." : "Could not create the organization." };
  }
  redirect(`/orgs/${data as string}`);
}

// ----- notes ----------------------------------------------------------------------------------

const noteInput = z.object({
  title: z.string().trim().min(1, "Give the note a title.").max(200),
  body: z.string().max(20_000, "Notes are limited to 20,000 characters."),
});

export async function createNote(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = noteInput.safeParse({ title: formData.get("title"), body: formData.get("body") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { supabase, user } = await requireMembership(orgId);
  const { data, error } = await supabase
    .from("notes")
    .insert({ org_id: orgId, author_id: user.id, title: parsed.data.title, body: parsed.data.body })
    .select("id")
    .single();
  if (error) return { error: "Could not save the note." };
  redirect(`/orgs/${orgId}/notes/${data.id}`);
}

export async function deleteNote(orgId: string, noteId: string) {
  const { supabase } = await requireMembership(orgId);
  await supabase.from("notes").delete().eq("id", noteId).eq("org_id", orgId);
  revalidatePath(`/orgs/${orgId}`);
  redirect(`/orgs/${orgId}`);
}

export async function summarizeNote(orgId: string, noteId: string, _prev: FormState): Promise<FormState> {
  const { supabase } = await requireMembership(orgId);
  const env = serverEnv();

  const { data: note } = await supabase.from("notes").select("id, title, body").eq("id", noteId).eq("org_id", orgId).maybeSingle();
  if (!note) return { error: "Note not found." };
  if (!note.body.trim()) return { error: "The note is empty." };

  // 1. Reserve a credit: plan gate, monthly per-user limit and burst limit, enforced in Postgres.
  const { data: reservation, error: reserveError } = await supabase
    .rpc("reserve_ai_request", { p_org: orgId, p_feature: "note_summary" })
    .single<{ usage_id: number; used: number; monthly_limit: number }>();
  if (reserveError || !reservation) return { error: creditErrorMessage(reserveError) };

  // 2. Call the model.
  try {
    const result = await chatCompletion(
      {
        baseUrl: env.AI_BASE_URL,
        apiKey: env.AI_API_KEY,
        model: env.AI_MODEL,
        timeoutMs: env.AI_TIMEOUT_MS,
        jsonMode: env.AI_JSON_MODE,
        extraBody: env.AI_EXTRA_BODY,
      },
      buildSummaryMessages(note.title, note.body),
      { maxTokens: 500, temperature: 0.2 },
    );
    const summary = parseSummary(result.content);
    // 3. Store the result and mark the credit as used.
    const { error } = await supabase.rpc("complete_ai_request", {
      p_usage_id: reservation.usage_id,
      p_note_id: noteId,
      p_succeeded: true,
      p_summary: summary,
      p_prompt_tokens: result.promptTokens,
      p_completion_tokens: result.completionTokens,
      p_latency_ms: result.latencyMs,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    // A failed call gives the credit back.
    await supabase.rpc("complete_ai_request", { p_usage_id: reservation.usage_id, p_note_id: noteId, p_succeeded: false });
    if (err instanceof AiProviderError || err instanceof SummaryFormatError) {
      console.warn("ai summary failed", { orgId, noteId, reason: err.message });
      return { error: "The AI service could not summarize this note. No credit was used." };
    }
    console.error("ai summary error", { orgId, noteId, error: (err as Error).message });
    return { error: "Something went wrong. No credit was used." };
  }

  revalidatePath(`/orgs/${orgId}/notes/${noteId}`);
  return { message: `Summary ready. ${reservation.used} of ${reservation.monthly_limit} AI requests used this month.` };
}

// ----- billing --------------------------------------------------------------------------------

async function stripeCustomerFor(orgId: string, email: string | undefined): Promise<string> {
  const { supabase } = await requireMembership(orgId, ["owner", "admin"]);
  const { data: existing } = await supabase.from("billing_customers").select("stripe_customer_id").eq("org_id", orgId).maybeSingle();
  if (existing) return existing.stripe_customer_id;

  const customer = await stripeClient().customers.create(
    { email, metadata: { org_id: orgId } },
    { idempotencyKey: `org-customer-${orgId}` },
  );
  // Service role: authenticated users cannot write billing tables. The org id comes from a
  // membership check above, never from the form.
  const admin = createSupabaseAdminClient();
  await admin.from("billing_customers").upsert({ org_id: orgId, stripe_customer_id: customer.id }, { onConflict: "org_id", ignoreDuplicates: true });
  const { data } = await admin.from("billing_customers").select("stripe_customer_id").eq("org_id", orgId).single();
  return data?.stripe_customer_id ?? customer.id;
}

export async function startCheckout(orgId: string) {
  const { supabase, user } = await requireMembership(orgId, ["owner", "admin"]);
  const env = serverEnv();
  const { data: status } = await supabase.rpc("org_billing_status", { p_org: orgId }).single<{ plan_id: string }>();
  if (status?.plan_id === "pro") redirect(`/orgs/${orgId}/billing`);

  const customer = await stripeCustomerFor(orgId, user.email);
  const session = await stripeClient().checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: orgId,
    line_items: [{ price: env.STRIPE_PRICE_PRO, quantity: 1 }],
    subscription_data: { metadata: { org_id: orgId } },
    allow_promotion_codes: true,
    success_url: `${env.SITE_URL}/orgs/${orgId}/billing?checkout=success`,
    cancel_url: `${env.SITE_URL}/orgs/${orgId}/billing?checkout=cancelled`,
  });
  if (!session.url) throw new Error("Stripe did not return a checkout URL");
  redirect(session.url);
}

export async function openBillingPortal(orgId: string) {
  const { supabase } = await requireMembership(orgId, ["owner", "admin"]);
  const env = serverEnv();
  const { data } = await supabase.from("billing_customers").select("stripe_customer_id").eq("org_id", orgId).maybeSingle();
  if (!data) redirect(`/orgs/${orgId}/billing`);
  const portal = await stripeClient().billingPortal.sessions.create({
    customer: data.stripe_customer_id,
    return_url: `${env.SITE_URL}/orgs/${orgId}/billing`,
  });
  redirect(portal.url);
}

// ----- members --------------------------------------------------------------------------------

const inviteInput = z.object({
  email: z.email("Enter a valid e-mail address.").max(254),
  role: z.enum(["member", "admin"]),
});

export async function inviteMember(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = inviteInput.safeParse({ email: formData.get("email"), role: formData.get("role") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { supabase } = await requireMembership(orgId, ["owner", "admin"]);
  const { data, error } = await supabase.rpc("create_invitation", { p_org: orgId, p_email: parsed.data.email, p_role: parsed.data.role });
  if (error) return { error: error.message === "already_member" ? "That person is already a member." : "Could not create the invitation." };
  revalidatePath(`/orgs/${orgId}/members`);
  // This starter shows the link instead of sending e-mail; wire it to your mailer in production.
  return { message: "Invitation created. Send this link to the invitee:", inviteLink: `${serverEnv().SITE_URL}/invite/${data as string}` };
}

export async function revokeInvitation(orgId: string, invitationId: string) {
  const { supabase } = await requireMembership(orgId, ["owner", "admin"]);
  await supabase.from("invitations").delete().eq("id", invitationId).eq("org_id", orgId);
  revalidatePath(`/orgs/${orgId}/members`);
}

export async function removeMember(orgId: string, userId: string) {
  const { supabase } = await requireMembership(orgId, ["owner", "admin"]);
  await supabase.from("memberships").delete().eq("org_id", orgId).eq("user_id", userId);
  revalidatePath(`/orgs/${orgId}/members`);
}

export async function acceptInvitation(token: string, _prev: FormState): Promise<FormState> {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("accept_invitation", { p_token: token });
  if (error) {
    return {
      error:
        error.message === "invitation_email_mismatch"
          ? "This invitation was sent to a different e-mail address."
          : "This invitation is invalid or has expired.",
    };
  }
  redirect(`/orgs/${data as string}`);
}
