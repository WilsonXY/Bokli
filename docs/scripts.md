# Scripts

What each script in `scripts/` does and how to run it. Deploys, backups and restores are in
[runbook-cloud.md](runbook-cloud.md); `AGENTS.md` covers `cloud-verify.mjs` and `dev-preview.sh`.
Usage moved here from the scripts' header comments ([ADR-0008](adr/0008-no-code-comments.md)).

## cloud-local.mjs

Runs the cloud build locally: static pages in `out/`, the Worker in `workers/` and a fresh local
D1 with synthetic data. No Cloudflare account, nothing remote. The D1 data lives in a temp folder
and is gone when the script stops.

```bash
npm run cloud:local -- [--port 8787] [--public-origin <url>] [--test-identity] [--no-build] [--prepare-in <dir>]
```

- Default: real Cloudflare Access. Needs `workers/.dev.vars` (never committed) with
  `ACCESS_ISSUER`, `ACCESS_AUD`, `ACCESS_ALLOWED_EMAILS`, `ACCESS_HEALTH_SERVICE_ID` and
  `APP_VERSION`. The seed maps the first allowed email to the Operator (mom) and the second to
  the Admin (katte). Put a Cloudflare tunnel with an Access app in front of `127.0.0.1:<port>`
  and pass its address, e.g. `--public-origin https://boklidev.ktte.me`, so writes accept that
  browser Origin.
- `--test-identity`: for automated local tests. Uses `workers/local-test-identity.ts`, which
  trusts only a key generated for this run; sign tokens with `signTestJwt()` for
  `mom@example.invalid` (Operator) or `admin@example.invalid` (Admin).
- `--test-identity --prepare-in <dir>`: builds, saves the seeded database and the Worker bundle in
  `<dir>`, and stops. `cloud-verify.mjs --prepared-in=<dir>` then starts from a copy of them, without
  building. CI uses it so six flows side by side don't each make their own.
- Ports: the server port stays fixed (`--port`, or 8787) and a taken one is an error. In
  `cloud-verify.mjs` it is picked automatically. If another program takes an automatic port before
  the server starts, it tries again with a new port, 4 starts at most. Several local servers can run
  side by side.
