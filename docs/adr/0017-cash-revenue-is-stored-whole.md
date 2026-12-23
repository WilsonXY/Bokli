# Cash Revenue is stored whole; the cash left in the box is derived

Sometimes the Operator pays a Cost Line with cash from today's cash box. The cash she counts at closing is then short by that amount, and entering both would count the cost twice. She ticks such a Cost Line, and the form adds it back. We decided that `daily_sheets.cash_sen` keeps meaning Cash Revenue, the total, and that Cash Left is worked out when a sheet loads: Cash Revenue minus the ticked Cost Lines. So the Dashboard, Gross Profit, Net Profit and Month Close read the same column as before, old Daily Sheets need no conversion, and saving a sheet again never adds the amount twice.

- The Worker refuses a save whose Cash Revenue is less than its ticked Cost Lines, so Cash Left can never be negative.
- The tick is part of what makes a Cost Line unique ([ADR-0011](0011-record-identity-and-merging.md)). Merging a ticked line into an unticked one would lose or invent an add-back.
- TnG Revenue needs none of this: she reads the total received from the TnG app, which paying a cost does not reduce.
- A save receipt records the tick only when it is set, so a save sent by an older page still matches its own receipt.
- A page loaded before this change shows Cash Revenue as the cash figure and does not send the tick. Its save keeps Cash Revenue and every total right but clears the tick. Ticking that line again means lowering the cash figure to Cash Left too; the form shows the resulting Cash Revenue before she saves.
- The same holds the other way round, for a new page talking to a Worker rolled back to before this change: it ignores the tick. We accept that instead of adding version checks, because no figure goes wrong and a rollback is rare and short; the runbook says what to do.

## Considered Options

- Storing Cash Left and adding the ticked Cost Lines in every read: rejected, each query and closed month would have to know about it, and one that forgot would be wrong without anyone noticing.
- Storing both figures: rejected, they could disagree.
