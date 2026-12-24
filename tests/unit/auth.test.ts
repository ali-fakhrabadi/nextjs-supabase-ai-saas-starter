import { beforeEach, describe, expect, it, vi } from "vitest";

import { openedByEmailLink } from "@/lib/recovery";
import { sessionCookieOptions } from "@/lib/supabase/cookies";

const db = vi.hoisted(() => ({ getUser: vi.fn(), maybeSingle: vi.fn(), single: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => {
    const filter = { eq: () => filter, maybeSingle: db.maybeSingle };
    return { auth: { getUser: db.getUser }, from: () => ({ select: () => filter }), rpc: () => ({ single: db.single }) };
  },
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const { orgBillingStatus, requireMembership, requireUser } = await import("@/lib/auth");
const ORG = "3f1f8f0e-7c1b-4b52-9a53-0d7f0f3f7a11";

beforeEach(() => {
  db.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
  db.maybeSingle.mockResolvedValue({ data: { role: "member", organizations: { name: "Acme" } }, error: null });
});

describe("requireUser", () => {
  it("sends signed-out visitors to the login page", async () => {
    db.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(requireUser()).rejects.toThrow("REDIRECT /login");
  });

  it("reports an unreachable auth service instead of treating the user as signed out", async () => {
    const error = Object.assign(new Error("fetch failed"), { __isAuthError: true, name: "AuthRetryableFetchError" });
    db.getUser.mockResolvedValue({ data: { user: null }, error });
    await expect(requireUser()).rejects.toThrow("not reachable");
  });
});

describe("requireMembership", () => {
  it("returns the role and organization name", async () => {
    await expect(requireMembership(ORG)).resolves.toMatchObject({ role: "member", orgName: "Acme", user: { id: "u1" } });
  });

  it("answers 404 for malformed ids, non-members and roles that are not allowed", async () => {
    await expect(requireMembership("not-a-uuid")).rejects.toThrow("NOT_FOUND");
    await expect(requireMembership(ORG, ["owner", "admin"])).rejects.toThrow("NOT_FOUND");
    db.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(requireMembership(ORG)).rejects.toThrow("NOT_FOUND");
  });

  it("reports a database failure as an error, not as 404", async () => {
    db.maybeSingle.mockResolvedValue({ data: null, error: { message: "timeout" } });
    await expect(requireMembership(ORG)).rejects.toThrow("membership lookup failed: timeout");
  });
});

describe("orgBillingStatus", () => {
  it("returns the row and reports failures", async () => {
    db.single.mockResolvedValueOnce({ data: { plan_id: "pro" }, error: null });
    await expect(orgBillingStatus(ORG)).resolves.toEqual({ plan_id: "pro" });
    db.single.mockResolvedValueOnce({ data: null, error: { message: "timeout" } });
    await expect(orgBillingStatus(ORG)).rejects.toThrow("org_billing_status failed: timeout");
  });
});

describe("sessionCookieOptions", () => {
  const library = { path: "/", sameSite: "lax", httpOnly: false, maxAge: 400 * 86_400 } as const;

  it("hides the session from scripts, limits it to 30 days and requires HTTPS for an https site", () => {
    expect(sessionCookieOptions(library, "https://app.example.com")).toEqual({ path: "/", sameSite: "lax", httpOnly: true, secure: true, maxAge: 30 * 86_400 });
  });

  it("works on plain http for local use, is secure when SITE_URL is missing, and keeps deletions", () => {
    expect(sessionCookieOptions(library, "http://localhost:3000").secure).toBe(false);
    expect(sessionCookieOptions({}, undefined)).toMatchObject({ secure: true, maxAge: 30 * 86_400 });
    expect(sessionCookieOptions({ ...library, maxAge: 0 }, "https://app.example.com").maxAge).toBe(0);
  });
});

describe("openedByEmailLink", () => {
  const now = 1_800_000_000;
  it.each<[string, unknown, boolean]>([
    ["a fresh link", [{ method: "otp", timestamp: now - 60 }], true],
    [
      "a fresh recovery",
      [
        { method: "password", timestamp: now - 9999 },
        { method: "recovery", timestamp: now - 60 },
      ],
      true,
    ],
    ["an old link", [{ method: "otp", timestamp: now - 901 }], false],
    ["a password session", [{ method: "password", timestamp: now }], false],
    ["plain strings", ["otp"], false],
    ["a missing timestamp", [{ method: "otp" }], false],
    ["no claim", undefined, false],
  ])("%s", (_name, amr, expected) => {
    expect(openedByEmailLink(amr, now)).toBe(expected);
  });
});
