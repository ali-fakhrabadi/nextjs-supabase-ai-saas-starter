// Calls the real route handler (app/api/stripe/webhook) with payloads signed the way Stripe signs
// them, against the real database.
import { randomUUID } from "node:crypto";

import Stripe from "stripe";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/stripe/webhook/route";
import { serverEnv } from "@/lib/env";
import { stripeClient } from "@/lib/stripe/client";

import { adminClient, createOrg, createUser, sql, type TestUser } from "../helpers/supabase";

const stripe = new Stripe("sk_test_signing_only");
const secret = () => process.env.STRIPE_WEBHOOK_SECRET!;
const proPrice = () => process.env.STRIPE_PRICE_PRO!;

let owner: TestUser;
let orgId: string;
let customerId: string;
const subscriptionId = `sub_wh_${randomUUID().slice(0, 8)}`;

function subscriptionEvent(opts: {
  type?: string;
  status?: string;
  price?: string;
  created?: number;
  customer?: string;
  subscription?: string;
  id?: string;
}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: opts.id ?? `evt_${randomUUID().replaceAll("-", "")}`,
    object: "event",
    type: opts.type ?? "customer.subscription.created",
    created: opts.created ?? now,
    livemode: false,
    data: {
      object: {
        id: opts.subscription ?? subscriptionId,
        object: "subscription",
        customer: opts.customer ?? customerId,
        status: opts.status ?? "active",
        cancel_at_period_end: false,
        metadata: { org_id: orgId },
        items: { object: "list", data: [{ id: "si_1", price: { id: opts.price ?? proPrice() }, current_period_end: now + 30 * 86400 }] },
      },
    },
  };
}

async function deliver(event: object, opts: { secret?: string; timestamp?: number; tamper?: boolean; noSignature?: boolean } = {}) {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: opts.secret ?? secret(), timestamp: opts.timestamp });
  const body = opts.tamper ? payload.replace('"active"', '"trialing"') : payload;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (!opts.noSignature) headers["stripe-signature"] = header;
  const res = await POST(new Request("http://web/api/stripe/webhook", { method: "POST", body, headers }));
  return { status: res.status, json: (await res.json()) as { outcome?: string; error?: string } };
}

async function plan(org = orgId) {
  const { rows } = await sql<{ plan: string }>("select private.org_plan($1) as plan", [org]);
  return rows[0]!.plan;
}

beforeAll(async () => {
  owner = await createUser("webhook");
  orgId = await createOrg(owner, "Webhook Org");
  customerId = `cus_wh_${randomUUID().slice(0, 8)}`;
  const { error } = await adminClient().from("billing_customers").insert({ org_id: orgId, stripe_customer_id: customerId });
  expect(error).toBeNull();
});

describe("signature verification", () => {
  it("rejects a missing signature", async () => {
    expect((await deliver(subscriptionEvent({}), { noSignature: true })).status).toBe(400);
  });

  it("rejects a signature made with another secret", async () => {
    expect((await deliver(subscriptionEvent({}), { secret: "whsec_attacker" })).status).toBe(400);
  });

  it("rejects a body changed after signing", async () => {
    expect((await deliver(subscriptionEvent({}), { tamper: true })).status).toBe(400);
  });

  it("rejects a replay older than the 5 minute tolerance", async () => {
    const old = Math.floor(Date.now() / 1000) - 600;
    expect((await deliver(subscriptionEvent({}), { timestamp: old })).status).toBe(400);
  });

  it("nothing was written by the rejected deliveries", async () => {
    expect(await plan()).toBe("free");
  });
});

