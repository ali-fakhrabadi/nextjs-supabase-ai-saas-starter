// The plan gate and per-user limits live in Postgres (public.reserve_ai_request), so they hold
// even if the app has a bug or two requests race each other.
import { beforeAll, describe, expect, it } from "vitest";

import { adminClient, createNote, createOrg, createUser, makePro, sql, type TestUser } from "../helpers/supabase";

let owner: TestUser;
let teammate: TestUser;
let orgFree: string;
let orgPro: string;
let notePro: string;

/** What the server does after the model answered: the service role completes for a given user. */
const complete = (u: TestUser, args: Record<string, unknown>) => adminClient().rpc("complete_ai_request", { p_user_id: u.id, ...args });
const reserve = (u: TestUser, org: string) => u.client.rpc("reserve_ai_request", { p_org: org, p_feature: "note_summary" });

async function join(prefix: string): Promise<TestUser> {
  const user = await createUser(prefix);
  const { data } = await owner.client.rpc("create_invitation", { p_org: orgPro, p_email: user.email, p_role: "member" });
  await user.client.rpc("accept_invitation", { p_token: data });
  return user;
}

beforeAll(async () => {
  owner = await createUser("credits-owner");
  orgFree = await createOrg(owner, "Free Org");
  orgPro = await createOrg(owner, "Pro Org");
  await makePro(orgPro);
  notePro = await createNote(owner, orgPro, "Weekly sync", "- send the report");
  teammate = await createUser("credits-mate");
  const { data: token } = await owner.client.rpc("create_invitation", { p_org: orgPro, p_email: teammate.email, p_role: "member" });
  await teammate.client.rpc("accept_invitation", { p_token: token });
});

describe("plan gate", () => {
  it("the Free plan gets HTTP 402 plan_required", async () => {
    const res = await reserve(owner, orgFree);
    expect(res.status).toBe(402);
    expect(res.error?.message).toBe("plan_required");
  });

  it("a cancelled subscription falls back to Free", async () => {
    const org = await createOrg(owner, "Cancelled Org");
    await makePro(org);
    await sql("update public.subscriptions set status = 'canceled' where org_id = $1", [org]);
    const res = await reserve(owner, org);
    expect(res.error?.message).toBe("plan_required");
  });
});

describe("limits under concurrency", () => {
  it("10 parallel requests: exactly 5 pass the per-minute limit, 5 get HTTP 429", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => reserve(teammate, orgPro)));
    const ok = results.filter((r) => !r.error);
    const limited = results.filter((r) => r.error?.message === "rate_limited");
    expect(ok).toHaveLength(5);
    expect(limited).toHaveLength(5);
    expect(limited.every((r) => r.status === 429)).toBe(true);
    const used = ok.map((r) => (r.data as { used: number }[])[0]!.used).sort((a, b) => a - b);
    expect(used).toEqual([1, 2, 3, 4, 5]);
  });

  it("the monthly limit is per user and counts only this month", async () => {
    const user = await createUser("credits-heavy");
    const { data: token } = await owner.client.rpc("create_invitation", { p_org: orgPro, p_email: user.email, p_role: "member" });
    await user.client.rpc("accept_invitation", { p_token: token });
    // 100 earlier requests this month (older than a minute) and 50 from last month.
    await sql(
      `insert into public.ai_usage (org_id, user_id, feature, status, created_at)
       select $1, $2, 'note_summary', 'succeeded', greatest(date_trunc('month', now()), now() - interval '2 hours')
       from generate_series(1, 100)`,
      [orgPro, user.id],
    );
    await sql(
      `insert into public.ai_usage (org_id, user_id, feature, status, created_at)
       select $1, $2, 'note_summary', 'succeeded', date_trunc('month', now()) - interval '1 day'
       from generate_series(1, 50)`,
      [orgPro, user.id],
    );
    const res = await reserve(user, orgPro);
    expect(res.error?.message).toBe("monthly_limit_reached");
    // Another user of the same org is not affected.
    const other = await reserve(owner, orgPro);
    expect(other.error).toBeNull();
  });
});

