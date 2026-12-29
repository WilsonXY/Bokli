# Runbook: Bokli on Cloudflare

Cloudflare Workers Free ($0): static pages + the Worker in `workers/` + D1 database `bokli`.
Live at bokli.ktte.me since 2026-10-16. The laptop app was retired on 2026-11-01; its final
database is kept in `~/backups/bokli-laptop-retired-2026-11-01/` and on Google Drive
(`Bokli/DB Backup/bokli-laptop-final-2026-11-01.db`).

Commands below need the Cloudflare token in the environment:

```bash
export CLOUDFLARE_API_TOKEN="$(cat ~/.config/bokli/cloudflare-staging.token)"
export CLOUDFLARE_ACCOUNT_ID="$(cat ~/.config/bokli/cloudflare-account-id)"
```

Run them from `~/projects/bokli-cloud`, a checkout of `main` used only for the cloud.
Before each use, bring it to the latest `main`: `git -C ~/projects/bokli-cloud pull --ff-only && (cd ~/projects/bokli-cloud && npm ci)`.

## Deploy a new version

Only GitHub deploys (`.github/workflows/deploy-cloud.yml`); the local token cannot.
- **Staging:** every push to `main` that passes the other CI jobs goes to https://bokli-staging.ktte.me (the
  `staging` job in `.github/workflows/ci.yml`), see [Staging](#staging).
- **Production:** merge the PR, then create a release tag `vX.Y.Z` on `main` (GitHub → Releases → Draft a new
  release → new tag). The workflow checks the tag is on `main`, that CI passed on that commit (check, build,
  deploy-scripts, d1-foundation, browser-flows, staging; if CI is still running, wait for it and re-run the deploy; tag a
  commit whose CI ran, usually the latest `main`, because a newer push can cancel an older commit's CI), and
  that the database has no steps that commit lacks (so an older commit can still be released if no database step
  came after it). The tag and CI checks run first; then the run waits for the `production` environment's rules
  (your approval and the 15-minute timer, which starts when the wait starts, not when you approve).
  A run that is still waiting holds back the next release until you approve or cancel it. Then it applies new database steps, deploys, checks bokli.ktte.me still points to the Worker,
  and calls `https://bokli.ktte.me/api/health` through the login, which must answer `ok` with the tag's version.
  The version also shows in Cloudflare (Workers & Pages → bokli → Deployments, message `vX.Y.Z <commit>`).
- **Health login (one-time setup; deploys stop until it is done):**
  1. Cloudflare Zero Trust → Access → Service credentials (older dashboards: Service Auth) → Service Tokens →
     Create service token, name `bokli-deploy-health`. Copy the Client ID and Client Secret now: the secret is
     shown only once. With an expiry date, deploys stop at the Access check after it; make a new token then.
  2. Access → Applications → the bokli.ktte.me application → Policies → add a policy: action **Service Auth**,
     Include → Service Token → `bokli-deploy-health`.
  3. GitHub → Settings → Environments → production → Environment secrets: add `CF_ACCESS_CLIENT_ID` (ends in
     `.access`) and `CF_ACCESS_CLIENT_SECRET`.

  The deploy passes the Client ID to the Worker, which lets that token read only `/api/health`.
- **Discord:** "Bokli is deploying vX.Y.Z" goes out just before anything in production changes, and the run ends by
  posting its outcome to the Discord channel (green live, red not
  deployed or not verified, orange if database steps may have run but the deploy did not finish), linking to the run.
  The webhook is the `DISCORD_WEBHOOK_URL` secret in GitHub → Settings → Environments → production; without it
  the run only warns. A release stopped by the tag or CI checks posts nothing, because it never reaches the
  `production` environment that holds the webhook: GitHub shows (and emails) the failed run. A leaked webhook can only post there: delete it in Discord and set a new one.
- **Try a change first:** `npm run cloud:local` (local Worker and database, fake data), or the
  dev preview.
- **Undo a bad deploy:** Cloudflare → Workers & Pages → bokli → Deployments → the previous version → Rollback.
  Don't roll back below v1.3.3: older versions refuse the deploy's health token, so the next release tag
  stops at its Access check ("did not pass the health token"). If you did, roll forward to v1.3.3 or later first.
  Rolling back below database step `0014` (the "Paid from today's cash" tick): every total stays right, but a day saved
  until you roll forward loses its ticks. Ask Mom not to edit until then, and to reload the page afterwards.
  To tick such a Cost Line again she must also lower the cash figure to Cash Left, or Cash Revenue comes out too high.
- **Worker secrets** (`ACCESS_ALLOWED_EMAILS`, `HEALTHCHECK_URL`): Workers & Pages → bokli → Settings →
  Variables and Secrets.

## Staging

https://bokli-staging.ktte.me is the Worker `bokli-staging` with its own database `bokli-staging-fake` (fake data
only), on the same Cloudflare account as production. After each
merge the `staging` job:

1. refuses to go on if the config or the database looks like production's;
2. applies new database steps to what the previous run left behind, as production will (`scripts/staging-db.mjs
   prepare`; if a step already on staging was replaced before a release, it starts over from an empty database and the run
   shows a warning: that step was not tried on used data);
3. deploys, then resets the database to fresh fake data;
4. checks that the site asks for a login, then waits until `/api/health` and every JavaScript file come from this commit 10 times
   in a row (after a deploy some Cloudflare machines keep serving the old version for up to a minute);
5. runs the browser flows (phone size) one after another. Failed runs keep screenshots and video for 7 days.

A release tag deploys only if this job passed on its commit. Never tag a commit from before this job existed: a tag
runs the workflow of its own commit, so the check would be missing. To go back, use the dashboard's Rollback. If it failed for a passing reason, re-run the job.
Your own changes on staging last until its next run: a merge, a re-run or the weekly CI run. Never put real figures there.

### One-time setup (until it is done, the `staging` job fails and release tags are refused)

If the Worker `bokli-staging` is missing, first create one with that name from the dashboard's Hello World starter:
the deploy token can only be limited to a Worker that exists.

1. **Two test logins.** Cloudflare Zero Trust → Access → Service credentials → Service Tokens: create
   `bokli-staging-operator` and `bokli-staging-admin`. Copy each Client ID and Client Secret: a secret is shown once.
2. **Login on the site.** Access → Applications → self-hosted application for `bokli-staging.ktte.me` (whole site)
   with two policies: **Allow** your email, and **Service Auth** for exactly those two service tokens.
   Then add `bokli-staging.ktte.me` as a custom domain under Workers & Pages → bokli-staging → Domains (deploys don't
   add it), only once the login is saved. The application's Application Audience (AUD) tag must equal `env.staging.vars.ACCESS_AUD` in `workers/wrangler.json`.
3. **Deploy token.** Manage Account → Account API Tokens → create `bokli-staging-deploy`: Workers **Editor** on the
   single Worker `bokli-staging`, plus D1 Edit. Not the production token.
4. **Worker secret.** Workers & Pages → bokli-staging → Settings → Variables and Secrets: `ACCESS_ALLOWED_EMAILS`
   (type Secret: a deploy removes plain variables) must contain the email you sign in with, in lowercase.
5. **GitHub** → Settings → Environments → `staging`, limited to the `main` branch, with these environment secrets:
   `CLOUDFLARE_API_TOKEN` (step 3), `CLOUDFLARE_ACCOUNT_ID`, `STAGING_OWNER_EMAIL` (the email from step 4, in lowercase),
   `STAGING_OPERATOR_CLIENT_ID`, `STAGING_OPERATOR_CLIENT_SECRET`, `STAGING_ADMIN_CLIENT_ID` and
   `STAGING_ADMIN_CLIENT_SECRET` (step 1).

You sign in to staging as a third user with the Admin role; the test logins are Mom's and the Admin's stand-ins.

## Nightly backup

A laptop cron runs `scripts/cloud-backup.sh production` from `~/projects/bokli-cloud` at 1 a.m.
(log: `~/bokli-cloud-backup.log`). It keeps 14 daily SQLite copies in `~/bokli-cloud-backups/` and on
Google Drive, and posts the result to Discord. Moving it off the laptop: issue #82.

## Undo a bad change (Time Travel, last 7 days)

Restores the whole database to a moment; entries after that moment are lost, so note them first.

```bash
npx wrangler d1 time-travel restore BOKLI_DB --config workers/wrangler.json --env production --timestamp 2026-10-20T13:05:00Z
```

Drill on 2026-10-14 (staging): numbers EQUAL to the snapshot again in under a minute; saving afterwards worked.

## $0 test result (staging, 2026-10-14, 8 hours, 33 rounds)

453 Worker requests, 0 errors, 0 CPU-limit kills (1102), 0 double saves on retry. CPU median 8.6 ms,
99% 26.6 ms, max 31.6 ms: about a third of requests exceed the free plan's 10 ms and still pass on
Cloudflare's burst allowance. If 1102s ever appear, trim the heaviest routes (identity check, Month Close,
cold Daily Sheet load) before anything else.
