import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { createProCheckout, ensureStripeCustomer } from "@/lib/stripe/checkout";

type Result = { data?: { stripe_customer_id: string } | null; error?: { message: string } | null };

/** Just enough of a Supabase client: queued results for the lookups and one result for the insert. */
function admin(lookups: Result[], insert: Result = {}) {
  const upsert = vi.fn(async (_row: object, _options: object) => ({ error: null, ...insert }));
  const maybeSingle = vi.fn(async () => ({ data: null, error: null, ...lookups.shift() }));
  const client = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }), upsert }) };
  return { client: client as unknown as SupabaseClient, upsert };
}

function customers() {
  const create = vi.fn(async (_params: object, _options: object) => ({ id: "cus_new" }));
  return { stripe: { customers: { create } } as unknown as Pick<Stripe, "customers">, create };
}

describe("ensureStripeCustomer", () => {
  it("returns the stored customer without calling Stripe", async () => {
    const { stripe, create } = customers();
    await expect(ensureStripeCustomer(admin([{ data: { stripe_customer_id: "cus_old" } }]).client, stripe, "org-1", "a@example.com")).resolves.toBe("cus_old");
    expect(create).not.toHaveBeenCalled();
  });

  it("creates the customer once per organization and stores it", async () => {
    const { stripe, create } = customers();
    const db = admin([{}, { data: { stripe_customer_id: "cus_new" } }]);
    await expect(ensureStripeCustomer(db.client, stripe, "org-1", "a@example.com")).resolves.toBe("cus_new");
    expect(create).toHaveBeenCalledWith({ email: "a@example.com", metadata: { org_id: "org-1" } }, { idempotencyKey: "org-customer-org-1" });
    expect(db.upsert).toHaveBeenCalledWith({ org_id: "org-1", stripe_customer_id: "cus_new" }, expect.objectContaining({ ignoreDuplicates: true }));
  });

  it("uses the customer a parallel request stored first", async () => {
    const db = admin([{}, { data: { stripe_customer_id: "cus_first" } }]);
    await expect(ensureStripeCustomer(db.client, customers().stripe, "org-1", undefined)).resolves.toBe("cus_first");
  });

  it.each<[string, Result[], Result]>([
    ["the lookup fails", [{ error: { message: "db down" } }], {}],
    ["the insert fails", [{}], { error: { message: "db down" } }],
    ["reading it back fails", [{}, { error: { message: "db down" } }], {}],
    ["the row is missing afterwards", [{}, {}], {}],
  ])("stops the checkout when %s", async (_name, lookups, insert) => {
    await expect(ensureStripeCustomer(admin(lookups, insert).client, customers().stripe, "org-1", undefined)).rejects.toThrow("billing_customers");
  });
});

describe("createProCheckout", () => {
  const input = { customerId: "cus_1", orgId: "org-1", priceId: "price_pro", siteUrl: "https://app.example.com" };

  function stripe(options: { open?: object[]; subscriptions?: object[]; url?: string | null } = {}) {
    const calls: string[] = [];
    const sessions = {
      list: vi.fn(async () => ({ data: options.open ?? [] })),
      expire: vi.fn(async (id: string) => void calls.push(`expire ${id}`)),
      create: vi.fn(async (_params: object) => {
        calls.push("create");
        return { url: options.url === undefined ? "https://checkout.stripe.com/c/1" : options.url };
      }),
    };
    const list = vi.fn(async () => {
      calls.push("subscriptions");
      return { data: options.subscriptions ?? [] };
    });
    return { client: { checkout: { sessions }, subscriptions: { list } } as unknown as Pick<Stripe, "checkout" | "subscriptions">, sessions, calls };
  }
  const subscription = (status: string, price = "price_pro") => ({ status, items: { data: [{ price: { id: price } }] } });

  it("expires older open sessions before it looks for a subscription and creates a new session", async () => {
    const s = stripe({
      open: [
        { id: "cs_1", mode: "subscription" },
        { id: "cs_2", mode: "payment" },
      ],
    });
    await expect(createProCheckout(s.client, input)).resolves.toBe("https://checkout.stripe.com/c/1");
    expect(s.calls).toEqual(["expire cs_1", "subscriptions", "create"]);
    expect(s.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: "cus_1", client_reference_id: "org-1", success_url: "https://app.example.com/orgs/org-1/billing?checkout=success" }),
    );
  });

  it.each(["active", "trialing", "past_due", "unpaid", "paused"])("sells no second subscription while one is %s", async (status) => {
    const s = stripe({ subscriptions: [subscription(status)] });
    await expect(createProCheckout(s.client, input)).resolves.toBeNull();
    expect(s.sessions.create).not.toHaveBeenCalled();
  });

  it("allows a new one after the old one ended, or next to another product", async () => {
    const s = stripe({ subscriptions: [subscription("canceled"), subscription("incomplete_expired"), subscription("active", "price_other")] });
    await expect(createProCheckout(s.client, input)).resolves.toContain("checkout.stripe.com");
  });

  it("creates nothing when an old session cannot be expired, because it may just have been paid", async () => {
    const s = stripe({ open: [{ id: "cs_1", mode: "subscription" }] });
    s.sessions.expire.mockRejectedValueOnce(new Error("session is complete"));
    await expect(createProCheckout(s.client, input)).rejects.toThrow("session is complete");
    expect(s.sessions.create).not.toHaveBeenCalled();
  });

  it("fails when Stripe returns no URL", async () => {
    await expect(createProCheckout(stripe({ url: null }).client, input)).rejects.toThrow("checkout URL");
  });
});
