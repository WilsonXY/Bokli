import { applyD1Migrations,env } from "cloudflare:test";
import { beforeEach,expect,it } from "vitest";
import { guardErrors,refusals } from "../writes";
beforeEach(()=>applyD1Migrations(env.BOKLI_DB,env.TEST_MIGRATIONS));
const neverHitBySaves=["BOKLI_AUDIT_IMMUTABLE","BOKLI_CLOSE_STATE_IMMUTABLE","BOKLI_CLOSE_STATE_IMMUTABLE: UNIQUE month_closes","BOKLI_EMPTY_REOPENED_AT","BOKLI_GUARD_IMMUTABLE","BOKLI_RECEIPT_IMMUTABLE"];
it("answers every refusal the migrated database can raise to a save, leaving out only the immutable-history codes (no save rewrites history) and BOKLI_EMPTY_REOPENED_AT (a reopen always stores its time)",async()=>{
  const triggers=(await env.BOKLI_DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger'").all<{sql:string}>()).results;
  const raised=triggers.flatMap(({sql})=>[...sql.matchAll(/\bRAISE\s*\((?:\s*\w+\s*,\s*'([^']*)'\s*\))?/gi)].map(([call,message])=>message??`unreadable ${call}`));
  expect([...new Set(raised)].sort()).toEqual([...Object.keys(refusals),...neverHitBySaves].sort());
});
it.each(Object.keys(guardErrors))("gets %s back from the database when guard() refuses with it, not the unknown-outcome error a missing WHEN branch gives",async(code)=>{
  await expect(env.BOKLI_DB.prepare("UPDATE cloud_write_guard SET check_code=? WHERE id=1").bind(code).run()).rejects.toThrow(`D1_ERROR: ${code}: SQLITE_CONSTRAINT`);
});
