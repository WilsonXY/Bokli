# Staging on real Cloudflare after every merge

CI runs the browser flows against a local imitation of Cloudflare, so the first time a change met real Workers, D1 and Access was the release itself, on the live books. After every merge to `main`, CI now deploys to the Worker `bokli-staging` with its own fake-data D1 database, applies new migrations to the data the previous run left, and runs the browser flows there. A release tag is refused unless that passed on the same commit.

It shares production's Cloudflare account. The deploy token can be limited to the staging Worker, but D1 permissions cover the whole account, so the staging token could technically change the real database. We accept that for one person's upkeep. The guards are: the token lives in a GitHub environment that only `main` can use, `scripts/staging-db.mjs` refuses a database that shares production's name or ID or has people without the staging test login, and production has Time Travel and nightly backups.

## Considered Options

- A second Cloudflare account: rejected for now. It is the only full separation (Cloudflare recommends it), but means a second login setup and a `workers.dev` address. Move to it if staging ever needs less trusted code than `main`.
- Staging only on a release tag: rejected, a problem would surface when trying to release, with every merge since the last release as a suspect.
- A copy of the real data: rejected, it puts the books in a second place.

## Consequences

- One staging run uses under half a percent of the free plan's daily limits (195 requests, 415 rows written, measured locally on 2026-12-21), which production shares.
- If staging or its logins break, releases stop until it is fixed.
