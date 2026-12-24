import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { serverEnv } from "@/lib/env";
import { safeNextPath } from "@/lib/paths";

const valid = {
  SITE_URL: "https://app.example.com",
  SUPABASE_URL: "http://gateway:8000",
  SUPABASE_ANON_KEY: "a".repeat(40),
  SUPABASE_SERVICE_ROLE_KEY: "s".repeat(40),
  STRIPE_SECRET_KEY: "sk_test_123",
  STRIPE_WEBHOOK_SECRET: "whsec_123",
  STRIPE_PRICE_PRO: "price_123",
  AI_BASE_URL: "http://llm:11434/v1",
  AI_MODEL: "llama3.1",
} as unknown as NodeJS.ProcessEnv;

describe("serverEnv", () => {
  it("parses a valid configuration with defaults", () => {
    const env = serverEnv(valid);
    expect(env).toMatchObject({ AI_TIMEOUT_MS: 120_000, AI_JSON_MODE: true, AI_EXTRA_BODY: {}, STRIPE_API_BASE: "", AI_API_KEY: "" });
  });

  it("allows auto-confirmed sign-ups only for local http", () => {
    expect(serverEnv({ ...valid, SITE_URL: "http://localhost:3000", AUTH_AUTOCONFIRM: "true" }).AUTH_AUTOCONFIRM).toBe(true);
    expect(serverEnv(valid).AUTH_AUTOCONFIRM).toBe(false);
  });

  it("parses AI_EXTRA_BODY, AI_JSON_MODE and AI_TIMEOUT_MS", () => {
    const env = serverEnv({ ...valid, AI_EXTRA_BODY: '{"options":{"num_ctx":8192,"num_thread":8}}', AI_JSON_MODE: "false", AI_TIMEOUT_MS: "600000" });
    expect(env.AI_EXTRA_BODY).toEqual({ options: { num_ctx: 8192, num_thread: 8 } });
    expect(env.AI_JSON_MODE).toBe(false);
    expect(env.AI_TIMEOUT_MS).toBe(600_000);
  });

  it.each([
    ["a non-Stripe key", { STRIPE_SECRET_KEY: "pk_test_123" }, "STRIPE_SECRET_KEY"],
    ["a webhook secret without whsec_", { STRIPE_WEBHOOK_SECRET: "abc" }, "STRIPE_WEBHOOK_SECRET"],
    ["AI_EXTRA_BODY that is not an object", { AI_EXTRA_BODY: "[1,2]" }, "AI_EXTRA_BODY"],
    ["AI_EXTRA_BODY that is not JSON", { AI_EXTRA_BODY: "{oops" }, "AI_EXTRA_BODY"],
    ["auto-confirmed sign-ups on an https site", { AUTH_AUTOCONFIRM: "true" }, "AUTH_AUTOCONFIRM"],
    ["a live key pointed at stripe-mock", { STRIPE_SECRET_KEY: "sk_live_123", STRIPE_API_BASE: "http://stripe-mock:12111" }, "STRIPE_API_BASE"],
  ])("rejects %s and names the key, not the value", (_name, patch, key) => {
    let message = "";
    try {
      serverEnv({ ...valid, ...patch } as NodeJS.ProcessEnv);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(key);
    for (const value of Object.values(patch)) expect(message).not.toContain(value);
  });
});

describe("safeNextPath", () => {
  it.each([
    ["/orgs/1", "/orgs/1"],
    ["/invite/abc?x=1", "/invite/abc?x=1"],
    ["https://evil.example", "/dashboard"],
    ["//evil.example", "/dashboard"],
    ["/\\evil.example", "/dashboard"],
    ["/ok\nSet-Cookie: x", "/dashboard"],
    [undefined, "/dashboard"],
    [`/${"a".repeat(600)}`, "/dashboard"],
  ])("%s -> %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});

describe("scripts/gen-env.mjs", () => {
  it("writes random secrets and keys that verify with the JWT secret", () => {
    const dir = mkdtempSync(join(tmpdir(), "genenv-"));
    const out = join(dir, ".env");
    execFileSync(process.execPath, ["scripts/gen-env.mjs", "--out", out]);
    const env = Object.fromEntries(
      readFileSync(out, "utf8")
        .split("\n")
        .filter((l) => /^[A-Z0-9_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    expect(env.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{48}$/);
    expect(env.STRIPE_WEBHOOK_SECRET).toMatch(/^whsec_/);
    for (const [key, role] of [["SUPABASE_ANON_KEY", "anon"], ["SUPABASE_SERVICE_ROLE_KEY", "service_role"]] as const) {
      const [h, p, s] = env[key]!.split(".");
      expect(createHmac("sha256", env.JWT_SECRET!).update(`${h}.${p}`).digest("base64url")).toBe(s);
      expect(JSON.parse(Buffer.from(p!, "base64url").toString()).role).toBe(role);
    }
    if (process.platform !== "win32") expect(statSync(out).mode & 0o777).toBe(0o600);

    const second = join(dir, ".env2");
    execFileSync(process.execPath, ["scripts/gen-env.mjs", "--out", second]);
    expect(readFileSync(second, "utf8")).not.toBe(readFileSync(out, "utf8"));
    expect(() => execFileSync(process.execPath, ["scripts/gen-env.mjs", "--out", out], { stdio: "pipe" })).toThrow();
  });
});
