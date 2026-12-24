import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

const url = () => process.env.SUPABASE_URL!;
const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

export function adminClient(): SupabaseClient {
  return createClient(url(), process.env.SUPABASE_SERVICE_ROLE_KEY!, noSession);
}

export function anonClient(): SupabaseClient {
  return createClient(url(), process.env.SUPABASE_ANON_KEY!, noSession);
}

export interface TestUser {
  id: string;
  email: string;
  client: SupabaseClient;
}

export const TEST_PASSWORD = `Pw-${randomUUID()}`;

/** Creates a confirmed user through the GoTrue admin API and returns a client signed in as them. */
export async function createUser(prefix: string, email?: string): Promise<TestUser> {
  const address = email ?? `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
  const { data, error } = await adminClient().auth.admin.createUser({ email: address, password: TEST_PASSWORD, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser failed: ${error?.message}`);
  const client = anonClient();
  const signIn = await client.auth.signInWithPassword({ email: address, password: TEST_PASSWORD });
  if (signIn.error) throw new Error(`signIn failed: ${signIn.error.message}`);
  return { id: data.user.id, email: address, client };
}

export async function createOrg(user: TestUser, name: string): Promise<string> {
  const { data, error } = await user.client.rpc("create_organization", { p_name: name });
  if (error) throw new Error(`create_organization failed: ${error.message}`);
  return data as string;
}

export async function createNote(user: TestUser, orgId: string, title: string, body = "body"): Promise<string> {
  const { data, error } = await user.client.from("notes").insert({ org_id: orgId, author_id: user.id, title, body }).select("id").single();
  if (error) throw new Error(`insert note failed: ${error.message}`);
  return data.id as string;
}

let eventCounter = 0;

/** Makes an organization Pro the way the webhook does (service role + apply_subscription_event). */
export async function makePro(orgId: string, customerId = `cus_test_${randomUUID().slice(0, 8)}`): Promise<string> {
  const admin = adminClient();
  const bc = await admin.from("billing_customers").upsert({ org_id: orgId, stripe_customer_id: customerId });
  if (bc.error) throw new Error(bc.error.message);
  const { error } = await admin.rpc("apply_subscription_event", {
    p_event_id: `evt_test_${randomUUID()}`,
    p_event_type: "customer.subscription.created",
    p_event_created_at: new Date(Date.now() - 1000 + eventCounter++).toISOString(),
    p_subscription_id: `sub_test_${randomUUID().slice(0, 8)}`,
    p_org_id: orgId,
    p_status: "active",
    p_plan_id: "pro",
    p_price_id: process.env.STRIPE_PRICE_PRO,
    p_current_period_end: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    p_cancel_at_period_end: false,
  });
  if (error) throw new Error(`apply_subscription_event failed: ${error.message}`);
  return customerId;
}

/**
 * Direct SQL as the `postgres` role, for setup that no API allows (for example back-dating rows).
 * With `setup`, both run in one transaction that is rolled back.
 */
export async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values: unknown[] = [], setup?: string) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    if (setup === undefined) return await client.query<T>(text, values);
    // Closing the connection below rolls the transaction back.
    await client.query(`begin; ${setup}`);
    return await client.query<T>(text, values);
  } finally {
    await client.end();
  }
}
