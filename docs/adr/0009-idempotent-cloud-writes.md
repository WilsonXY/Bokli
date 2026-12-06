# Cloud writes are idempotent, actor-scoped and replayed

A phone can lose the reply to a save after the write committed ([ADR-0007](0007-cloudflare-worker-d1.md)). We chose to never double count over never losing a deliberate repeat. Every cloud write carries a durable idempotency key, and the Worker answers a repeated key with the stored result instead of saving twice. The keys, receipts and headers below are a protocol between the stored browser state and the database, so changing them later strands saves already in flight.

- The client stores the key, body and actor id in browser storage before sending (`src/lib/cloud-client.ts`). After a lost or 5xx reply, `sendCloudWrite` (`src/lib/cloud-write.ts`) asks the status endpoint and retries at most once with the same key and body, then reports the outcome as unknown. It never treats a network error as a failure, because a lost reply says nothing about whether the write landed.
- Same input reuses its key; changed input gets a new one. Unconfirmed saves are kept for a day. A save that replaces a record (a date's Daily Sheet, a month's Month Close) keeps only the newest unconfirmed save for that record.
- Accepted cost: an identical repeat save within a day can be taken as a replay. A change made on another device between two saves (an Admin reopening the month) is not seen until the page refreshes.
- Keys are scoped to the actor and the operation. The client sends `X-Bokli-Actor-Id`. The Worker refuses a key another actor used (`BOKLI_OPERATION_CONFLICT`) and a retry after the login changed (`identityChanged`), so a key carried across accounts is never applied as someone else.
- Each write is one native D1 batch (`workers/writes.ts`): claim the key, check every guard, apply the change and read the response. A replay returns the stored receipt and never recomputes against later edits, closes or reopens. `cloud_operation_receipts` are never garbage collected.
- `cloud_write_guard.maintenance` is checked inside every write's transaction, so setting it stops all writers at once (backups, restores).
- `operating_expense_add_requests` has no foreign key to `operating_expenses`: a receipt must outlive a later delete of its expense, or a replay after the delete would add it again.
- Pre-cloud expense receipts get an owner in `legacy_expense_receipt_owners` only by explicit import, never by inference.
- All reads and writes use `/api/cloud-v1`, also after a rollback, with no fallback to the old `/api/*` routes. `X-Bokli-Api-Generation` is a compatibility marker, never authentication.
