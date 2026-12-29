# Local D1 tests

```sh
npm run test:d1
```

This runs two suites, this folder and then `workers/api-tests/`, inside real local workerd with Miniflare's D1.
Nothing is mocked: no Cloudflare account, credentials, network or app database is used. `npm test`, `test:unit` and
`test:deploy` do not include them.

- The database binding here is `BOKLI_TEST_DB`. `safety.ts` refuses remote bindings, Wrangler configs, extra bindings
  and persistence overrides. It checks the config object, not command-line overrides, so run the command as it is.
- Each test file gets its own temporary storage. `reset-storage.ts` empties it before each test. It queries every
  database first: Cloudflare's `reset()` skips one that has stopped, which happens after 10 idle seconds
  ([workerd#8024](https://github.com/cloudflare/workerd/issues/8024)).
- `unfinished-calls.ts` fails a test that ends while a database call is still running: the Worker started it and did
  not wait for it. A forgotten call that finishes before the test ends is not noticed.
- The tests apply the SQL files in `drizzle/` unchanged.
- D1 has no interactive transactions: never use `db.transaction()` or BEGIN/COMMIT, use one batch.
- Local D1 does not show remote CPU or quota limits.

## Versions

- `@cloudflare/vitest-pool-workers` 0.23.0 needs Vitest 4.1 and is the last release under that name: its successor is
  `@cloudflare/vitest-plugin`. It brings its own, newer Wrangler.
- The root `wrangler` dev dependency is the one `npx wrangler` runs, so it decides what deploys production. Change it
  on purpose, never as a side effect of a test upgrade.
- The root `miniflare` is for `scripts/__tests__/worker-restart.spec.mjs`, at the pool's version so npm does not
  install another copy for it.
- `@cloudflare/workers-types` matches the root Wrangler's runtime and the compatibility date (2026-03-10).
