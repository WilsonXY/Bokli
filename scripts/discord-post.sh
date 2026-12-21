#!/usr/bin/env bash
set -u
TITLE="$1" DESCRIPTION="$2" COLOR="$3"
[[ ${DISCORD_WEBHOOK_URL:-} =~ ^https://discord(app)?\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$ ]] ||
  { echo "::warning::No Discord message: DISCORD_WEBHOOK_URL is missing or not a Discord webhook URL (docs/runbook-cloud.md)"; exit 0; }
rc=0
code=$(jq -nc --arg t "$TITLE" --arg d "$DESCRIPTION" --arg u "$RUN_URL" --argjson c "$COLOR" \
  '{embeds: [{title: $t[:256], description: $d, url: $u, color: $c}]}' |
  curl -q -s --max-time 15 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
    --data-binary @- -K <(printf 'url = "%s"\n' "$DISCORD_WEBHOOK_URL")) || rc=$?
[[ $rc == 0 && $code == 2?? ]] || echo "::warning::Discord message not sent (curl exit $rc, HTTP ${code:-none})"
