import { z } from "zod";

const boolString = z
  .enum(["true", "false", "1", "0", ""])
  .default("true")
  .transform((v) => v === "true" || v === "1" || v === "");

const jsonObject = z
  .string()
  .default("")
  .transform((value, ctx) => {
    if (!value.trim()) return {};
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // reported below
    }
    ctx.addIssue({ code: "custom", message: "must be a JSON object" });
    return z.NEVER;
  });

export const serverEnvSchema = z
  .object({
    SITE_URL: z.url(),
    SUPABASE_URL: z.url(),
    SUPABASE_ANON_KEY: z.string().min(20),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
    STRIPE_SECRET_KEY: z.string().regex(/^(sk|rk)_(test|live)_/, "must be a Stripe secret key"),
    STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_"),
    STRIPE_PRICE_PRO: z.string().min(3),
    STRIPE_API_BASE: z.union([z.url(), z.literal("")]).default(""),
    AI_BASE_URL: z.url(),
    AI_API_KEY: z.string().default(""),
    AI_MODEL: z.string().min(1),
    AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(900_000).default(120_000),
    AI_JSON_MODE: boolString,
    AI_EXTRA_BODY: jsonObject,
    // What GoTrue runs with (compose.yaml passes the same variable to both).
    AUTH_AUTOCONFIRM: z.enum(["true", "false", ""]).default("false").transform((v) => v === "true"),
  })
  .refine((env) => !(env.STRIPE_API_BASE && env.STRIPE_SECRET_KEY.includes("_live_")), {
    message: "a live Stripe key must not be combined with STRIPE_API_BASE",
    path: ["STRIPE_API_BASE"],
  })
  // Without confirmation anyone can register someone else's address, accept invitations sent to
  // it, and find out which addresses have an account.
  .refine((env) => !(env.AUTH_AUTOCONFIRM && env.SITE_URL.startsWith("https://")), {
    message: "must be false when SITE_URL uses https; configure SMTP_* instead",
    path: ["AUTH_AUTOCONFIRM"],
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | undefined;

/** Validated server-side configuration. Throws with the names (never the values) of bad keys. */
export function serverEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  if (source === process.env && cached) return cached;
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    const keys = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid server configuration: ${keys}`);
  }
  if (source === process.env) cached = result.data;
  return result.data;
}