- It does not use `wrangler dev`, which passes each request through a second server and loses some
  that arrive about 5 seconds after the last one: a GET hangs, a save answers 503, or the server
  crashes ([#165](https://github.com/WilsonXY/Bokli/issues/165),
  [workers-sdk#14641](https://github.com/cloudflare/workers-sdk/issues/14641)). Instead `wrangler`
  bundles the Worker and reads `workers/wrangler.json`, and `cloud-server.mjs` serves the result with
  the `miniflare` that comes with `wrangler`. So after an edit in `workers/`, start it again; there is
  no debugger.
- The server stops with the script, also on Ctrl+C, a closed terminal (even with `nohup`) or a
  crash. Only a forced kill (`kill -9`) of the script leaves it running.

## cloud-verify.mjs

UI proof: starts `cloud-local.mjs --test-identity` on 127.0.0.1, runs one flow from
`scripts/cloud-flows/` while recording, and stops the server. Not a preview.

```bash
node scripts/cloud-verify.mjs <flow.mjs> [mom|katte] [--mobile] [--no-build] [--prepared-in=<dir>] [https://<staging>]
```

With a staging address it starts no server: it signs in through Cloudflare Access with the two test
logins in `STAGING_OPERATOR_CLIENT_ID`/`_SECRET` (mom) and `STAGING_ADMIN_CLIENT_ID`/`_SECRET` (katte).
The CI job `staging` runs it that way. The flows expect fresh data and this order: `tour`, `dashboard`,
`leave-unsaved`, `daily-sheet`, `expenses`, `month-close`.

The flow's default export receives `{ page, shot, openAs }`; `openAs(user)` returns a page signed
in as the other user (same recording folder). Evidence lands in
`.evidence/<sha>/cloud-<flow>-<user>[-390]/` (`flow.webm` and screenshots).

When a flow fails, the log also shows what the local server was doing, so a stalled or dead server
is not mistaken for a bug in Bokli:

- `WAITING:` each request without a full answer, how long it waited, and when the server logged a
  request with that method and address, counted from its start. If the page asked for the same
  address more than once, the line cannot tell which of those times belongs to it. A small negative
  time can still be this request: the script may notice its start slightly late.
- `SERVER:` whether a new request is answered (not checked after a timeout from outside), whether the
  server's main process still runs, and the machine's load.
- `SERVER LOG:` its last 40 lines. `[received]` marks a request arriving; the line with a status is its answer.

The figures the flows expect on the screens are worked out by hand from `seedSql` in `cloud-local.mjs`.
Change them together, and never copy them from what the app shows.

`skeletons.mjs` checks the Daily Sheet skeleton box for box, but the month pages' skeletons only for
the page header and where the content starts: their cards change height with language and data, so
Katte chose not to mirror every card.

## verify.mjs

```bash
npm run verify [-- <start-commit>]
```

Finds the files changed since `<start-commit>` (default: where the branch left `origin/main`), whether
committed, staged, unstaged or untracked, and runs the npm checks they need one after another. A path it
does not know, a config file, no changes at all or a git error means every check runs. The first failure
stops it. Which folder needs which check is the `CHECKS` table in the script. `build` is skipped when
`test:deploy` runs, which builds the app itself. When `node_modules` does not match `package.json` and
`package-lock.json`, it runs `npm ci` first.

## staging-db.mjs

Guards and resets the staging database (`env.staging` in `workers/wrangler.json`).

```bash
node scripts/staging-db.mjs prepare|reset [--local --persist-to <dir>]
```

- Both refuse if staging shares production's Worker or database in the config, or if the database
  has tables but not `staging_marker`, which the first `reset` of an empty database creates and later ones keep.
- `prepare` applies new database steps to the data already there. If staging has a step this checkout
  lacks (it was replaced before a release), it resets instead, or every later run would fail. It
  warns when the steps ran without used data.
- `reset` **drops every table**, applies `drizzle/` from the start and adds the
  same fake data as `cloud-local.mjs`. `STAGING_OWNER_EMAIL` becomes a third user with the Admin role.
- Both need `STAGING_OWNER_EMAIL`, in lowercase.
- Without `--local` it works on Cloudflare and needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## discord-post.sh

Posts one message to the Discord webhook in `DISCORD_WEBHOOK_URL`, linking to `RUN_URL`. A missing
webhook or failed post only warns, so it never fails a deploy.

```bash
bash scripts/discord-post.sh <title> <description> <colour number>
```

## check-migrations.mjs

Checks that `drizzle/` is internally consistent: every journal entry has its SQL file and
snapshot, every SQL file and snapshot is in the journal, and the snapshots form one
`prevId -> id` chain. `drizzle-kit generate` only diffs `schema.ts` against the newest snapshot,
so a commit that adds the snapshot but forgets the SQL file or the journal update would pass it
while the migrator never applies the change.

```bash
node scripts/check-migrations.mjs [drizzle-dir]   # default: ./drizzle
```

## Soak test: cloud-soak.mjs, cloud-tail.sh, cloud-soak-report.mjs

A $0 soak test replays a day of Mom's use against a deployed cloud copy, round after round with
idle gaps so the Worker starts cold, and logs every request.

```bash
node scripts/cloud-soak.mjs --base https://bokli-staging.ktte.me --hours 60 \
  [--gap 15-25] [--cookie-file ~/.config/bokli/staging-access-cookie] [--out ~/.cache/bokli-soak]
bash scripts/cloud-tail.sh <worker-name> <out-dir>
node scripts/cloud-soak-report.mjs [--out ~/.cache/bokli-soak]
```

- `cloud-soak.mjs` signs in through Cloudflare Access with the `CF_Authorization` cookie in
  `--cookie-file` (copied once from a logged-in browser). `--gap` is minutes between rounds. It
  writes only inside `TEST_MONTH`, which holds no real records. Never point it at production.
- `cloud-tail.sh` records every request the Worker handles (CPU ms, wall ms, outcome, URL,
  status) and reconnects if the tail drops. It reads the token and account from
  `~/.config/bokli/`, never from the command line.
- `cloud-soak-report.mjs` summarizes both: CPU per route from the tail plus the client's view
  (status codes, retries, 1102 pages). It prints a table and writes `summary.json`.

## cloud-backup.sh

The nightly off-Cloudflare copy of the cloud database. D1 Time Travel covers 7 days of
point-in-time restore; this keeps 14 daily SQLite files on Google Drive.

```bash
bash scripts/cloud-backup.sh [production|staging]
```

Config lives outside the repo in `~/.config/bokli/cloud-backup.env`: `REMOTE=<rclone path>` and an
optional `WEBHOOK_URL=<discord webhook>`. For tests: `BACKUP_REMOTE=<other path> NOTIFY=0
STAGING_DIR=<dir>`.

## cloud-route.sh

Checks or restores the Worker route that serves `bokli.ktte.me`. The laptop was retired on
2026-11-01, so without the route nothing answers. No DNS change.

```bash
bash scripts/cloud-route.sh status|on   # on: adds bokli.ktte.me/* -> Worker "bokli" if missing
```

It reads the token from `~/.config/bokli/cloudflare-staging.token` unless `CLOUDFLARE_API_TOKEN` is set (the
GitHub deploy job passes its own).

## dev-preview.sh

Serves a branch on the dev site (https://boklidev.ktte.me): the branch's local Worker
(`npm run cloud:local`) with fake data that resets on every preview, on 127.0.0.1:3000 behind
Cloudflare Access. It never touches the cloud database. One run at a time (lock); it refuses if
the dev folder has uncommitted work and only stops the preview it started. `BOKLI_DEV_DIR`
overrides the dev folder.

```bash
bash scripts/dev-preview.sh <branch-name>   # from any checkout
```
