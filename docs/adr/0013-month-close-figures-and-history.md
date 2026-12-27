# Month Close snapshots what it shows and keeps an append-only history

Follows [ADR-0002](0002-month-close-lock.md). A Month Close must snapshot exactly the figures the Operator reviewed, and its history must stay trustworthy after the move to cloud logins.

- Month Close and its previews share one query, `monthTotalsQuery` (`workers/month-figures.ts`). The Month Close and Operating Expenses pages preview it, and Month Close snapshots and re-checks it at commit, so the figures shown are the figures closed.
- `monthTotalsQuery` picks Daily Sheets by an indexed range covering every date that starts with the month, the same rows as `substr(date,1,7)`, which the month locks use. Do not narrow it to `-01` to `-31`: the schema does not check a date's shape, and a skipped Daily Sheet would be missing from a saved Month Close.
- `month_close_events` is append-only: one row per close, reopen and re-close, written in the same transaction as the `month_closes` change and never updated. `month_closes` holds only the current state.
- Events from before cloud logins have NULL `actor_user_id` and `actor_role`, and are never backfilled by guessing.
- `cash_on_hand_sen` and `tng_on_hand_sen` stay nullable, because closes made before Reconciliation existed have no on-hand figures. Do not add NOT NULL.
- A table rebuild of `daily_sheets` and `cost_lines` runs as one batch with foreign keys on. It drops the child before the parent, and reinstalls the month-lock triggers only after the rows and `sqlite_sequence` are restored (`src/db/month-lock-cases.ts`). Any later rebuild must do the same.
