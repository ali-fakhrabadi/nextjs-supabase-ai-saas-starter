# Measured results

Tests and coverage were measured on 2026-12-24 in CI. The AI, webhook, Lighthouse and image numbers
were measured on 2026-12-17 with version 1.0.0 and not repeated since. Nothing on this page is an
estimate.

## Environment

- **CI:** GitHub Actions `ubuntu-24.04` runners, the same Compose stack with stripe-mock and the
  deterministic fake LLM (`docker/fake-llm/server.mjs`).
- **Lab:** a 10 vCPU / 9.7 GB VM (Debian 12, Docker 27) running the Compose stack, shared with
  other services. The model ran on a second CPU-only server: Ollama 0.12.9, `llama3.1` 8B
  Q4_K_M, through a Modelfile alias with `num_ctx 8192` and `num_thread 8`.

## Tests

`npx vitest run --project unit --project integration --coverage` (in the toolbox container):

| File | Tests |
|---|---|
| `tests/unit/ai.test.ts` | 29 |
| `tests/unit/config.test.ts` | 18 |
| `tests/unit/stripe.test.ts` | 18 |
| `tests/unit/checkout.test.ts` | 16 |
| `tests/unit/auth.test.ts` | 15 |
| `tests/unit/health.test.ts` | 1 |
| `tests/integration/rls.test.ts` | 40 |
| `tests/integration/webhook.test.ts` | 20 |
| `tests/integration/ai-credits.test.ts` | 9 |
| `tests/integration/services.test.ts` | 2 |
| **Total** | **168 passed, 0 failed, 0 skipped** |

Coverage of `src/lib/**` and `src/app/api/**`: lines 99.00 %, statements 97.94 %, functions
100 %, branches 93.01 %. Pages and server actions are covered by the Playwright tests instead.

Playwright, 8 tests: `saas-flow.spec.ts` (the full sign-up → Checkout → AI flow, an outsider
getting a 404 for another organization, the login redirect for signed-out visitors),
`auth.spec.ts` (password reset by e-mail, session cookie, roles and forms) and
`confirm-email.spec.ts`, which CI runs a second time against GoTrue with confirmation switched on.

## AI summaries with a real model (lab)

Five consecutive runs of the e2e suite against Llama 3.1, all passed. Each run makes one AI
request; latency is `ai_usage.latency_ms`, measured by the app around the HTTP call.

| Run | Latency | Prompt tokens | Completion tokens | e2e flow test |
|---|---|---|---|---|
| 1 | 24,225 ms | 156 | 48 | 30.6 s |
| 2 | 8,975 ms | 156 | 48 | 15.1 s |
| 3 | 9,579 ms | 156 | 51 | 15.4 s |
| 4 | 8,783 ms | 156 | 48 | 15.0 s |
| 5 | 9,149 ms | 156 | 48 | 15.4 s |

Ollama's load log showed `KvSize:8192 NumThreads:8` for this model and no reload during the
runs. A direct test showed that Ollama's `/v1/chat/completions` ignores an `options` object
(the runner loaded with `KvSize:4096 NumThreads:12`), which is why the lab uses a Modelfile.

The README GIF was recorded in a separate run; that request took 14,297 ms (159 prompt tokens,
54 completion tokens).

## Stripe webhook latency (lab)

`scripts/bench-webhook.mjs --events 300`: 20 warm-up events, then 300 signed
`customer.subscription.updated` events sent one after another from a container on the same
Docker network. Each request verifies the signature, looks up the customer and runs
`apply_subscription_event()`. Result in [`webhook-latency.json`](webhook-latency.json):
0 failures, p50 17.2 ms, p95 27.3 ms, p99 36.6 ms, max 47.2 ms.

## Lighthouse (lab)

Lighthouse 13.9.0 with the Chromium from the Playwright image, against the production build,
default mobile settings (simulated throttling) and `--preset=desktop`. Raw summaries in
[`lighthouse.jsonl`](lighthouse.jsonl).

| Page | Preset | Performance | Accessibility | Best practices | SEO | LCP |
|---|---|---|---|---|---|---|
| `/` | mobile | 100 | 100 | 100 | 100 | 803 ms |
| `/` | desktop | 100 | 100 | 100 | 100 | 221 ms |
| `/login` | mobile | 100 | 100 | 100 | 100 | 770 ms |
| `/login` | desktop | 100 | 100 | 100 | 100 | 219 ms |

The first Lighthouse run scored 95 to 96 on accessibility and 96 on best practices: a low-contrast
logo colour and a missing favicon. Both were fixed before the run above.

## Image scan

Trivy 0.76.1, HIGH and CRITICAL with an available fix: 0 in the app image. The first CI run
found 22 HIGH findings in `node-tar` inside the base image's bundled npm; npm, npx, yarn and
corepack are now removed from the runtime stage.
