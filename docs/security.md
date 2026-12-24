# Security design and known gaps

This starter is meant to be reviewed. This page lists what each control is, where it lives and
which test covers it, followed by the gaps a production deployment still has to close.

## Controls

| Control | Where | Test |
|---|---|---|
| RLS enabled on every table in `public`, one policy per command | `supabase/migrations/20261217090000_tenancy.sql` | `tests/integration/rls.test.ts` |
| `anon` reads only `plans`; `authenticated` has column-level grants | same migration, "Grants" section | "anonymous and forged access", "cannot move a note", "cannot write the AI summary column" |
| New tables and functions start without grants for `anon` and `authenticated` | `supabase/migrations/20261224100000_review_fixes.sql`, section 1 | "tables and functions added later" |
| Policy helpers in the unexposed `private` schema, `SECURITY DEFINER` with `search_path = ''`; policies look the caller's organizations up once per query | `private.my_org_ids`, `private.is_member`, `private.has_role`, `private.org_plan` | every RLS test, "does not call a function per row" |
| Organizations and memberships created only through functions | `create_organization()`, `accept_invitation()` | "cannot create organizations or memberships directly" |
| Owners cannot be demoted, removed or duplicated through the API | memberships policies | "roles inside an organization" |
| Only owners invite or remove admins | `create_invitation()`, memberships DELETE policy | "only the owner decides who is an admin" |
| Deleting a user keeps the organization's notes; an owner cannot be deleted before the organization | `notes_author_id_fkey`, `private.keep_organization_owner()` | "deleting users" |
| Invitation tokens: 24 random bytes, stored as SHA-256, single use, 7 day expiry, bound to a confirmed e-mail | `create_invitation()`, `accept_invitation()` | "invitations" |
| Billing tables written only by the service role | no INSERT/UPDATE grant to users; `apply_subscription_event()` granted to `service_role` only | "billing tables cannot be written by users" |
| Webhook signature (HMAC-SHA256 over the raw body, 300 s tolerance) | `src/lib/stripe/webhook.ts`, `src/app/api/stripe/webhook/route.ts` | `tests/integration/webhook.test.ts`, `tests/unit/stripe.test.ts` |
| Exactly-once, ordered subscription sync; events of the same second are settled with the state from Stripe; subscription ids cannot move between organizations | `apply_subscription_event()`, `handleStripeEvent()` | "a redelivered event is applied once", "an older event arriving late", "two events of the same second", "a subscription id cannot be moved" |
| No payment without a stored Stripe customer; no second subscription while one is live | `src/lib/stripe/checkout.ts` | `tests/unit/checkout.test.ts` |
| Organization resolved from the stored customer id only; events for unknown customers change nothing, are logged and can be resent | `handleStripeEvent()` | "ignores subscriptions of unknown customers and unknown prices", "an event skipped for an unknown customer or price" |
| Only the configured price unlocks Pro; a subscription that moves to another price loses it | `supabase/migrations/20261224160000_price_changes.sql` | "a subscription at another price" |
| AI plan gate, monthly per-user limit, per-minute limit, under an advisory lock | `reserve_ai_request()` | `tests/integration/ai-credits.test.ts` (10 parallel requests, exactly 5 accepted) |
| An abandoned AI reservation stops counting after 30 minutes | `private.reservation_expired()` | "a reservation the server never completed" |
| AI output validated before storage; summaries only written through `complete_ai_request()`, which only the service role may call | `src/lib/ai/summarize.ts`, `supabase/migrations/20261224100000_review_fixes.sql` | `tests/unit/ai.test.ts`, "members cannot complete requests themselves" |
| Prompt injection: note fenced as data, fence tags inside it defused, length capped | `buildSummaryMessages()` | `tests/unit/ai.test.ts` |
| Configuration validated at startup; errors name keys, never values | `src/lib/env.ts` | `tests/unit/config.test.ts` |
| Session cookie: `HttpOnly`, `SameSite=Lax`, `Secure` on https, 30 days | `src/lib/supabase/cookies.ts` | `tests/unit/auth.test.ts`, `e2e/auth.spec.ts` |
| E-mail links redeemed by a button, single use; new password only within 15 minutes of the link; other sessions signed out | `confirmEmailLink()`, `resetPassword()`, `src/lib/recovery.ts` | `e2e/auth.spec.ts` |
| Registered addresses not revealed by sign-in, password reset or sign-up with confirmation; auto-confirmed sign-up refused on https | `src/app/(auth)/actions.ts`, `src/lib/env.ts` | `e2e/confirm-email.spec.ts`, `e2e/auth.spec.ts`, `tests/unit/config.test.ts` |
| No open redirect after login | `src/lib/paths.ts` | `tests/unit/config.test.ts` |
| Random secrets and freshly signed Supabase keys for every deployment | `scripts/gen-env.mjs` | `tests/unit/config.test.ts` |
| Supabase API and Postgres not published; app on 127.0.0.1; only GoTrue and the app can open outside connections | `compose.yaml` (`backend` network is `internal`) | CI starts this stack |
| Gateway rejects requests without the anon or service key | `docker/gateway/default.conf.template` | "the gateway rejects requests without an API key" |
| Non-root, read-only container without capabilities or npm | `Dockerfile`, `compose.yaml` | Trivy in CI |
| Secret scanning over the full history | CI job "Secret scan" (gitleaks) | CI |

## Gaps to close before production

- **Content-Security-Policy:** not set. Next.js inline scripts need a nonce-based CSP (set in
  `src/proxy.ts`).
- **Rate limiting of sign-in and sign-up:** relies on GoTrue's built-in limits, which see the
  app's IP for every user because auth calls are made server-side. Forward the client IP
  (`GOTRUE_RATE_LIMIT_HEADER`) or rate-limit at the reverse proxy.
- **E-mail:** `AUTH_AUTOCONFIRM=true` is for local use: it signs new users in at once, which also
  shows whether an address is registered. Production needs SMTP and `AUTH_AUTOCONFIRM=false`;
  the app refuses to run with it on an https site.
- **Two checkouts started in the same second** by two people of one organization can still both be
  paid. Switch on "Limit customers to one subscription" in Stripe's Checkout settings.
- **Invitations are shown, not sent:** wire `inviteMember()` to a mailer.
- **TLS:** the app listens on plain HTTP behind `127.0.0.1`; put a TLS-terminating proxy in front
  and set `SITE_URL` to the HTTPS address.
- **Backups and monitoring** of the self-hosted Postgres are out of scope here.
