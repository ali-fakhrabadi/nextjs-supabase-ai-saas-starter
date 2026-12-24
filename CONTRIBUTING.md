# Contributing

Issues and pull requests are welcome. Please keep changes focused, include tests, and say in
the pull request what you changed and how you checked it.

Security problems: please do not open a public issue. Use **Security → Report a
vulnerability** on GitHub instead.

## Development setup

Start the stack as described in [Quick start](README.md#quick-start), then:

```bash
npm ci
npm run lint && npm run typecheck && npm run test:unit
docker compose --profile tools run --rm toolbox npm ci
docker compose --profile tools run --rm toolbox npm run test:coverage
docker compose --profile e2e run --rm e2e npx playwright test
```

## Database changes

Add a new file to `supabase/migrations/` (never edit an applied one). Every new table needs RLS
enabled, explicit grants (new tables and functions start with none) and policies, and a test in `tests/integration/rls.test.ts` that tries
to read and write it from another organization.

## Dependencies

`package-lock.json` is committed; use `npm ci`. Prefer releases that are at least a week old.
