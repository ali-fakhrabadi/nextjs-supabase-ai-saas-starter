// Proves that Row Level Security and the grants keep organizations apart. Every request goes
// through the real gateway and PostgREST with a real user session, exactly as an attacker holding
// the public anon key and their own account could send it.
import { createHmac } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { adminClient, anonClient, createNote, createOrg, createUser, makePro, sql, type TestUser } from "../helpers/supabase";

let alice: TestUser; // owner of org A
let bob: TestUser; // owner of org B, outsider to A
let carol: TestUser; // plain member of org A
let orgA: string;
let orgB: string;
let noteA: string;

beforeAll(async () => {
  [alice, bob, carol] = await Promise.all([createUser("alice"), createUser("bob"), createUser("carol")]);
  orgA = await createOrg(alice, "Acme");
  orgB = await createOrg(bob, "Bobco");
  noteA = await createNote(alice, orgA, "Acme secret plan", "launch on Monday");
  await createNote(bob, orgB, "Bobco note");
  await makePro(orgA);
  const { data: token, error } = await alice.client.rpc("create_invitation", { p_org: orgA, p_email: carol.email, p_role: "member" });
  expect(error).toBeNull();
  const accepted = await carol.client.rpc("accept_invitation", { p_token: token });
  expect(accepted.error).toBeNull();
  await alice.client.rpc("reserve_ai_request", { p_org: orgA, p_feature: "note_summary" });
});

