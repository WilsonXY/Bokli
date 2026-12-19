# The Operator's typing always wins over server data

Saves and refreshes finish while the Operator may still be typing. We decided that nothing the app does by itself may overwrite or drop what she typed. The simpler alternative is to reload the server copy after every save, and it was rejected because it loses keystrokes. The price is a draft model with a baseline, a touched flag and a rebase step (`src/components/daily-sheet-draft.ts`).

- New page data for the same date only moves the baseline when the draft is touched or differs from it (`loadKeepsDraft`); an untouched, unchanged draft is rebuilt from the new data. A date change always reloads.
- `touched` is separate from the unsaved diff: an edit that lands back on the baseline (retyping "12.50" over "12.5") still counts, so a refresh cannot overwrite it.
- A save clears `touched` unless she typed during the flight, and opening a Cost Line never sets it. Otherwise figures changed on another device would turn her saved ones into "unsaved changes" she never made.
- When a save returns, each field she did not touch during the flight takes the saved value. If she touched the Cost Lines during the flight, every row stays as typed and only adopts saved ids where the content still matches, so the next save re-sends exactly what she changed.
- Inputs are disabled while saving, but a keystroke can still land in the same tick (queued event, IME commit, paste). So fields touched during the flight are tracked for its whole length (`DailySheetForm`, `ExpensesView`), and after an Operating Expense add only untouched fields are cleared.
- One mutation at a time in `DailySheetForm`: no save while a delete is pending (it would recreate the deleted day) and no delete during a save. The guard is a ref, not state, so a second tap in the same tick is refused too.
