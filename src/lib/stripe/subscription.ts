import type Stripe from "stripe";

export type PlanId = "free" | "pro";

export const SUBSCRIPTION_EVENTS = new Set<string>([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

/** Maps a Stripe price to a plan. Only the configured price unlocks Pro; any other price has no plan. */
export function planForPrice(priceId: string | null | undefined, proPriceId: string): PlanId | null {
  if (!priceId) return null;
  return priceId === proPriceId ? "pro" : null;
}

export interface SubscriptionRow {
  subscriptionId: string;
  customerId: string;
  status: Stripe.Subscription.Status;
  priceId: string | null;
  plan: PlanId | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

/**
 * Extracts what the app stores from a subscription object. Since API version 2025-03-31 the
 * billing period lives on the subscription item; older payloads carry it on the subscription.
 * A subscription can have several items (add-ons): the Pro item counts, wherever it stands.
 */
export function subscriptionRow(sub: Stripe.Subscription, proPriceId: string): SubscriptionRow {
  const items = sub.items?.data ?? [];
  const item = items.find((i) => i.price?.id === proPriceId) ?? items[0];
  const priceId = item?.price?.id ?? null;
  const legacy = sub as unknown as { current_period_end?: number | null };
  const periodEnd = item?.current_period_end ?? legacy.current_period_end ?? null;
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  return {
    subscriptionId: sub.id,
    customerId,
    status: sub.status,
    priceId,
    plan: planForPrice(priceId, proPriceId),
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
  };
}
