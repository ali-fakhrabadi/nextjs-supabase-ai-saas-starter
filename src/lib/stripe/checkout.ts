import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

/** Subscription states that still bill, or will bill again, so a second one must not be sold. */
export const LIVE_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "unpaid", "paused"] as const;

const isLive = (status: string) => (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);

/**
 * The organization's Stripe customer, created on first use. The customer id must be stored before
 * anyone pays: the webhook finds the organization through it. Any storage error therefore stops
 * the checkout. `admin` is a service-role client, so the caller must have checked the membership.
 */
export async function ensureStripeCustomer(
  admin: SupabaseClient,
  stripe: Pick<Stripe, "customers">,
  orgId: string,
  email: string | undefined,
): Promise<string> {
  const stored = async () => {
    const { data, error } = await admin.from("billing_customers").select("stripe_customer_id").eq("org_id", orgId).maybeSingle();
    if (error) throw new Error(`billing_customers lookup failed: ${error.message}`);
    return (data?.stripe_customer_id as string | undefined) ?? null;
  };

  const existing = await stored();
  if (existing) return existing;

  const customer = await stripe.customers.create({ email, metadata: { org_id: orgId } }, { idempotencyKey: `org-customer-${orgId}` });
  const { error } = await admin
    .from("billing_customers")
    .upsert({ org_id: orgId, stripe_customer_id: customer.id }, { onConflict: "org_id", ignoreDuplicates: true });
  if (error) throw new Error(`billing_customers insert failed: ${error.message}`);

  // Read it back: a parallel request may have stored its customer first.
  const saved = await stored();
  if (!saved) throw new Error("billing_customers row is missing after insert");
  return saved;
}

/**
 * Starts a Checkout Session for the Pro plan, or returns null when the customer already has a
 * live Pro subscription. Older open sessions are expired first, so a forgotten browser tab cannot
 * buy a second one. The subscriptions come from Stripe because the webhook may still be on its way.
 */
export async function createProCheckout(
  stripe: Pick<Stripe, "checkout" | "subscriptions">,
  input: { customerId: string; orgId: string; priceId: string; siteUrl: string },
): Promise<string | null> {
  const { customerId, orgId, priceId, siteUrl } = input;

  const open = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 100 });
  for (const session of open.data) {
    if (session.mode === "subscription") await stripe.checkout.sessions.expire(session.id);
  }

  const subscriptions = await stripe.subscriptions.list({ customer: customerId, price: priceId, status: "all", limit: 100 });
  const live = subscriptions.data.some((s) => isLive(s.status) && s.items.data.some((item) => item.price.id === priceId));
  if (live) return null;

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    client_reference_id: orgId,
    line_items: [{ price: priceId, quantity: 1 }],
    subscription_data: { metadata: { org_id: orgId } },
    allow_promotion_codes: true,
    success_url: `${siteUrl}/orgs/${orgId}/billing?checkout=success`,
    cancel_url: `${siteUrl}/orgs/${orgId}/billing?checkout=cancelled`,
  });
  if (!session.url) throw new Error("Stripe did not return a checkout URL");
  return session.url;
}
