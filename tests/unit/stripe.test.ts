import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { planForPrice, subscriptionRow } from "@/lib/stripe/subscription";
import { handleStripeEvent, verifyStripeEvent, WebhookSignatureError, type WebhookStore } from "@/lib/stripe/webhook";

const PRO = "price_pro";
const stripe = new Stripe("sk_test_unit");

function sub(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    cancel_at_period_end: false,
    items: { data: [{ price: { id: PRO }, current_period_end: 1_900_000_000 }] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

function event(type: string, object: unknown, id = "evt_1"): Stripe.Event {
  return { id, type, created: 1_800_000_000, data: { object } } as unknown as Stripe.Event;
}

function store(overrides: Partial<WebhookStore> = {}): WebhookStore {
  return {
    orgIdForCustomer: vi.fn(async () => "org-1"),
    applySubscription: vi.fn(async () => "applied" as const),
    recordEvent: vi.fn(async () => true),
    ...overrides,
  };
}

const noFetch = async (): Promise<Stripe.Subscription> => {
  throw new Error("must not ask Stripe");
};

describe("planForPrice", () => {
  it("maps only the configured price to Pro", () => {
    expect(planForPrice(PRO, PRO)).toBe("pro");
    expect(planForPrice("price_other", PRO)).toBeNull();
    expect(planForPrice(null, PRO)).toBeNull();
    expect(planForPrice(undefined, PRO)).toBeNull();
  });
});

describe("subscriptionRow", () => {
  it("reads the period end from the subscription item (API 2025-03-31 and later)", () => {
    const row = subscriptionRow(sub(), PRO);
    expect(row).toEqual({
      subscriptionId: "sub_1",
      customerId: "cus_1",
      status: "active",
      priceId: PRO,
      plan: "pro",
      currentPeriodEnd: new Date(1_900_000_000 * 1000).toISOString(),
      cancelAtPeriodEnd: false,
    });
  });

  it("falls back to the legacy subscription-level period end and expanded customers", () => {
    const row = subscriptionRow(
      sub({ customer: { id: "cus_x" }, current_period_end: 1_700_000_000, items: { data: [{ price: { id: "p" } }] }, cancel_at_period_end: true }),
      PRO,
    );
    expect(row.customerId).toBe("cus_x");
    expect(row.currentPeriodEnd).toBe(new Date(1_700_000_000 * 1000).toISOString());
    expect(row.plan).toBeNull();
    expect(row.cancelAtPeriodEnd).toBe(true);
  });

  it("finds the Pro item behind an add-on", () => {
    const items = { data: [{ price: { id: "price_addon" }, current_period_end: 1 }, { price: { id: PRO }, current_period_end: 1_900_000_000 }] };
    expect(subscriptionRow(sub({ items }), PRO)).toMatchObject({ plan: "pro", priceId: PRO, currentPeriodEnd: new Date(1_900_000_000 * 1000).toISOString() });
  });

  it("handles a subscription without items", () => {
    const row = subscriptionRow(sub({ items: { data: [] } }), PRO);
    expect(row.priceId).toBeNull();
    expect(row.currentPeriodEnd).toBeNull();
  });
});

describe("verifyStripeEvent", () => {
  const secret = "whsec_unit";
  const payload = JSON.stringify({ id: "evt_sig", object: "event", type: "invoice.paid", data: { object: {} } });

  it("accepts a valid signature", () => {
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect(verifyStripeEvent(stripe, payload, header, secret).id).toBe("evt_sig");
  });

  it.each([
    ["missing header", null],
    ["garbage header", "t=1,v1=abc"],
  ])("rejects a %s", (_name, header) => {
    expect(() => verifyStripeEvent(stripe, payload, header, secret)).toThrow(WebhookSignatureError);
  });

  it("rejects the wrong secret and stale timestamps", () => {
    const wrong = stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_other" });
    expect(() => verifyStripeEvent(stripe, payload, wrong, secret)).toThrow(WebhookSignatureError);
    const old = stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp: Math.floor(Date.now() / 1000) - 301 });
    expect(() => verifyStripeEvent(stripe, payload, old, secret)).toThrow(WebhookSignatureError);
  });
});

