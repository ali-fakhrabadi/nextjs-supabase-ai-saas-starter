#!/usr/bin/env node
// Writes a .env with fresh random secrets for the self-hosted stack.
// Usage: node scripts/gen-env.mjs [--out .env] [--mode mock|stripe-test] [--force]
//
// The anon and service-role keys are HS256 JWTs signed with the generated JWT secret, exactly
// like the keys of a Supabase project. Nothing here is a default password.
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const out = opt("--out", ".env");
const mode = opt("--mode", "mock");
const force = args.includes("--force");

if (existsSync(out) && !force) {
  console.error(`${out} exists; refusing to overwrite (use --force)`);
  process.exit(1);
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const hex = (n) => randomBytes(n).toString("hex");

function jwt(payload, secret) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

const jwtSecret = hex(40);
const iat = Math.floor(Date.now() / 1000);
const exp = iat + 5 * 365 * 24 * 3600;
const anonKey = jwt({ iss: "supabase", role: "anon", iat, exp }, jwtSecret);
const serviceKey = jwt({ iss: "supabase", role: "service_role", iat, exp }, jwtSecret);

const template = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const values = {
  POSTGRES_PASSWORD: hex(24),
  JWT_SECRET: jwtSecret,
  SUPABASE_ANON_KEY: anonKey,
  SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  AI_API_KEY: hex(16),
};
if (mode === "mock") {
  Object.assign(values, {
    STRIPE_SECRET_KEY: `sk_test_${hex(24)}`,
    STRIPE_WEBHOOK_SECRET: `whsec_${hex(24)}`,
    STRIPE_PRICE_PRO: "price_mock_pro_monthly",
    STRIPE_API_BASE: "http://stripe-mock:12111",
    SMTP_HOST: "fake-smtp",
    SMTP_PORT: "2525",
    SMTP_ADMIN_EMAIL: "noreply@example.com",
    SMTP_SENDER_NAME: "NoteFlow AI",
  });
}

const lines = template.split("\n").map((line) => {
  const m = /^([A-Z0-9_]+)=/.exec(line);
  if (m && values[m[1]] !== undefined) return `${m[1]}=${values[m[1]]}`;
  return line;
});
writeFileSync(out, lines.join("\n"), { mode: 0o600 });
console.log(`wrote ${out} (${mode} mode); secrets were not printed`);
