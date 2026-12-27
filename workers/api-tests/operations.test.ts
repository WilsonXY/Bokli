import { env } from "cloudflare:test";
import { fetchMock } from "./fetch-mock";
import { expect, it } from "vitest";
import { adminActor, daily, expense, operationFixture, shown, writeFixture } from "./write-fixtures";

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
  await expect(f.run("sheet.save", {...daily,cashSen:1,...await shown()})).rejects.toMatchObject({status:409,code:"monthClosed"});
});

it("lets only the Admin reopen a Month Close", async () => {
  const f = await operationFixture();
  await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true});
  await expect(f.run("month.reopen", {month:"2026-01",reason:"recheck"})).rejects.toMatchObject({status:403,code:"forbidden"});
  expect(await f.run("month.reopen", {month:"2026-01",reason:"recheck"}, adminActor)).toMatchObject({status:200});
});

it("deletes a Daily Sheet from the string id and updatedAt a query string carries", async () => {
  const f = await operationFixture();
  const {body} = await f.run("sheet.save", daily);
  expect(await f.run("sheet.delete", {date:daily.date,id:String(body.sheet.id),updatedAt:body.sheet.updatedAt})).toMatchObject({status:200,body:{deleted:true}});
  expect(await env.BOKLI_DB.prepare("SELECT count(*) AS n FROM daily_sheets").first("n")).toBe(0);
});

it("refuses an Operating Expense add over HTTP without an Idempotency-Key, saving nothing", async () => {
  const w = await writeFixture();
  let reply: Response;
  try { reply = await w.send("expenses","POST",expense); fetchMock.assertNoPendingInterceptors(); }
  finally { fetchMock.deactivate(); }
  expect(reply.status).toBe(400);
  expect(await reply.json()).toMatchObject({code:"saveError"});
  for (const table of ["operating_expenses","cloud_operation_receipts"])
    expect(await env.BOKLI_DB.prepare(`SELECT count(*) AS n FROM ${table}`).first("n")).toBe(0);
});