describe("handleStripeEvent", () => {
  it("applies subscription events for known customers", async () => {
    const s = store();
    await expect(handleStripeEvent(event("customer.subscription.updated", sub()), s, PRO, noFetch)).resolves.toBe("applied");
    expect(s.applySubscription).toHaveBeenCalledWith(expect.objectContaining({ id: "evt_1" }), expect.objectContaining({ plan: "pro" }), "org-1");
  });

  it("passes through duplicate and stale results from the store", async () => {
    await expect(handleStripeEvent(event("customer.subscription.updated", sub()), store({ applySubscription: vi.fn(async () => "stale" as const) }), PRO, noFetch)).resolves.toBe("stale");
  });

  it("never applies an event for an unknown customer", async () => {
    const s = store({ orgIdForCustomer: vi.fn(async () => null) });
    await expect(handleStripeEvent(event("customer.subscription.created", sub()), s, PRO, noFetch)).resolves.toBe("unknown_customer");
    expect(s.applySubscription).not.toHaveBeenCalled();
    expect(s.recordEvent).toHaveBeenCalledWith(expect.anything(), "unknown_customer");
  });

  it("stores a subscription at an unknown price without a plan", async () => {
    const s = store({ applySubscription: vi.fn(async () => "unknown_price" as const) });
    await expect(handleStripeEvent(event("customer.subscription.updated", sub({ items: { data: [{ price: { id: "price_x" } }] } })), s, PRO, noFetch)).resolves.toBe("unknown_price");
    expect(s.applySubscription).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ plan: null, priceId: "price_x" }), "org-1");
  });

  it("records other event types and reports redeliveries", async () => {
    const s = store();
    await expect(handleStripeEvent(event("invoice.paid", {}), s, PRO, noFetch)).resolves.toBe("ignored_event_type");
    const seen = store({ recordEvent: vi.fn(async () => false) });
    await expect(handleStripeEvent(event("invoice.paid", {}), seen, PRO, noFetch)).resolves.toBe("duplicate");
    await expect(handleStripeEvent(event("customer.subscription.created", sub()), store({ orgIdForCustomer: vi.fn(async () => null), recordEvent: vi.fn(async () => false) }), PRO, noFetch)).resolves.toBe("duplicate");
  });

  it("propagates store failures so Stripe retries", async () => {
    const s = store({ orgIdForCustomer: vi.fn(async () => Promise.reject(new Error("db down"))) });
    await expect(handleStripeEvent(event("customer.subscription.created", sub()), s, PRO, noFetch)).rejects.toThrow("db down");
  });

  describe("two events in the same second", () => {
    const updated = event("customer.subscription.updated", sub());
    const tie = () => vi.fn<WebhookStore["applySubscription"]>(async (_event, _row, _org, options) => (options?.authoritative ? "applied" : "same_time"));

    it("applies the current state from Stripe, not the state in the event", async () => {
      const applySubscription = tie();
      const fetchCurrent = vi.fn(async (_id: string) => sub({ status: "canceled" }));
      await expect(handleStripeEvent(updated, store({ applySubscription }), PRO, fetchCurrent)).resolves.toBe("applied");
      expect(fetchCurrent).toHaveBeenCalledExactlyOnceWith("sub_1");
      expect(applySubscription).toHaveBeenLastCalledWith(updated, expect.objectContaining({ status: "canceled" }), "org-1", { authoritative: true });
    });

    it("fails, so Stripe retries, when the current state is unavailable or not usable", async () => {
      const stuck = vi.fn(async () => "same_time" as const);
      await expect(handleStripeEvent(updated, store({ applySubscription: tie() }), PRO, async () => Promise.reject(new Error("stripe down")))).rejects.toThrow("stripe down");
      await expect(handleStripeEvent(updated, store({ applySubscription: tie() }), PRO, async () => sub({ customer: "cus_other" }))).rejects.toThrow("different subscription");
      await expect(handleStripeEvent(updated, store({ applySubscription: stuck }), PRO, async () => sub())).rejects.toThrow("could not be settled");
    });

    it("stores no plan when the subscription moved to another price", async () => {
      const applySubscription = vi.fn<WebhookStore["applySubscription"]>(async (_event, _row, _org, options) => (options?.authoritative ? "unknown_price" : "same_time"));
      const other = async () => sub({ items: { data: [{ price: { id: "price_x" } }] } });
      await expect(handleStripeEvent(updated, store({ applySubscription }), PRO, other)).resolves.toBe("unknown_price");
      expect(applySubscription).toHaveBeenLastCalledWith(updated, expect.objectContaining({ plan: null }), "org-1", { authoritative: true });
    });
  });
});
