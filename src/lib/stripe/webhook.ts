import type Stripe from "stripe";

import { SUBSCRIPTION_EVENTS, subscriptionRow, type SubscriptionRow } from "./subscription";

export type WebhookOutcome =
  | "applied"
  | "duplicate"
  | "stale"
  | "ignored_event_type"
  | "unknown_customer"
  | "unknown_price";

/** Storage the webhook needs. The production implementation calls Postgres functions. */
export interface WebhookStore {
  orgIdForCustomer(customerId: string): Promise<string | null>;
  applySubscription(event: Stripe.Event, row: SubscriptionRow, orgId: string): Promise<"applied" | "duplicate" | "stale">;
  recordEvent(event: Stripe.Event, outcome: WebhookOutcome): Promise<boolean>;
}

export class WebhookSignatureError extends Error {}

/**
 * Verifies the Stripe-Signature header over the raw body (HMAC-SHA256, 5 minute tolerance)
 * and returns the parsed event. Any failure becomes a WebhookSignatureError.
 */
export function verifyStripeEvent(
  stripe: Pick<Stripe, "webhooks">,
  rawBody: string,
  signature: string | null,
  secret: string,
): Stripe.Event {
  if (!signature) throw new WebhookSignatureError("missing Stripe-Signature header");
  try {
    return stripe.webhooks.constructEvent(rawBody, signature, secret, 300);
  } catch (err) {
    throw new WebhookSignatureError(err instanceof Error ? err.message : "invalid signature");
  }
}

/**
 * Applies one verified event. Subscription events are the single source of truth for the plan;
 * the organization is found through the customer the app created, never through client input.
 */
export async function handleStripeEvent(
  event: Stripe.Event,
  store: WebhookStore,
  proPriceId: string,
): Promise<WebhookOutcome> {
  if (!SUBSCRIPTION_EVENTS.has(event.type)) {
    const fresh = await store.recordEvent(event, "ignored_event_type");
    return fresh ? "ignored_event_type" : "duplicate";
  }

  const row = subscriptionRow(event.data.object as Stripe.Subscription, proPriceId);
  const orgId = await store.orgIdForCustomer(row.customerId);
  if (!orgId) {
    const fresh = await store.recordEvent(event, "unknown_customer");
    return fresh ? "unknown_customer" : "duplicate";
  }
  if (!row.plan) {
    const fresh = await store.recordEvent(event, "unknown_price");
    return fresh ? "unknown_price" : "duplicate";
  }
  return store.applySubscription(event, row, orgId);
}
