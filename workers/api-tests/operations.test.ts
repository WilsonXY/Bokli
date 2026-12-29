import { env } from "cloudflare:test";
import { fetchMock } from "./fetch-mock";
import { expect, it } from "vitest";
import { adminActor, daily, expense, momActor, operationFixture, records, shown, writeFixture } from "./write-fixtures";
import type { Operation } from "../writes";

it("saves a Daily Sheet once per key, replaying the stored result", async () => {
  const f = await operationFixture();
  const first = await f.run("sheet.save", daily, undefined, "same-key");
  expect(first).toMatchObject({status:201,replayed:false,body:{totalRevenueSen:1500,totalCostSen:250,grossProfitSen:1250}});
  const again = await f.run("sheet.save", daily, undefined, "same-key");
  expect(again).toMatchObject({status:201,replayed:true,body:first.body});
  expect(await env.BOKLI_DB.prepare("SELECT count(*) AS n FROM cost_lines").first("n")).toBe(1);
});

it("refuses a key reused for different contents, changing nothing", async () => {
  const f = await operationFixture();
  const refusesReuse = async (operation: Operation, input: Record<string,unknown>, changed: Record<string,unknown>, actor = momActor) => {
    const key = `reused ${operation}`;
    const first = await f.run(operation, input, actor, key);
    const before = await records();
    await expect(f.run(operation, {...input,...changed}, actor, key), operation).rejects.toMatchObject({status:409,code:"operationConflict"});
    expect(await records(), operation).toEqual(before);
    return first;
  };
  const {sheet} = (await refusesReuse("sheet.save", daily, {cashSen:1})).body;
  await refusesReuse("sheet.delete", {date:daily.date,id:String(sheet.id),updatedAt:sheet.updatedAt}, {id:String(sheet.id+1)});
  const added = (await f.run("expense.add", expense)).body.expense;
  await refusesReuse("expense.delete", {expenses:[added]}, {expenses:[{...added,amountSen:1}]});
  await refusesReuse("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true}, {cashOnHandSen:1});
  await refusesReuse("month.reopen", {month:"2026-01",reason:"recheck"}, {reason:"another"}, adminActor);
});

it("refuses a save into a closed month with the mapped guard error", async () => {
  const f = await operationFixture();
  await f.run("sheet.save", daily);
  await f.run("month.close", {month:"2026-01",cashOnHandSen:1250,tngOnHandSen:0,note:null});
  await expect(f.run("sheet.save", {...daily,cashSen:1,...await shown()})).rejects.toMatchObject({status:409,code:"monthClosed"});
});

it("lets only the Admin reopen a Month Close, because hiding the button protects nothing", async () => {
  const f = await operationFixture();
  await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true});
  await expect(f.run("month.reopen", {month:"2026-01",reason:"recheck"})).rejects.toMatchObject({status:403,code:"forbidden"});
  expect(await f.run("month.reopen", {month:"2026-01",reason:"recheck"}, adminActor)).toMatchObject({status:200});
});

it("refuses to replay a reopen to an Admin who is now an Operator", async () => {
  const f = await operationFixture();
  await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true});
  const reopen = {month:"2026-01",reason:"recheck"};
  await f.run("month.reopen", reopen, adminActor, "reopen");
  expect(await f.run("month.reopen", reopen, adminActor, "reopen")).toMatchObject({status:200,replayed:true});
  await env.BOKLI_DB.prepare("UPDATE users SET role='Operator' WHERE id=2").run();
  await expect(f.run("month.reopen", reopen, {...adminActor,identity:{id:2,role:"Operator"}}, "reopen")).rejects.toMatchObject({status:403,code:"forbidden"});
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
