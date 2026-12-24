import { randomUUID } from "node:crypto";

import { expect, type Page } from "@playwright/test";
import pg from "pg";
import Stripe from "stripe";

export const PASSWORD = `E2e-${randomUUID()}`;

export function uniqueEmail(prefix: string) {
  return `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
}

export async function signUp(page: Page, email: string) {
  await page.goto("/signup");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page).toHaveURL(/\/orgs\/new$/);
}

export async function createOrganization(page: Page, name: string): Promise<string> {
  await page.getByLabel("Organization name").fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}$/);
  return page.url().split("/orgs/")[1]!;
}

/** The Stripe customer the app created for an organization (what Stripe itself would know). */
async function customerFor(orgId: string): Promise<string> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>("select stripe_customer_id as id from public.billing_customers where org_id = $1", [orgId]);
    if (!rows[0]) throw new Error("no billing customer for org");
    return rows[0].id;
  } finally {
    await client.end();
  }
}

async function sendWebhook(baseUrl: string, event: object) {
  const payload = JSON.stringify(event);
  const signature = new Stripe("sk_test_e2e").webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! });
  const res = await fetch(`${baseUrl}/api/stripe/webhook`, { method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature } });
  if (!res.ok) throw new Error(`webhook returned ${res.status}`);
}

/**
 * Plays Stripe's part of Checkout: when the app redirects to checkout.stripe.com, deliver the
 * signed events Stripe sends after a successful payment, then return to the success URL.
 */
export async function simulateStripeCheckout(page: Page, orgId: string, baseUrl: string) {
  await page.route(/^https:\/\/checkout\.stripe\.com\//, async (route) => {
    const customer = await customerFor(orgId);
    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id: `sub_e2e_${randomUUID().slice(0, 8)}`,
      object: "subscription",
      customer,
      status: "active",
      cancel_at_period_end: false,
      metadata: { org_id: orgId },
      items: { object: "list", data: [{ id: "si_e2e", price: { id: process.env.STRIPE_PRICE_PRO }, current_period_end: now + 30 * 86400 }] },
    };
    await sendWebhook(baseUrl, {
      id: `evt_${randomUUID().slice(0, 12)}`,
      object: "event",
      type: "checkout.session.completed",
      created: now,
      data: { object: { id: "cs_test_e2e", object: "checkout.session", customer, client_reference_id: orgId, subscription: subscription.id } },
    });
    await sendWebhook(baseUrl, { id: `evt_${randomUUID().slice(0, 12)}`, object: "event", type: "customer.subscription.created", created: now, data: { object: subscription } });
    await route.fulfill({ status: 302, headers: { location: `${baseUrl}/orgs/${orgId}/billing?checkout=success` } });
  });
}

/** The link in the newest e-mail to an address, read from the fake mailbox (docker/fake-smtp). */
export async function emailLink(to: string, path = "/auth/confirm"): Promise<string> {
  let link = "";
  await expect
    .poll(
      async () => {
        const res = await fetch(`${process.env.FAKE_SMTP_URL}/messages?to=${encodeURIComponent(to)}`);
        const messages = (await res.json()) as { source: string }[];
        // Undo quoted-printable line breaks and "=3D", then HTML-escaped ampersands.
        const body = (messages.at(-1)?.source ?? "").replace(/=\r\n/g, "").replace(/=3D/gi, "=").replaceAll("&amp;", "&");
        link = /https?:\/\/[^\s"<>]+/.exec(body)?.[0] ?? "";
        return link;
      },
      { message: `an e-mail with a link to ${path}` },
    )
    .toContain(path);
  return link;
}
