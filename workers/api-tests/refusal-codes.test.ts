import { env } from "cloudflare:test";
import { expect,it } from "vitest";
import { guardErrors } from "../writes";
const refusals=env.TEST_MIGRATIONS.flatMap(({queries})=>queries).flatMap(query=>[...query.matchAll(/\bRAISE\s*\((?:\s*\w+\s*,\s*'([^':]*))?/gi)].map(([,code])=>code));
const neverHitBySaves=["BOKLI_AUDIT_IMMUTABLE","BOKLI_CLOSE_STATE_IMMUTABLE","BOKLI_EMPTY_REOPENED_AT","BOKLI_GUARD_IMMUTABLE","BOKLI_RECEIPT_IMMUTABLE"];
it("answers every refusal the database can raise to a save, leaving out only the immutable-history codes (no save rewrites history) and BOKLI_EMPTY_REOPENED_AT (a reopen always stores its time)",()=>{
  expect([...new Set(refusals)].sort()).toEqual([...Object.keys(guardErrors),...neverHitBySaves].sort());
});
