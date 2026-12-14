# Integers cross D1 as text; dates are Kuala Lumpur wall time

[ADR-0004](0004-myr-minor-unit-money.md) keeps money as integer sen, but D1 hands SQL integers to JavaScript as numbers, which round above 2^53. So every SQL integer the Worker reads crosses the boundary as decimal text: `workers/reads.ts` and `workers/month-figures.ts` cast to TEXT in SQL (also inside `json_object`) and parse to bigint. A plain numeric read would look fine on today's amounts and fail silently later.

Dates are stored as TEXT `YYYY-MM-DD` and months as `YYYY-MM` in Asia/Kuala_Lumpur wall time (`src/db/schema.ts`), the stall's business day, not UTC timestamps. Changing either would mean migrating every stored record.
