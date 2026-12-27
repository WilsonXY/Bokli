# Cost Lines and Operating Expenses merge by category and note

A Daily Sheet holds at most one Cost Line per Cost Category, note and whether it was paid from today's cash ([ADR-0017](0017-cash-revenue-is-stored-whole.md)): lines with the same key are summed into one. An Operating Expense is likewise unique per month, type and note. The database enforces the key with unique indexes, so no write path can skip it. Changing the key later means a migration over real records.

- `groupCostLines` (`src/lib/cost-line-group.ts`) is the only merge rule, shared by the form and the Worker's sheet save. A null, empty or whitespace-only note all mean "no note". A sum past the safe-integer range throws `CostLineAmountOverflowError` instead of clamping, so a merge never changes what she entered.
- The indexes compare the note as stored, so the Worker stores notes trimmed, with blank as NULL. SQLite treats NULLs as distinct in a UNIQUE index, so rows without a note get a separate partial unique index (`src/db/schema.ts`).
- The SQL blank-note check (`notBlank`) trims exactly space, tab, LF, VT, FF and CR, all of which `String.prototype.trim()` also strips, so the database never rejects a note the Worker accepted.
- `src/lib/vocab.ts` is the single source for Cost Categories and Operating Expense types, but the CHECK constraints keep literal IN-lists so generated migration SQL never changes. `src/lib/vocab.test.ts` keeps the two in step.
