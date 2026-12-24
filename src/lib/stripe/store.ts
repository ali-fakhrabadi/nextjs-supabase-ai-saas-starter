import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import type { SubscriptionRow } from "./subscription";
import type { WebhookStore } from "./webhook";

/** WebhookStore backed by Postgres through the service-role client. */
export function supabaseWebhookStore(admin: SupabaseClient): WebhookStore {
  return {
    async orgIdForCustomer(customerId) {
      const { data, error } = await admin
        .from("billing_customers")
        .select("org_id")
        .eq("stripe_customer_id", customerId)
        .maybeSingle();
      if (error) throw new Error(`billing_customers lookup failed: ${error.message}`);
      return data?.org_id ?? null;
    },

    async applySubscription(event: Stripe.Event, row: SubscriptionRow, orgId: string, options) {
      const { data, error } = await admin.rpc("apply_subscription_event", {
        p_event_id: event.id,
        p_event_type: event.type,
        p_event_created_at: new Date(event.created * 1000).toISOString(),
        p_subscription_id: row.subscriptionId,
        p_org_id: orgId,
        p_status: row.status,
        p_plan_id: row.plan,
        p_price_id: row.priceId,
        p_current_period_end: row.currentPeriodEnd,
        p_cancel_at_period_end: row.cancelAtPeriodEnd,
        p_authoritative: options?.authoritative ?? false,
      });
      if (error) throw new Error(`apply_subscription_event failed: ${error.message}`);
      return data as "applied" | "duplicate" | "stale" | "same_time" | "unknown_price";
    },

    async recordEvent(event, outcome) {
      const { data, error } = await admin.rpc("record_stripe_event", {
        p_event_id: event.id,
        p_event_type: event.type,
        p_outcome: outcome,
      });
      if (error) throw new Error(`record_stripe_event failed: ${error.message}`);
      return data === true;
    },
  };
}