describe("subscription sync", () => {
  const t0 = Math.floor(Date.now() / 1000) - 100;

  it("an active Pro subscription upgrades the organization", async () => {
    const res = await deliver(subscriptionEvent({ created: t0 }));
    expect(res).toEqual({ status: 200, json: { received: true, outcome: "applied" } });
    expect(await plan()).toBe("pro");
  });

  it("a redelivered event is applied once", async () => {
    const event = subscriptionEvent({ type: "customer.subscription.updated", created: t0 + 1 });
    expect((await deliver(event)).json.outcome).toBe("applied");
    expect((await deliver(event)).json.outcome).toBe("duplicate");
  });

  it("an older event arriving late does not overwrite newer state", async () => {
    await deliver(subscriptionEvent({ type: "customer.subscription.updated", status: "past_due", created: t0 + 20 }));
    expect(await plan()).toBe("free");
    const late = await deliver(subscriptionEvent({ type: "customer.subscription.updated", status: "active", created: t0 + 10 }));
    expect(late.json.outcome).toBe("stale");
    expect(await plan()).toBe("free");
  });

  it("a newer active event restores Pro, and deletion ends it", async () => {
    await deliver(subscriptionEvent({ type: "customer.subscription.updated", status: "active", created: t0 + 30 }));
    expect(await plan()).toBe("pro");
    await deliver(subscriptionEvent({ type: "customer.subscription.deleted", status: "canceled", created: t0 + 40 }));
    expect(await plan()).toBe("free");
  });

  it("a subscription id cannot be moved to another organization", async () => {
    const other = await createOrg(owner, "Other Org");
    const otherCustomer = `cus_wh_${randomUUID().slice(0, 8)}`;
    await adminClient().from("billing_customers").insert({ org_id: other, stripe_customer_id: otherCustomer });
    const res = await deliver(subscriptionEvent({ customer: otherCustomer, created: t0 + 45 }));
    expect(res.json.outcome).toBe("stale");
    const { rows } = await sql<{ org_id: string }>("select org_id from public.subscriptions where id = $1", [subscriptionId]);
    expect(rows[0]!.org_id).toBe(orgId);
  });

  it("ignores subscriptions of unknown customers and unknown prices", async () => {
    const unknownCustomer = await deliver(subscriptionEvent({ customer: "cus_nobody", subscription: `sub_other_${randomUUID().slice(0, 8)}`, created: t0 + 50 }));
    expect(unknownCustomer.json.outcome).toBe("unknown_customer");
    const unknownPrice = await deliver(subscriptionEvent({ price: "price_cheap", subscription: `sub_cheap_${randomUUID().slice(0, 8)}`, created: t0 + 50 }));
    expect(unknownPrice.json.outcome).toBe("unknown_price");
    expect(await plan()).toBe("free");
  });

  it("an event skipped for an unknown customer or price applies when it is resent after the fix", async () => {
    const org = await createOrg(owner, "Late Customer Org");
    const customer = `cus_wh_${randomUUID().slice(0, 8)}`;
    const event = subscriptionEvent({ customer, subscription: `sub_late_${randomUUID().slice(0, 8)}`, created: t0 });
    expect((await deliver(event)).json.outcome).toBe("unknown_customer");
    expect((await deliver(event)).json.outcome).toBe("unknown_customer");
    await adminClient().from("billing_customers").insert({ org_id: org, stripe_customer_id: customer });

    expect((await deliver(event)).json.outcome).toBe("applied");
    expect((await deliver(event)).json.outcome).toBe("duplicate");
    const { rows } = await sql<{ plan: string }>("select private.org_plan($1) as plan", [org]);
    expect(rows[0]!.plan).toBe("pro");
  });

  it("two events of the same second end in the state Stripe reports, whatever the order", async () => {
    const id = `sub_tie_${randomUUID().slice(0, 8)}`;
    const active = subscriptionEvent({ type: "customer.subscription.updated", subscription: id, status: "active", created: t0 + 60 });
    const canceled = subscriptionEvent({ type: "customer.subscription.deleted", subscription: id, status: "canceled", created: t0 + 60 });
    const retrieve = vi.spyOn(stripeClient().subscriptions, "retrieve");

    // The cancellation arrives first. While Stripe cannot be asked, nothing is recorded.
    expect((await deliver(canceled)).json.outcome).toBe("applied");
    retrieve.mockRejectedValueOnce(new Error("stripe down"));
    expect((await deliver(active)).status).toBe(500);

    retrieve.mockResolvedValueOnce(canceled.data.object as unknown as Awaited<ReturnType<typeof retrieve>>);
    expect((await deliver(active)).json.outcome).toBe("applied");
    expect((await deliver(active)).json.outcome).toBe("duplicate");
    expect(retrieve).toHaveBeenCalledTimes(2);
    retrieve.mockRestore();
    const { rows } = await sql<{ status: string }>("select status from public.subscriptions where id = $1", [id]);
    expect(rows[0]!.status).toBe("canceled");
  });

  describe("a subscription at another price", () => {
    async function proOrg(name: string) {
      const org = await createOrg(owner, name);
      const customer = `cus_wh_${randomUUID().slice(0, 8)}`;
      await adminClient().from("billing_customers").insert({ org_id: org, stripe_customer_id: customer });
      const subscription = `sub_price_${randomUUID().slice(0, 8)}`;
      expect((await deliver(subscriptionEvent({ customer, subscription, created: t0 }))).json.outcome).toBe("applied");
      expect(await plan(org)).toBe("pro");
      const update = (opts: Parameters<typeof subscriptionEvent>[0]) =>
        subscriptionEvent({ type: "customer.subscription.updated", customer, subscription, ...opts });
      return { org, customer, update };
    }

    /** Runs the app with another STRIPE_PRICE_PRO. serverEnv() caches one object, so change that. */
    async function sellingAt(price: string, run: () => Promise<void>) {
      const env = serverEnv();
      const before = env.STRIPE_PRICE_PRO;
      env.STRIPE_PRICE_PRO = price;
      try {
        await run();
      } finally {
        env.STRIPE_PRICE_PRO = before;
      }
    }

    it("switching away from Pro ends Pro, and switching back restores it", async () => {
      const { org, update } = await proOrg("Switching Org");
      expect((await deliver(update({ price: "price_cheap", created: t0 + 1 }))).json.outcome).toBe("unknown_price");
      expect(await plan(org)).toBe("free");
      expect((await deliver(update({ price: "price_cheap", status: "past_due", created: t0 + 2 }))).json.outcome).toBe("unknown_price");
      const { rows } = await sql<{ status: string; price_id: string }>("select status, price_id from public.subscriptions where org_id = $1", [org]);
      expect(rows).toEqual([{ status: "past_due", price_id: "price_cheap" }]);
      expect((await deliver(update({ created: t0 + 3 }))).json.outcome).toBe("applied");
      expect(await plan(org)).toBe("pro");
    });

    it("an older Pro event arriving after the switch does not bring Pro back", async () => {
      const { org, update } = await proOrg("Late Event Org");
      await deliver(update({ price: "price_cheap", created: t0 + 10 }));
      expect((await deliver(update({ created: t0 + 5 }))).json.outcome).toBe("stale");
      expect(await plan(org)).toBe("free");
    });

    it("the skipped event applies when it is resent after the price was configured", async () => {
      const { org, update } = await proOrg("New Price Org");
      const event = update({ price: "price_new", created: t0 + 1 });
      expect((await deliver(event)).json.outcome).toBe("unknown_price");

      const retrieve = vi.spyOn(stripeClient().subscriptions, "retrieve");
      retrieve.mockResolvedValue(event.data.object as unknown as Awaited<ReturnType<typeof retrieve>>);
      // Still not configured: the event stays open.
      expect((await deliver(event)).json.outcome).toBe("unknown_price");
      expect(await plan(org)).toBe("free");
      await sellingAt("price_new", async () => {
        expect((await deliver(event)).json.outcome).toBe("applied");
        expect((await deliver(event)).json.outcome).toBe("duplicate");
      });
      retrieve.mockRestore();
      expect(await plan(org)).toBe("pro");
    });

    it("a customer keeps Pro at the old price when the app starts selling a new one", async () => {
      const { org, update } = await proOrg("Old Price Org");
      await sellingAt("price_new", async () => {
        expect((await deliver(update({ price: proPrice(), created: t0 + 1 }))).json.outcome).toBe("applied");
        expect(await plan(org)).toBe("pro");
        expect((await deliver(update({ type: "customer.subscription.deleted", price: proPrice(), status: "canceled", created: t0 + 2 }))).json.outcome).toBe("applied");
        expect(await plan(org)).toBe("free");
      });
    });

    it("a second subscription without a plan does not hide Pro", async () => {
      const { org, customer } = await proOrg("Two Subscriptions Org");
      const other = subscriptionEvent({ customer, subscription: `sub_extra_${randomUUID().slice(0, 8)}`, price: "price_support", created: t0 + 5 });
      expect((await deliver(other)).json.outcome).toBe("unknown_price");
      expect(await plan(org)).toBe("pro");
    });
  });

  it("records other event types once and changes nothing", async () => {
    const event = { id: `evt_${randomUUID().slice(0, 12)}`, object: "event", type: "invoice.paid", created: t0, data: { object: { id: "in_1", object: "invoice" } } };
    expect((await deliver(event)).json.outcome).toBe("ignored_event_type");
    expect((await deliver(event)).json.outcome).toBe("duplicate");
  });

  it("rejects bodies over 512 KiB before verifying them", async () => {
    const big = "x".repeat(600 * 1024);
    const res = await POST(new Request("http://web/api/stripe/webhook", { method: "POST", body: big, headers: { "stripe-signature": "t=1,v1=00" } }));
    expect(res.status).toBe(413);
  });
});