describe("completing a request", () => {
  it("a failed AI call gives the credit back", async () => {
    const user = await createUser("credits-refund");
    const { data: token } = await owner.client.rpc("create_invitation", { p_org: orgPro, p_email: user.email, p_role: "member" });
    await user.client.rpc("accept_invitation", { p_token: token });
    const first = await reserve(user, orgPro);
    const usageId = (first.data as { usage_id: number }[])[0]!.usage_id;
    const done = await complete(user, { p_usage_id: usageId, p_note_id: notePro, p_succeeded: false });
    expect(done.error).toBeNull();
    const status = await user.client.rpc("org_billing_status", { p_org: orgPro }).single<{ ai_used_this_month: number }>();
    expect(status.data!.ai_used_this_month).toBe(0);
  });

  it("stores the summary on success, once", async () => {
    const res = await reserve(owner, orgPro);
    const usageId = (res.data as { usage_id: number }[])[0]!.usage_id;
    const summary = { summary: "Send the report.", action_items: ["send the report"] };
    const done = await complete(owner, {
      p_usage_id: usageId,
      p_note_id: notePro,
      p_succeeded: true,
      p_summary: summary,
      p_prompt_tokens: 120,
      p_completion_tokens: 20,
      p_latency_ms: 900,
    });
    expect(done.error).toBeNull();
    const { data } = await owner.client.from("notes").select("summary").eq("id", notePro).single();
    expect(data!.summary).toEqual(summary);
    const again = await complete(owner, { p_usage_id: usageId, p_note_id: notePro, p_succeeded: true, p_summary: summary });
    expect(again.error?.message).toBe("usage_not_found");
  });

  it("a completion cannot use someone else's reservation or write into another org's note", async () => {
    const res = await reserve(owner, orgPro);
    const usageId = (res.data as { usage_id: number }[])[0]!.usage_id;
    const stolen = await complete(teammate, { p_usage_id: usageId, p_note_id: notePro, p_succeeded: true, p_summary: { summary: "x" } });
    expect(stolen.error?.message).toBe("usage_not_found");

    const outsider = await createUser("credits-outsider");
    const outsiderOrg = await createOrg(outsider, "Outsider Org");
    const outsiderNote = await createNote(outsider, outsiderOrg, "Private");
    const cross = await complete(owner, { p_usage_id: usageId, p_note_id: outsiderNote, p_succeeded: true, p_summary: { summary: "x" } });
    expect(cross.error?.message).toBe("note_not_found");
  });

  it("members cannot complete requests themselves: no invented summaries, no early refunds", async () => {
    const member = await join("credits-direct");
    const res = await reserve(member, orgPro);
    const usageId = (res.data as { usage_id: number }[])[0]!.usage_id;
    const before = await owner.client.from("notes").select("summary").eq("id", notePro).single();
    for (const args of [{ p_succeeded: true, p_summary: { summary: "invented", action_items: [] } }, { p_succeeded: false }]) {
      const direct = await member.client.rpc("complete_ai_request", { p_usage_id: usageId, p_user_id: member.id, p_note_id: notePro, ...args });
      expect(direct.error?.code).toBe("42501");
    }
    const after = await owner.client.from("notes").select("summary").eq("id", notePro).single();
    expect(after.data).toEqual(before.data);
    const { rows } = await sql<{ status: string }>("select status from public.ai_usage where id = $1", [usageId]);
    expect(rows[0]!.status).toBe("reserved");
  });

  it("a reservation the server never completed stops counting after 30 minutes", async () => {
    const member = await join("credits-stale");
    const used = async () => {
      const { data } = await member.client.rpc("org_billing_status", { p_org: orgPro }).single<{ ai_used_this_month: number }>();
      return data!.ai_used_this_month;
    };
    const first = await reserve(member, orgPro);
    const usageId = (first.data as { usage_id: number }[])[0]!.usage_id;
    expect(await used()).toBe(1);
    await sql("update public.ai_usage set created_at = now() - interval '31 minutes' where id = $1", [usageId]);
    expect(await used()).toBe(0);
    const next = await reserve(member, orgPro);
    expect((next.data as { used: number }[])[0]!.used).toBe(1);
    const late = await complete(member, { p_usage_id: usageId, p_note_id: notePro, p_succeeded: true, p_summary: { summary: "late" } });
    expect(late.error?.message).toBe("usage_not_found");
  });
});
