import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { adminActor, daily, operationFixture } from "./write-fixtures";

it("saves a Daily Sheet once per key, replaying the stored result", async () => {
  const f = await operationFixture();
  const first = await f.run("sheet.save", daily, undefined, "same-key");
  expect(first).toMatchObject({status:201,replayed:false,body:{totalRevenueSen:1500,totalCostSen:250,grossProfitSen:1250}});
  const again = await f.run("sheet.save", daily, undefined, "same-key");
  expect(again).toMatchObject({status:201,replayed:true,body:first.body});
  expect(await env.BOKLI_DB.prepare("SELECT count(*) AS n FROM cost_lines").first("n")).toBe(1);
});

it("refuses a save into a closed month with the mapped guard error", async () => {
  const f = await operationFixture();
  await f.run("sheet.save", daily);
  await f.run("month.close", {month:"2026-01",cashOnHandSen:1250,tngOnHandSen:0,note:null});
  await expect(f.run("sheet.save", {...daily,cashSen:1})).rejects.toMatchObject({status:409,code:"monthClosed"});
});

it("lets only the Admin reopen a Month Close", async () => {
  const f = await operationFixture();
  await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true});
  await expect(f.run("month.reopen", {month:"2026-01",reason:"recheck"})).rejects.toMatchObject({status:403,code:"forbidden"});
  expect(await f.run("month.reopen", {month:"2026-01",reason:"recheck"}, adminActor)).toMatchObject({status:200});
});
