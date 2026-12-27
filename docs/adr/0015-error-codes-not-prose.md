# The client translates error codes, never English prose

The Worker used to answer refusals in English, and the client matched substrings to pick a message. Two unrelated errors both contained "note is required", so an Operating Expense error showed the Reconciliation message. Now every refusal carries a stable `code`, and the client translates the code.

- `API_ERROR_CODE_TO_KEY` (`src/lib/i18n.tsx`) is where a code becomes user-facing text, and every code has an entry. One exception: a refused Daily Sheet save shows its own `sheetChanged` message, because the shared one says nothing was deleted. Codes she can do nothing special about (`notFound`, `futureDate` and others) map to the general save error on purpose rather than inventing a message.
- The client gives its own failures a code too (`src/lib/cloud-client.ts`): `network` when the connection failed before a save was sent, `saveError` when a failure carries no code, `outcomeUnknown` when a save got no clear answer. A 5xx on a save counts as no clear answer, so its own code (such as `maintenance`) is not shown. An unknown code shows the general save error; the English text is never read.
- `src/lib/cloud-contract.ts` lists every code the Worker can send; `src/lib/i18n.tsx` must say how each is shown.
