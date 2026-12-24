import { NextResponse } from "next/server";

import { serverEnv } from "@/lib/env";
import { stripeClient } from "@/lib/stripe/client";
import { supabaseWebhookStore } from "@/lib/stripe/store";
import { handleStripeEvent, verifyStripeEvent, WebhookSignatureError } from "@/lib/stripe/webhook";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 512 * 1024;

export async function POST(request: Request) {
  const env = serverEnv();
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload too large" }, { status: 413 });
  }
  // The signature covers the exact bytes Stripe sent, so read the raw body before any parsing.
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload too large" }, { status: 413 });
  }

  let event;
  try {
    event = verifyStripeEvent(stripeClient(), rawBody, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    if (err instanceof WebhookSignatureError) {
      return NextResponse.json({ error: "invalid signature" }, { status: 400 });
    }
    throw err;
  }

  try {
    const outcome = await handleStripeEvent(event, supabaseWebhookStore(createSupabaseAdminClient()), env.STRIPE_PRICE_PRO, (id) =>
      stripeClient().subscriptions.retrieve(id),
    );
    if (outcome === "unknown_customer" || outcome === "unknown_price") {
      // Someone may have paid without getting the plan: fix the cause, then resend the event.
      console.warn("stripe event not applied", { id: event.id, type: event.type, outcome });
    }
    return NextResponse.json({ received: true, outcome });
  } catch (err) {
    // A 500 makes Stripe retry with backoff; the event is not marked as processed.
    console.error("stripe webhook failed", { id: event.id, type: event.type, error: (err as Error).message });
    return NextResponse.json({ error: "processing failed" }, { status: 500 });
  }
}
