# Cloudflare Worker, D1 and Access instead of the laptop server

Bokli ran as one Next.js process with SQLite and Auth.js on an old laptop ([ADR-0001](0001-modular-monolith-nextjs-sqlite.md), [ADR-0003](0003-credentials-auth.md), [ADR-0005](0005-staged-production-deploy.md)), so the books were only as available as that laptop. We moved to Cloudflare's free plan: the four screens are static pages from `npm run build`, a Worker in `workers/` reads and saves, and the data lives in the D1 database `bokli`. Live since 2026-10-16; the laptop was retired on 2026-11-01.

- **Login:** Cloudflare Access (email PIN) in front of everything. The Worker verifies the signed Access assertion and maps the email to a `users` row through `user_emails`; login uses no passwords (the old `users.password_hash` column is unused).
- **Saves:** D1 has no interactive transactions, so each save is one native D1 batch that claims an operation key, checks guards and writes the result. A phone retrying a save it didn't hear back from gets the stored result instead of a second save.
- **Deploys:** only GitHub deploys, and only from a `vX.Y.Z` release tag on `main` that Katte creates (`docs/runbook-cloud.md`). The staging deploy was dropped on 2026-10-16 and came back on 2026-12-22, run after every merge (`docs/runbook-cloud.md`, Staging). Two GitHub settings that the repo cannot show carry this: the "Protect release tags" ruleset makes `v*` tags owner-only, and the `production` environment gives its secrets only to `v*` tags. The laptop's Cloudflare token cannot deploy. Loosen either setting and anyone who can push can deploy.

## Considered Options

- Keep the laptop server: rejected, a single home machine was the main risk to Mom's daily entry.
- A Next.js server on a paid host: rejected, costs money every month for one or two users, while static pages plus a Worker fit the free plan (an 8-hour soak test on a copy of the real data had no errors or CPU-limit kills).

## Consequences

- Month Close and history protections live in the database as SQL guards (`docs/cloudflare-month-locks.md`), so no write path can skip them.
- Restores use D1 Time Travel (7 days) and a nightly SQLite backup.