describe("cross-tenant reads return nothing", () => {
  it("lists only the caller's own notes", async () => {
    const { data, error } = await bob.client.from("notes").select("id, org_id, title");
    expect(error).toBeNull();
    expect(data!.length).toBe(1);
    expect(data!.every((n) => n.org_id === orgB)).toBe(true);
  });

  it.each([
    ["notes", "org_id"],
    ["organizations", "id"],
    ["memberships", "org_id"],
    ["invitations", "org_id"],
    ["subscriptions", "org_id"],
    ["billing_customers", "org_id"],
    ["ai_usage", "org_id"],
  ])("filtering %s by another org's id returns no rows", async (table, column) => {
    const { data, error } = await bob.client.from(table).select("*").eq(column, orgA);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("fetching a known note id of another org returns no row", async () => {
    const { data } = await bob.client.from("notes").select("*").eq("id", noteA).maybeSingle();
    expect(data).toBeNull();
  });

  it("list_org_members and org_billing_status leak nothing to outsiders", async () => {
    const members = await bob.client.rpc("list_org_members", { p_org: orgA });
    expect(members.data).toEqual([]);
    const status = await bob.client.rpc("org_billing_status", { p_org: orgA });
    expect(status.data).toEqual([]);
  });

  it("the owner does see their own data", async () => {
    const { data } = await alice.client.from("notes").select("id").eq("id", noteA);
    expect(data).toHaveLength(1);
    const members = await alice.client.rpc("list_org_members", { p_org: orgA });
    expect(members.data.map((m: { email: string }) => m.email).sort()).toEqual([alice.email, carol.email].sort());
  });
});

describe("cross-tenant writes are rejected", () => {
  it("cannot insert a note into another org", async () => {
    const { error } = await bob.client.from("notes").insert({ org_id: orgA, author_id: bob.id, title: "planted", body: "x" });
    expect(error?.code).toBe("42501");
  });

  it("cannot insert a note in someone else's name", async () => {
    const { error } = await carol.client.from("notes").insert({ org_id: orgA, author_id: alice.id, title: "forged", body: "x" });
    expect(error?.code).toBe("42501");
  });

  it("cannot update or delete another org's note", async () => {
    const upd = await bob.client.from("notes").update({ title: "pwned" }).eq("id", noteA).select();
    expect(upd.data ?? []).toEqual([]);
    const del = await bob.client.from("notes").delete().eq("id", noteA).select();
    expect(del.data ?? []).toEqual([]);
    const { data } = await alice.client.from("notes").select("title").eq("id", noteA).single();
    expect(data!.title).toBe("Acme secret plan");
  });

  it("cannot move a note to another org (no UPDATE grant on org_id)", async () => {
    const { error } = await alice.client.from("notes").update({ org_id: orgB }).eq("id", noteA);
    expect(error?.code).toBe("42501");
  });

  it("cannot write the AI summary column directly", async () => {
    const { error } = await alice.client.from("notes").update({ summary: { summary: "fake" } }).eq("id", noteA);
    expect(error?.code).toBe("42501");
  });

  it("cannot create organizations or memberships directly", async () => {
    const org = await bob.client.from("organizations").insert({ name: "Direct", created_by: bob.id });
    expect(org.error?.code).toBe("42501");
    const mem = await bob.client.from("memberships").insert({ org_id: orgA, user_id: bob.id, role: "owner" });
    expect(mem.error?.code).toBe("42501");
  });

  it("outsiders cannot invite, reserve AI credits or rename the org", async () => {
    const inv = await bob.client.rpc("create_invitation", { p_org: orgA, p_email: "x@example.com", p_role: "admin" });
    expect(inv.error?.message).toBe("forbidden");
    const ai = await bob.client.rpc("reserve_ai_request", { p_org: orgA, p_feature: "note_summary" });
    expect(ai.error?.message).toBe("forbidden");
    const ren = await bob.client.from("organizations").update({ name: "Owned" }).eq("id", orgA).select();
    expect(ren.data ?? []).toEqual([]);
  });
});

describe("roles inside an organization", () => {
  it("a member cannot invite or promote themselves", async () => {
    const inv = await carol.client.rpc("create_invitation", { p_org: orgA, p_email: "y@example.com", p_role: "member" });
    expect(inv.error?.message).toBe("forbidden");
    const promote = await carol.client.from("memberships").update({ role: "owner" }).eq("org_id", orgA).eq("user_id", carol.id).select();
    expect(promote.data ?? []).toEqual([]);
    const { data } = await alice.client.from("memberships").select("role").eq("org_id", orgA).eq("user_id", carol.id).single();
    expect(data!.role).toBe("member");
  });

  it("a member cannot remove the owner, and the owner cannot be made a second owner", async () => {
    const del = await carol.client.from("memberships").delete().eq("org_id", orgA).eq("user_id", alice.id).select();
    expect(del.data ?? []).toEqual([]);
    const second = await alice.client.from("memberships").update({ role: "owner" }).eq("org_id", orgA).eq("user_id", carol.id);
    expect(second.error?.code).toBe("42501");
  });

  it("a member sees only their own AI usage, the owner sees all", async () => {
    const mine = await carol.client.from("ai_usage").select("user_id").eq("org_id", orgA);
    expect(mine.data).toEqual([]);
    const all = await alice.client.from("ai_usage").select("user_id").eq("org_id", orgA);
    expect(all.data!.length).toBeGreaterThan(0);
  });

  it("a member cannot see invitation tokens or pending invitations", async () => {
    const { data } = await carol.client.from("invitations").select("*").eq("org_id", orgA);
    expect(data).toEqual([]);
  });
});

describe("billing tables cannot be written by users", () => {
  it("a user cannot grant their org a Pro subscription", async () => {
    const ins = await bob.client.from("subscriptions").insert({
      id: "sub_forged",
      org_id: orgB,
      status: "active",
      plan_id: "pro",
      stripe_event_created_at: new Date().toISOString(),
    });
    expect(ins.error?.code).toBe("42501");
    const rpc = await bob.client.rpc("apply_subscription_event", {
      p_event_id: "evt_forged",
      p_event_type: "customer.subscription.created",
      p_event_created_at: new Date().toISOString(),
      p_subscription_id: "sub_forged",
      p_org_id: orgB,
      p_status: "active",
      p_plan_id: "pro",
      p_price_id: "price_x",
      p_current_period_end: null,
      p_cancel_at_period_end: false,
    });
    expect(rpc.error).not.toBeNull();
    const status = await bob.client.rpc("org_billing_status", { p_org: orgB }).single<{ plan_id: string }>();
    expect(status.data!.plan_id).toBe("free");
  });

  it("a user cannot map their org to someone else's Stripe customer", async () => {
    const { error } = await bob.client.from("billing_customers").insert({ org_id: orgB, stripe_customer_id: "cus_victim" });
    expect(error?.code).toBe("42501");
  });

  it("stripe_events is invisible to users", async () => {
    const { error } = await bob.client.from("stripe_events").select("*");
    expect(error?.code).toBe("42501");
  });
});

describe("invitations", () => {
  it("cannot be accepted by a different e-mail address, and only once", async () => {
    const dave = await createUser("dave");
    const { data: token } = await alice.client.rpc("create_invitation", { p_org: orgA, p_email: "someone-else@example.com", p_role: "member" });
    const wrong = await dave.client.rpc("accept_invitation", { p_token: token });
    expect(wrong.error?.message).toBe("invitation_email_mismatch");

    const { data: token2 } = await alice.client.rpc("create_invitation", { p_org: orgA, p_email: dave.email, p_role: "admin" });
    const ok = await dave.client.rpc("accept_invitation", { p_token: token2 });
    expect(ok.data).toBe(orgA);
    const again = await dave.client.rpc("accept_invitation", { p_token: token2 });
    expect(again.error?.message).toBe("invitation_invalid");
  });

  it("stores only a hash of the token", async () => {
    const { data: token } = await alice.client.rpc("create_invitation", { p_org: orgA, p_email: "hash-check@example.com", p_role: "member" });
    const { rows } = await sql<{ token_hash: string }>("select token_hash from public.invitations where email = $1", ["hash-check@example.com"]);
    expect(rows[0]!.token_hash).not.toContain(token);
    expect(rows[0]!.token_hash).toHaveLength(64);
  });

  it("an expired invitation is rejected", async () => {
    const erin = await createUser("erin");
    const { data: token } = await alice.client.rpc("create_invitation", { p_org: orgA, p_email: erin.email, p_role: "member" });
    await sql("update public.invitations set expires_at = now() - interval '1 minute' where email = $1", [erin.email]);
    const res = await erin.client.rpc("accept_invitation", { p_token: token });
    expect(res.error?.message).toBe("invitation_invalid");
  });
});

describe("anonymous and forged access", () => {
  it("the anon key reads the price list and nothing else", async () => {
    const anon = anonClient();
    const plans = await anon.from("plans").select("id");
    expect(plans.data!.map((p) => p.id).sort()).toEqual(["free", "pro"]);
    for (const table of ["notes", "organizations", "memberships", "subscriptions"]) {
      const { error } = await anon.from(table).select("*").limit(1);
      expect(error?.code, table).toBe("42501");
    }
    const rpc = await anon.rpc("create_organization", { p_name: "anon org" });
    expect(rpc.error).not.toBeNull();
  });

  it("a JWT signed with the wrong secret is rejected by PostgREST", async () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const header = b64({ alg: "HS256", typ: "JWT" });
    const payload = b64({ sub: alice.id, role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 });
    const sig = createHmac("sha256", "not-the-secret").update(`${header}.${payload}`).digest("base64url");
    const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/notes?select=id`, {
      headers: { apikey: process.env.SUPABASE_ANON_KEY!, authorization: `Bearer ${header}.${payload}.${sig}` },
    });
    expect(res.status).toBe(401);
  });

  it("the gateway rejects requests without an API key", async () => {
    const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/plans?select=id`);
    expect(res.status).toBe(401);
  });

  it("the service role bypasses RLS (it must stay on the server)", async () => {
    const { data } = await adminClient().from("notes").select("id").eq("id", noteA);
    expect(data).toHaveLength(1);
  });
});
