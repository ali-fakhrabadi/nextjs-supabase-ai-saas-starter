import "server-only";

import Stripe from "stripe";

import { serverEnv } from "@/lib/env";

let cached: Stripe | undefined;

/** Stripe API client. With STRIPE_API_BASE set (stripe-mock), requests go there instead. */
export function stripeClient(): Stripe {
  if (cached) return cached;
  const env = serverEnv();
  const options: Stripe.StripeConfig = {
    maxNetworkRetries: 2,
    timeout: 20_000,
    appInfo: { name: "nextjs-supabase-ai-saas-starter" },
  };
  if (env.STRIPE_API_BASE) {
    const base = new URL(env.STRIPE_API_BASE);
    options.host = base.hostname;
    options.port = Number(base.port || (base.protocol === "https:" ? 443 : 80));
    options.protocol = base.protocol === "https:" ? "https" : "http";
  }
  cached = new Stripe(env.STRIPE_SECRET_KEY, options);
  return cached;
}
