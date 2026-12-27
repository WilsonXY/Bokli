# Local D1 foundation (PR1)

Run from the repository root on Node 22:

```sh
npm ci --no-audit --no-fund
npm run test:d1
```

The tests run **inside real local workerd**, with Miniflare's D1 binding. They do
not mock Drizzle or D1 results. `npm test`, `test:unit` and `test:deploy` retain
exactly their existing SQLite/unit/deploy commands; run `test:d1` separately. CI adds
`d1-foundation` alongside the existing checks, including migration consistency.

No Cloudflare account, credentials, network deployment, Wrangler configuration
or app SQLite path is used. The only database binding is `BOKLI_TEST_DB`. The
configuration guard rejects remote bindings, Wrangler configs, extra
bindings and persistence overrides (including `data/` and `data-dev/`).
Use the checked-in command without pool/config CLI overrides: the guard checks
this config object, not arbitrary overrides Vitest applies afterwards.
The Cloudflare pool owns temporary storage, gives each test file its own and
removes it on shutdown. `reset-storage.ts`, a setup file of this suite and of
`workers/api-tests/`, empties it before each test. It queries every database first:
Cloudflare's `reset()` skips one that has stopped, which happens after 10 idle seconds
([workerd#8024](https://github.com/cloudflare/workerd/issues/8024)). `unfinished-calls.ts`,
also used by both suites, fails a test that ends while a database call is still running:
the Worker started it and did not wait for it. A forgotten call that finishes before the test
ends is not noticed. `foundation.test.ts` asserts an empty database before applying migrations.
No app database is opened or cleaned up.

`readD1Migrations` / `applyD1Migrations` apply the repository's current `drizzle/`
SQL files unchanged. D1 test migration bookkeeping uses `d1_migrations`; this is
**not** the production Drizzle migration runner or an import/upgrade protocol.
Coverage includes empty bootstrap/reapply, the existing retry-ledger table,
parameterized ordered Drizzle batch results, FK rejection/cascade, mid-batch
CHECK/UNIQUE/trigger abort rollback, full old payload preservation, no stray
rows/audit, unknown errors and per-test storage/trigger isolation.

`workers/d1.ts` is an additive async boundary importing only the shared schema.
It requires an explicit binding and calls the supported public Drizzle
`drizzle-orm/d1` and `db.batch()` APIs. Never use interactive
`db.transaction()`/BEGIN/COMMIT for D1. A failed batch keeps the original error as
`cause`; no retry or HTTP/business mapping is added. Known local FK/CHECK/UNIQUE
messages are classified; trigger messages must be supplied explicitly and match
exactly. Unregistered trigger text can resemble a native constraint message, so
classification is a local message heuristic, not a stable SQLite error code.
Other errors stay unknown. These message surfaces need remote tests
before production use. The triggers/fixtures here are test-only, not Month Close
locking or a new production schema.

`@cloudflare/vitest-pool-workers` 0.23.0 needs Vitest 4.1 and is the last release
under that name: its successor is `@cloudflare/vitest-plugin`. It brings its own,
newer Wrangler. The root `wrangler` dev dependency is the one `npx wrangler` runs,
so it decides what deploys production; change it on purpose, never as a side
effect of a test upgrade. The root `miniflare` is for
`scripts/__tests__/worker-restart.spec.mjs`, at the pool's version so npm does
not install another copy for it. Worker types match the root Wrangler's runtime and the compatibility date (2026-03-10).
Local D1 does not establish remote CPU/quota limits, production auth, real-data imports,
concurrent application saves or backup/restore readiness.

References: [Drizzle batch API](https://orm.drizzle.team/docs/batch-api),
[D1 batch semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch),
[Cloudflare testing APIs](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/).

The staged deploy script uses `npm ci --include=dev`, so a future approved deploy
also installs this test toolchain (Wrangler/Miniflare/workerd/native packages).
That increases staged install size and third-party install scripts; install
failure stops in staging before production is touched. No deploy is run by PR1.
Preview: N/A. PR2 and every merge/deployment need their own owner approval.
