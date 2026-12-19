# A write names what it replaces or deletes

Two devices can have the same record open. The last write used to win, so a Daily Sheet save or an Operating Expense delete could undo what another device had just saved, with nobody told ([#152](https://github.com/WilsonXY/Bokli/issues/152)). We decided that any action that replaces or deletes a record says which version its screen showed, and the Worker refuses it if that is no longer the stored one. The check is a guard in the same D1 batch as the write (`workers/writes.ts`), so nothing can change in between. The accepted cost: people editing the same record are sometimes told to reload.

- A Daily Sheet save sends the `updatedAt` on screen, or `null` for a day with none yet. A Daily Sheet delete already sent `id` and `updatedAt` ([ADR-0006](0006-daily-sheet-hard-delete.md)). Every save, the first one included, stamps `updatedAt` to the millisecond, so a day deleted and entered again within a second is still a different version.
- An Operating Expense delete sends the amount shown for each id, because the amount is all that can change on an existing one. If any differs, none is deleted. An id that is already gone is ignored: deleting it undoes nothing.
- Adding an Operating Expense only adds, and a Month Close recalculates from the latest figures, so neither names a version.
- Saving again after a refusal is refused too (Katte, 2026-12-19). The screen still shows the typed figures, so she cannot see what she would replace. She reloads, sees the other device's figures, and enters hers again if they are right.
- The version belongs to the figures on screen, not to the latest data fetched. A background refresh that keeps her typing ([ADR-0010](0010-operator-typing-wins.md)) moves the baseline but not the draft's `updatedAt` (`src/components/daily-sheet-draft.ts`), so it cannot make an outdated save work.
- Her own save is not another device. When a save's reply was lost and she then corrects the figures, the client first asks whether that save went through and names the version it left. The draft holds the key of that unconfirmed save (browser storage drops it on the next write to the same day), so it is forgotten as soon as other figures are on screen, and another tab can use it only after sending exactly the same figures itself.
- A Daily Sheet save without `updatedAt` gets `sheetChanged`, not a validation error. It comes from a page loaded before this rule, and that message tells her to reload, which fixes it. An Operating Expense delete from such a page gets the general error instead, because the old page has no text that fits.
- Both refusals raise the database guard `BOKLI_SHEET_CHANGED`; the Worker reports it as `expenseChanged` for an Operating Expense. The guard trigger knows only its registered codes, and a new one would need a migration of the production database.

## Considered Options

- Last write wins with a notice afterwards: rejected, the other device's figures are already gone.
- Letting a second press of Save overwrite: rejected, see above.
- Merging both devices' figures: rejected, two totals for the same day cannot be merged without asking her which is right.
