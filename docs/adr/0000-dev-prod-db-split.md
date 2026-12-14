# Bokli Dev/Prod Database Split

Status: Superseded by [ADR-0007](0007-cloudflare-worker-d1.md) (set up 2026-09-08; laptop retired 2026-11-01).
Development now uses `npm run cloud:local` and the tests, each with fresh fake data.

## Context

During frontend/backend iterations we need to test against Bokli's API (month
closes, reopens, reconciliation) without polluting real family data. Originally
there was only one database: `data/bokli.db`, used by both the dev server
(`next dev`, port 3000) and production — every test write landed in prod data.

## Decision

Split dev and prod via the existing `BOKLI_DB_PATH` contract
(`src/db/index.ts`, since deleted with the SQLite services; documented in `.env.example`):

- `.env.local` at the repo root (git-ignored) sets
  `BOKLI_DB_PATH=/home/penguin/projects/bokli/data-dev/bokli.db`, so `next dev`
  writes only to `data-dev/bokli.db`.
- Dev-only seed credentials live in the same file
  (`BOKLI_MOM_PASSWORD` / `BOKLI_ADMIN_PASSWORD`) — they are not prod secrets.
- Dev DB creation: delete `data-dev/bokli.db*`, then
  `BOKLI_DB_PATH=/home/penguin/projects/bokli/data-dev/bokli.db npx drizzle-kit migrate`,
  then `npm run db:seed` (with `BOKLI_DB_PATH` set: `BOKLI_DB_PATH=/home/penguin/projects/bokli/data-dev/bokli.db npm run db:seed`)
  (users `mom` = Operator, `katte` = Admin).
- Production keeps its own absolute `BOKLI_DB_PATH` (see `.env.example`)\
  pointing at `data/bokli.db` and never reads `.env.local`.
- Rule: NEVER run db:push against dev or prod databases — schema changes only via drizzle migrations (db:generate to create the file, db:migrate to apply). db:push creates no migration checklist and silently desyncs schema from the logbook.

This is a one-time setup: `.env.local` and `data-dev/` are plain files on disk,
unaffected by branch switches or new iterations.

## Consequences

- Testing (month closes, reopens, mismatches) is safe on the dev server.
- Reset a messy dev DB: delete `data-dev/bokli.db*`, then run
  `BOKLI_DB_PATH=/home/penguin/projects/bokli/data-dev/bokli.db npx drizzle-kit migrate`,
  then `npm run db:seed` (with `BOKLI_DB_PATH` set: `BOKLI_DB_PATH=/home/penguin/projects/bokli/data-dev/bokli.db npm run db:seed`)
  (migrate + seed, never push), restart dev server.
- Removing `.env.local` without a replacement `BOKLI_DB_PATH` silently falls
  back to the prod DB — do not remove it casually.
- `db:seed` requires both `BOKLI_*_PASSWORD` env vars (no defaults by design).
