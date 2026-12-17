// Defaults for the variables serverEnv() needs but integration tests do not exercise.
process.env.AI_BASE_URL ??= "http://fake-llm:8080/v1";
process.env.AI_MODEL ??= "fake-summarizer";
process.env.SITE_URL ??= "http://web:3000";

for (const key of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "DATABASE_URL", "STRIPE_WEBHOOK_SECRET", "STRIPE_SECRET_KEY", "STRIPE_PRICE_PRO"]) {
  if (!process.env[key]) throw new Error(`integration tests need ${key} (run them in the compose toolbox)`);
}
