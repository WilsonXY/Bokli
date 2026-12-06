# The client translates error codes, never English prose

The Worker used to answer refusals in English, and the client matched substrings to pick a message. Two unrelated errors both contained "note is required", so an Operating Expense error showed the Reconciliation message. Now every refusal carries a stable `code`, and the client translates the code.

- `API_ERROR_CODE_TO_KEY` (`src/lib/i18n.tsx`) is the only place a server code becomes user-facing text. `notFound` and `futureDate` map to the generic save error on purpose rather than inventing a message. A `null` entry means the code has no message of its own yet.
- `translateApiError` still falls back to matching the English text for errors without a code, and for codes with no translation (mapped to `null` or unknown); [#129](https://github.com/WilsonXY/Bokli/issues/129) tracks removing it.
- `src/lib/cloud-contract.ts` lists every code the Worker can send; `src/lib/i18n.tsx` must say how each is shown.
