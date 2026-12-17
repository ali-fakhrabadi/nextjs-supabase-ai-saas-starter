#!/usr/bin/env node
// Measures the Stripe webhook endpoint end to end (signature check, customer lookup, Postgres
// write) with signed subscription.updated events sent one after another.
//
//   docker compose --profile tools run --rm toolbox node scripts/bench-webhook.mjs --events 300
//
// Needs APP_URL, DATABASE_URL, STRIPE_WEBHOOK_SECRET and STRIPE_PRICE_PRO (set in the toolbox).
// Creates one throwaway organization owner and removes it afterwards.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import pg from "pg";
import Stripe from "stripe";

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const events = Number(opt("--events", "300"));
const warmup = Number(opt("--warmup", "20"));
const out = opt("--out", "");
const appUrl = process.env.APP_URL ?? "http://web:3000";

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const userId = randomUUID();
const orgId = randomUUID();
const customer = `cus_bench_${randomUUID().slice(0, 8)}`;
await db.query("insert into auth.users (id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')", [userId, `bench-${userId.slice(0, 8)}@example.com`]);
await db.query("insert into public.organizations (id, name, created_by) values ($1, 'Bench Org', $2)", [orgId, userId]);
await db.query("insert into public.billing_customers (org_id, stripe_customer_id) values ($1, $2)", [orgId, customer]);

const signer = new Stripe("sk_test_bench");
const subscription = `sub_bench_${randomUUID().slice(0, 8)}`;
const base = Math.floor(Date.now() / 1000);

async function send(i) {
  const payload = JSON.stringify({
    id: `evt_bench_${randomUUID().replaceAll("-", "")}`,
    object: "event",
    type: "customer.subscription.updated",
    created: base + i,
    data: {
      object: {
        id: subscription,
        object: "subscription",
        customer,
        status: i % 2 ? "active" : "trialing",
        cancel_at_period_end: false,
        items: { data: [{ price: { id: process.env.STRIPE_PRICE_PRO }, current_period_end: base + 86400 * 30 }] },
      },
    },
  });
  const signature = signer.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  const started = performance.now();
  const res = await fetch(`${appUrl}/api/stripe/webhook`, { method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature } });
  const body = await res.json();
  return { ms: performance.now() - started, ok: res.status === 200 && body.outcome === "applied" };
}

for (let i = 0; i < warmup; i++) await send(i);
const samples = [];
let failures = 0;
for (let i = 0; i < events; i++) {
  const r = await send(warmup + i);
  samples.push(r.ms);
  if (!r.ok) failures++;
}

await db.query("delete from public.organizations where id = $1", [orgId]);
await db.query("delete from auth.users where id = $1", [userId]);
await db.end();

samples.sort((a, b) => a - b);
const pct = (p) => samples[Math.min(samples.length - 1, Math.ceil((p / 100) * samples.length) - 1)];
const result = {
  measured_at: new Date().toISOString(),
  events,
  warmup,
  failures,
  p50_ms: +pct(50).toFixed(1),
  p95_ms: +pct(95).toFixed(1),
  p99_ms: +pct(99).toFixed(1),
  max_ms: +samples[samples.length - 1].toFixed(1),
};
console.log(JSON.stringify(result, null, 2));
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
