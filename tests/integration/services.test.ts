// The external services the app talks to in CI: stripe-mock (Stripe API) and the fake
// OpenAI-compatible LLM. These tests check the request shapes the app sends are accepted.
import Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { chatCompletion } from "@/lib/ai/client";
import { buildSummaryMessages, parseSummary } from "@/lib/ai/summarize";

const mockBase = process.env.STRIPE_API_BASE;

describe.skipIf(!mockBase)("Stripe API calls (stripe-mock)", () => {
  const base = new URL(mockBase || "http://localhost");
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { host: base.hostname, port: Number(base.port), protocol: "http" });

  it("creates a customer, a subscription checkout session and a portal session", async () => {
    const customer = await stripe.customers.create({ email: "buyer@example.com", metadata: { org_id: "org-1" } }, { idempotencyKey: `t-${Date.now()}` });
    expect(customer.id).toMatch(/^cus_/);
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customer.id,
      client_reference_id: "org-1",
      line_items: [{ price: process.env.STRIPE_PRICE_PRO!, quantity: 1 }],
      subscription_data: { metadata: { org_id: "org-1" } },
      allow_promotion_codes: true,
      success_url: "http://web:3000/orgs/org-1/billing?checkout=success",
      cancel_url: "http://web:3000/orgs/org-1/billing?checkout=cancelled",
    });
    expect(session.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const portal = await stripe.billingPortal.sessions.create({ customer: customer.id, return_url: "http://web:3000/orgs/org-1/billing" });
    expect(portal.url).toMatch(/^https:\/\//);
  });
});

describe.skipIf(!process.env.FAKE_LLM_URL)("OpenAI-compatible endpoint (fake LLM)", () => {
  it("returns a summary the parser accepts", async () => {
    const result = await chatCompletion(
      { baseUrl: process.env.FAKE_LLM_URL!, apiKey: process.env.FAKE_LLM_KEY ?? "", model: "fake", timeoutMs: 5000, jsonMode: true, extraBody: {} },
      buildSummaryMessages("Standup", "We shipped billing.\n- write the release notes\n- TODO: ping design"),
      { maxTokens: 200, temperature: 0 },
    );
    const summary = parseSummary(result.content);
    expect(summary.summary).toContain("We shipped billing.");
    expect(summary.action_items).toEqual(["write the release notes", "ping design"]);
    expect(result.promptTokens).toBeGreaterThan(0);
  });
});
