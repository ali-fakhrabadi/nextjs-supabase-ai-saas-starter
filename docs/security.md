# Security design and known gaps

This starter is meant to be reviewed. This page lists what each control is, where it lives and
which test covers it, followed by the gaps a production deployment still has to close.

## Controls

| Control | Where | Test |
|---|---|---|
| RLS enabled on every table in `public`, one policy per command | `supabase/migrations/20261217090000_tenancy.sql` | `tests/integration/rls.test.ts` |
| `anon` reads only `plans`; `authenticated` has column-level grants | same migration, "Grants" section | "anonymous and forged access", "cannot move a note", "cannot write the AI summary column" |
| Policy helpers in the unexposed `private` schema, `SECURITY DEFINER` with `search_path = ''` | `private.is_member`, `private.has_role`, `private.org_plan` | every RLS test |
| Organizations and memberships created only through functions | `create_organization()`, `accept_invitation()` | "cannot create organizations or memberships directly" |
| Owners cannot be demoted, removed or duplicated through the API | memberships policies | "roles inside an organization" |
| Invitation tokens: 24 random bytes, stored as SHA-256, single use, 7 day expiry, bound to a confirmed e-mail | `create_invitation()`, `accept_invitation()` | "invitations" |
| Billing tables written only by the service role | no INSERT/UPDATE grant to users; `apply_subscription_event()` granted to `service_role` only | "billing tables cannot be written by users" |
| Webhook signature (HMAC-SHA256 over the raw body, 300 s tolerance) | `src/lib/stripe/webhook.ts`, `src/app/api/stripe/webhook/route.ts` | `tests/integration/webhook.test.ts`, `tests/unit/stripe.test.ts` |
| Exactly-once, ordered subscription sync; subscription ids cannot move between organizations | `apply_subscription_event()` | "a redelivered event is applied once", "an older event arriving late", "a subscription id cannot be moved" |
| Organization resolved from the stored customer id only; unknown prices ignored | `handleStripeEvent()` | "ignores subscriptions of unknown customers and unknown prices" |
| AI plan gate, monthly per-user limit, per-minute limit, under an advisory lock | `reserve_ai_request()` | `tests/integration/ai-credits.test.ts` (10 parallel requests, exactly 5 accepted) |
| AI output validated before storage; summaries only written through `complete_ai_request()` | `src/lib/ai/summarize.ts` | `tests/unit/ai.test.ts`, "a user cannot complete someone else's reservation" |
| Prompt injection: note fenced as data, fence tags stripped, length capped | `buildSummaryMessages()` | `tests/unit/ai.test.ts` |
| Configuration validated at startup; errors name keys, never values | `src/lib/env.ts` | `tests/unit/config.test.ts` |
| No open redirect after login | `src/lib/paths.ts` | `tests/unit/config.test.ts` |
| Random secrets and freshly signed Supabase keys for every deployment | `scripts/gen-env.mjs` | `tests/unit/config.test.ts` |
| Supabase API and Postgres not published; app on 127.0.0.1 | `compose.yaml` (`backend` network is `internal`) | CI starts this stack |
| Gateway rejects requests without the anon or service key | `docker/gateway/default.conf.template` | "the gateway rejects requests without an API key" |
| Non-root, read-only container without capabilities or npm | `Dockerfile`, `compose.yaml` | Trivy in CI |
| Secret scanning over the full history | CI job "Secret scan" (gitleaks) | CI |

## Gaps to close before production

- **Content-Security-Policy:** not set. Next.js inline scripts need a nonce-based CSP (set in
  `src/proxy.ts`).
- **Rate limiting of sign-in and sign-up:** relies on GoTrue's built-in limits, which see the
  app's IP for every user because auth calls are made server-side. Forward the client IP
  (`GOTRUE_RATE_LIMIT_HEADER`) or rate-limit at the reverse proxy.
- **E-mail:** `AUTH_AUTOCONFIRM=true` is for local use. Production needs SMTP and confirmed
  addresses; invitation acceptance already requires a confirmed e-mail.
- **Invitations are shown, not sent:** wire `inviteMember()` to a mailer.
- **Stale AI reservations:** a crash between reserve and complete leaves a `reserved` row that
  counts toward the monthly limit. A scheduled job can mark rows older than the AI timeout as failed.
- **TLS:** the app listens on plain HTTP behind `127.0.0.1`; put a TLS-terminating proxy in front
  and set `SITE_URL` to the HTTPS address.
- **Backups and monitoring** of the self-hosted Postgres are out of scope here.
