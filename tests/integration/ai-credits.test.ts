// The plan gate and per-user limits live in Postgres (public.reserve_ai_request), so they hold
// even if the app has a bug or two requests race each other.
import { beforeAll, describe, expect, it } from "vitest";

import { createNote, createOrg, createUser, makePro, sql, type TestUser } from "../helpers/supabase";

let owner: TestUser;
let teammate: TestUser;
let orgFree: string;
let orgPro: string;
let notePro: string;

const reserve = (u: TestUser, org: string) => u.client.rpc("reserve_ai_request", { p_org: org, p_feature: "note_summary" });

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
    const done = await user.client.rpc("complete_ai_request", { p_usage_id: usageId, p_note_id: notePro, p_succeeded: false });
    expect(done.error).toBeNull();
    const status = await user.client.rpc("org_billing_status", { p_org: orgPro }).single<{ ai_used_this_month: number }>();
    expect(status.data!.ai_used_this_month).toBe(0);
  });

  it("stores the summary on success, once", async () => {
    const res = await reserve(owner, orgPro);
    const usageId = (res.data as { usage_id: number }[])[0]!.usage_id;
    const summary = { summary: "Send the report.", action_items: ["send the report"] };
    const done = await owner.client.rpc("complete_ai_request", {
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
    const again = await owner.client.rpc("complete_ai_request", { p_usage_id: usageId, p_note_id: notePro, p_succeeded: true, p_summary: summary });
    expect(again.error?.message).toBe("usage_not_found");
  });

  it("a user cannot complete someone else's reservation or write into another org's note", async () => {
    const res = await reserve(owner, orgPro);
    const usageId = (res.data as { usage_id: number }[])[0]!.usage_id;
    const stolen = await teammate.client.rpc("complete_ai_request", { p_usage_id: usageId, p_note_id: notePro, p_succeeded: true, p_summary: { summary: "x" } });
    expect(stolen.error?.message).toBe("usage_not_found");

    const outsider = await createUser("credits-outsider");
    const outsiderOrg = await createOrg(outsider, "Outsider Org");
    const outsiderNote = await createNote(outsider, outsiderOrg, "Private");
    const cross = await owner.client.rpc("complete_ai_request", { p_usage_id: usageId, p_note_id: outsiderNote, p_succeeded: true, p_summary: { summary: "x" } });
    expect(cross.error?.message).toBe("note_not_found");
  });
});
