import type { D1Database } from "@cloudflare/workers-types";
import { applyD1Migrations,env } from "cloudflare:test";
import { beforeEach,expect,it } from "vitest";
import { momActor } from "./jwt-fixtures";
import { guardErrors,refusals,runOperation } from "../writes";
beforeEach(()=>applyD1Migrations(env.BOKLI_DB,env.TEST_MIGRATIONS));
const neverHitBySaves=["BOKLI_AUDIT_IMMUTABLE","BOKLI_CLOSE_STATE_IMMUTABLE","BOKLI_CLOSE_STATE_IMMUTABLE: UNIQUE month_closes","BOKLI_EMPTY_REOPENED_AT","BOKLI_GUARD_IMMUTABLE","BOKLI_RECEIPT_IMMUTABLE"];
const raisedBy=(sql:string)=>[...sql.matchAll(/\bRAISE\b(?:\s*\(\s*\w+\s*,\s*'([^']*)'\s*\))?/gi)].map(([call,message])=>message??`unreadable ${call}`);
it.each(["RAISE/* x */(ABORT,'BOKLI_X')","RAISE -- x\n(ABORT,'BOKLI_X')","RAISE(ABORT/* x */,'BOKLI_X')","RAISE(ABORT,'BOKLI_X'||NEW.id)","RAISE(ABORT,'BOKLI_''X')","RAISE(IGNORE)"])("counts %s as unreadable, so a refusal cannot hide from the check below",(call)=>{
  expect(raisedBy(`SELECT ${call};SELECT raise ( ABORT , 'BOKLI_Y' );`)).toEqual(["unreadable RAISE","BOKLI_Y"]);
});
it("answers every refusal the migrated database can raise to a save, leaving out only the immutable-history codes (no save rewrites history) and BOKLI_EMPTY_REOPENED_AT (a reopen always stores its time)",async()=>{
  const triggers=(await env.BOKLI_DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger'").all<{sql:string}>()).results;
  const raised=triggers.flatMap(({sql})=>raisedBy(sql));
  expect([...new Set(raised)].sort()).toEqual([...Object.keys(refusals),...neverHitBySaves].sort());
});
it.each(Object.keys(guardErrors))("gets %s back from the database when guard() refuses with it, not the unknown-outcome error a missing WHEN branch gives",async(code)=>{
  await expect(env.BOKLI_DB.prepare("UPDATE cloud_write_guard SET check_code=? WHERE id=1").bind(code).run()).rejects.toThrow(`D1_ERROR: ${code}: SQLITE_CONSTRAINT`);
});
it.each(Object.entries(refusals))("turns %s from the database into its own answer, which a key writeGuardError cannot read would never get",async(code,answer)=>{
  const refusing={withSession(){throw new Error(`D1_ERROR: ${code}: SQLITE_CONSTRAINT`);}} as unknown as D1Database;
  await expect(runOperation(refusing,momActor,"sheet.delete","key",{})).rejects.toMatchObject({status:answer![0],code:answer![1]});
});
