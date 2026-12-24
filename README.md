# Next.js + Supabase + Stripe AI SaaS starter

[![CI](https://github.com/ali-fakhrabadi/nextjs-supabase-ai-saas-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/ali-fakhrabadi/nextjs-supabase-ai-saas-starter/actions/workflows/ci.yml)

A multi-tenant SaaS starter with the parts most SaaS MVPs need, built so that each one can be
reviewed and tested:

- **Next.js 16 (App Router, TypeScript):** server components and server actions, no client-side
  database access.
- **Supabase, self-hosted:** GoTrue for auth, PostgREST, and Postgres with **Row Level Security
  on every table**, column-level grants and audited `SECURITY DEFINER` functions. 40 integration
  tests try to cross the tenant boundary and fail.
- **Organizations:** owner, admin and member roles; invitations by hashed one-time token.
- **Stripe (test mode):** subscription Checkout, the customer portal, and a **signed webhook**
  that syncs the plan to Postgres exactly once and in order.
- **A real AI feature:** note summaries with action items, through any OpenAI-compatible
  endpoint (OpenAI, Ollama, vLLM). Gated by plan, with per-user monthly and per-minute limits
  enforced in Postgres, so concurrent requests cannot overshoot.
- **Quality:** 162 unit and integration tests, Playwright end-to-end, GitHub Actions, Trivy,
  gitleaks, a non-root read-only Docker image, and Lighthouse 100 on the public pages.

The demo app is "NoteFlow AI": team notes that summarize themselves.

![Demo: sign up, create an organization, upgrade with Stripe Checkout, summarize a note with a local Llama 3.1 model](assets/demo/ai-saas-starter-demo.gif)

*Recorded with Playwright on the lab stack. The summary comes from a real model (Llama 3.1 8B on
a CPU-only Ollama server, 14.3 s for this request). The GIF plays at 1.5x speed. Payments use
stripe-mock, so the Stripe-hosted Checkout page is not shown: the recording script answers the
redirect the way Stripe does, by sending the signed webhook events and returning to the success URL.*

## Results

Tests and coverage measured on 2026-12-24, everything else on 2026-12-17 with version 1.0.0. CI
numbers come from GitHub Actions; lab numbers from a 10 vCPU VM
running the Compose stack, with the model on a second CPU-only server.

| What | Result | Source |
|---|---|---|
| Unit tests | 96 passed | `tests/unit`, CI job "Lint, types, unit tests, build" |
| Integration tests (real Postgres, GoTrue, PostgREST, stripe-mock) | 66 passed, 40 of them RLS and grants | `tests/integration`, CI job "Integration ... and Playwright e2e" |
| Line coverage of `src/lib` and `src/app/api` | 99.03 % (branches 93.15 %) | `vitest --coverage` in CI |
| Playwright e2e (sign-up, e-mail confirmation, password reset, Checkout, AI summary, roles, tenant isolation) | 8 passed in CI (fake LLM and mailbox); version 1.0.0 also passed 5 of 5 runs in the lab with Llama 3.1 | `e2e/` |
| AI summary latency, Llama 3.1 8B Q4 on CPU (Ollama 0.12.9, 8 threads) | first request 24.2 s, next four 8.8 to 9.6 s; 156 prompt and 48 to 51 completion tokens | `ai_usage.latency_ms` of the 5 lab e2e runs |
| Stripe webhook, 300 signed events in sequence (verify, look up, write) | p50 17.2 ms, p95 27.3 ms, p99 36.6 ms, 0 failures | [`docs/results/webhook-latency.json`](docs/results/webhook-latency.json), `scripts/bench-webhook.mjs` |
| Lighthouse 13.9 on `/` and `/login`, mobile and desktop | 100 in all four categories on all four runs; mobile LCP 0.77 to 0.80 s | [`docs/results/lighthouse.jsonl`](docs/results/lighthouse.jsonl) |
| App image scan (Trivy, HIGH and CRITICAL with a fix) | 0 | CI |

Details and how to repeat each measurement: [docs/results/README.md](docs/results/README.md).

## Architecture

```mermaid
flowchart LR
    B[Browser] -->|HTTPS via your proxy| W

    subgraph edge [edge network]
        W[Next.js app<br/>server components,<br/>server actions,<br/>/api/stripe/webhook]
    end

    subgraph backend [backend network, internal: no published ports]
        G[gateway<br/>nginx, API key check] --> A[GoTrue<br/>auth]
        G --> R[PostgREST]
        A --> P[(Postgres 17<br/>RLS on every table)]
        R --> P
        SM[stripe-mock<br/>CI and lab only]
        FL[fake LLM and mailbox<br/>CI only]
    end

    W -->|user JWT: RLS applies| G
    W -->|service role: billing sync, AI completion| G
    A -->|confirmation and reset e-mails| M[SMTP server]
    W -->|test mode| S[Stripe API]
    S -->|signed webhooks| W
    W -->|OpenAI-compatible| L[LLM endpoint<br/>OpenAI, Ollama, vLLM]
```

- The browser only ever talks to Next.js. Supabase keys and the Supabase URL are server-side
  variables; nothing is shipped to the client bundle.
- Pages and server actions query Supabase **as the signed-in user** (anon key plus the user's
  session cookie), so Postgres enforces RLS on every request. The service-role key is used in
  three places only: the Stripe webhook, creating the Stripe customer of an organization, and
  completing an AI request.
- Postgres and PostgREST sit on an internal Docker network. GoTrue also has a way out, to reach
  the SMTP server. Only the app is published, on `127.0.0.1` by default.

### Data model

| Table | Who can read | Who can write |
|---|---|---|
| `organizations` | members | `create_organization()`; owners and admins rename; owners delete |
| `memberships` | co-members | `create_organization()`, `accept_invitation()`; owners change roles (never to owner) and remove anyone; admins remove members; anyone but the owner leaves |
| `invitations` | owners and admins | `create_invitation()` stores a SHA-256 hash of the token (only owners invite admins); owners and admins revoke |
| `notes` | members | members insert as themselves; authors, owners and admins edit `title` and `body` only |
| `billing_customers`, `subscriptions` | members | service role only (webhook) |
| `ai_usage` | the user, or owners and admins | `reserve_ai_request()` by the user, `complete_ai_request()` by the service role |
| `stripe_events` | nobody | service role only |
| `plans` | everyone, including anonymous | nobody |

Schema, grants and policies: [`20261217090000_tenancy.sql`](supabase/migrations/20261217090000_tenancy.sql),
changed by [`20261224100000_review_fixes.sql`](supabase/migrations/20261224100000_review_fixes.sql).

Deleting a user keeps the notes they wrote (without an author). An organization's owner cannot be
deleted before the organization is.

### Request flows

**Upgrade:** Billing page → server action checks that the caller is an owner or admin → creates
the Stripe customer once (idempotency key per organization) and stores it; if that fails, nobody
can pay → expires older open Checkout Sessions and asks Stripe for a live subscription, so an
organization does not buy twice → Checkout Session with the configured price → Stripe redirects
back. The plan changes only when the webhook arrives.

**Webhook:** raw body → `Stripe-Signature` check (HMAC-SHA256, 5 minute tolerance) →
organization found through the stored customer id, never through metadata or client input →
price mapped to a plan (any price but the configured one unlocks nothing) →
`apply_subscription_event()` records the event id and upserts the subscription in one transaction. Redeliveries return `duplicate`;
events older than the stored state return `stale`. Stripe's timestamps have a resolution of one
second: for two events of the same second the app reads the subscription from Stripe and stores
that state. Events for an unknown customer or price are logged and stay open, so they can be
resent from the Stripe dashboard once the cause is fixed.

**Changing prices:** an organization that switches its subscription to another price loses Pro at
once. When you put a new price in `STRIPE_PRICE_PRO`, organizations that still pay the old one
keep Pro until they change or cancel their subscription.

**AI summary:** `reserve_ai_request()` checks membership, plan, the monthly per-user limit and a
per-minute limit under an advisory lock and returns HTTP 402 or 429 through PostgREST → the
model is called with the note fenced as untrusted data → the answer is parsed and validated
with zod → the server calls `complete_ai_request()`, which stores it, or releases the credit if
anything failed. A reservation that was never completed (a crash) stops counting after 30 minutes.

**E-mail links:** confirmation and password reset e-mails link to `/auth/confirm` in the app. The
one-time token is redeemed by a button on that page, because mail scanners open links. A new
password can be set for 15 minutes after that, and signs out every other session.

## Quick start

Requirements: Docker Engine 25 or newer with Compose v2, Node.js 22.12 or newer (only for the secret
generator; it uses no packages).

```bash
git clone https://github.com/ali-fakhrabadi/nextjs-supabase-ai-saas-starter.git
cd nextjs-supabase-ai-saas-starter
node scripts/gen-env.mjs                     # .env with random secrets, stripe-mock and fake LLM
docker compose --profile mock up -d --build  # Postgres, GoTrue, PostgREST, gateway, app, mocks
```

Open http://localhost:3000, sign up and create an organization. With the mocks, "Upgrade to Pro"
redirects to a placeholder Stripe URL; use real test keys (below) for a working Checkout page.
E-mails go to a fake mailbox: `docker compose exec fake-smtp wget -qO- localhost:8025/messages`.

To update an existing installation, run `docker compose up -d --build`: the `migrate` service
applies new migrations. Apply the database and app update together, because older app versions
cannot complete AI requests on the new schema.

### Real Stripe test mode

1. In the Stripe dashboard (test mode) create a product with a monthly price and copy its id.
2. In `.env`: set `STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_PRICE_PRO=price_...`, and leave
   `STRIPE_API_BASE` empty.
3. Forward webhooks and copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`:
   `stripe listen --forward-to localhost:3000/api/stripe/webhook`
4. Enable the customer portal in the dashboard, then `docker compose up -d web`. Also switch on
   "Limit customers to one subscription" in the Checkout settings: it covers the last gap, two
   people starting a checkout for the same organization at the same moment.
5. Pay with the test card `4242 4242 4242 4242`.

### A real model

Any OpenAI-compatible chat endpoint works:

```bash
AI_BASE_URL=https://api.openai.com/v1   AI_API_KEY=sk-...   AI_MODEL=gpt-4o-mini
AI_BASE_URL=http://ollama-host:11434/v1 AI_API_KEY=         AI_MODEL=llama3.1   AI_TIMEOUT_MS=600000
```

`AI_EXTRA_BODY` (a JSON object) is merged into every request for providers with extra
parameters. Note for Ollama: its OpenAI-compatible endpoint ignores `options`, so settings such
as `num_ctx` belong in a Modelfile. The lab used `FROM llama3.1`, `PARAMETER num_ctx 8192`,
`PARAMETER num_thread 8` (checked in Ollama's load log: `KvSize:8192 NumThreads:8`).

### Supabase Cloud instead of self-hosting

Apply the migrations in order (`supabase db push`, or paste them into the SQL editor), then set
`SUPABASE_URL=https://<project-ref>.supabase.co` and the project's anon and service-role keys,
and run only the `web` service. The migrations use the same bookkeeping table as the Supabase CLI.
Set the project's Site URL to `SITE_URL`, `AUTH_AUTOCONFIRM=false`, and point the e-mail templates to the app:

- Confirm signup: `{{ .SiteURL }}/auth/confirm?type=signup&token_hash={{ .TokenHash }}`
- Reset password: `{{ .SiteURL }}/auth/confirm?type=recovery&token_hash={{ .TokenHash }}`

## Configuration

Every variable is listed with a comment in [`.env.example`](.env.example). The app validates its
configuration at startup and reports the names of invalid variables, never their values.

| Variable | Purpose |
|---|---|
| `SITE_URL` | Public URL; used for Stripe redirects and e-mail links instead of the request's Host header. With https the session cookie is `Secure` |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase API (server-side only) |
| `POSTGRES_PASSWORD`, `JWT_SECRET` | Self-hosted stack secrets, generated by `gen-env.mjs` |
| `AUTH_AUTOCONFIRM`, `SMTP_*` | Turn autoconfirm off and configure SMTP in production; the app refuses autoconfirm on an https site |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO`, `STRIPE_API_BASE` | Stripe; `STRIPE_API_BASE` only for stripe-mock (a live key with it is refused) |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_TIMEOUT_MS`, `AI_JSON_MODE`, `AI_EXTRA_BODY` | LLM endpoint |

Plan limits live in the `plans` table (Pro: 100 AI requests per user per month, 5 per minute).

## Security notes

- **Row Level Security:** enabled on all nine tables, with one policy per command and role.
  `anon` can read the price list and nothing else. `authenticated` gets column-level grants, so
  a user cannot move a note to another organization, write an AI summary directly, or touch
  billing tables even if a policy were too wide. Policy helpers live in a `private` schema that
  PostgREST does not expose. `tests/integration/rls.test.ts` attacks this through the real
  gateway with a second account and a forged JWT.
- **Privileged functions:** every `SECURITY DEFINER` function has `search_path = ''`, checks the
  caller itself and is granted only to the role that needs it. Self-upgrading through
  `apply_subscription_event()` is refused for users (tested).
- **Webhook:** the signature is verified over the raw body before any parsing; bodies over
  512 KiB are refused; events are idempotent by id and ordered by Stripe's `created`, or by
  Stripe's current state when two events share a second; the organization comes only from the
  customer id the app stored.
- **Secrets:** server-side environment variables only, validated at startup, never logged.
  `gen-env.mjs` creates random secrets and signs the Supabase keys with a random JWT secret,
  so no deployment runs with the well-known demo keys. `.env` is git-ignored, gitleaks scans
  the full history in CI, and Postgres and the Supabase API are not published.
- **AI:** credits are reserved in Postgres before the model call and released on failure; members
  cannot complete a request themselves, so a summary always comes from the server; the
  note is length-capped and fenced as untrusted data; the model's answer must match a zod
  schema before it is stored; provider errors never include the API key.
- **App:** sign-in, password reset and (with e-mail confirmation on) sign-up do not reveal
  whether an account exists; the session cookie is `HttpOnly`; post-login redirects accept
  only same-site paths; non-members get a 404 for organization URLs; security headers
  (`X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`); the container runs as
  a non-root user with a read-only root filesystem and no Linux capabilities.

Known gaps, by design of a starter: no Content-Security-Policy yet, invitation links are shown
instead of e-mailed, and login rate limiting relies on GoTrue's defaults. See
[docs/security.md](docs/security.md).

## Development

```bash
npm ci
npm run lint && npm run typecheck && npm run test:unit
```

Integration tests and e2e need the stack; run them in the containers Compose provides:

```bash
docker compose --profile tools run --rm toolbox npm ci
docker compose --profile tools run --rm toolbox npm run test:coverage
docker compose --profile e2e run --rm e2e npx playwright test
```

The e2e runner shares the app container's network namespace and opens `http://localhost:3000`,
because current Chromium upgrades plain-HTTP navigations to other host names to HTTPS.

| Path | What |
|---|---|
| `src/app` | Pages, server actions (`orgs/actions.ts`), API routes |
| `src/lib` | Supabase clients, Stripe (webhook, store), AI client and prompt, env validation |
| `supabase/migrations` | Schema, grants, RLS and functions |
| `docker/` | Gateway config, DB role passwords, fake LLM, fake mailbox |
| `tests/unit`, `tests/integration`, `e2e/` | Vitest and Playwright |
| `scripts/` | `gen-env.mjs`, `migrate.sh`, `bench-webhook.mjs` |
| `demo/` | The Playwright script that recorded the GIF |

## License

MIT. Independent reference project, not client work.
