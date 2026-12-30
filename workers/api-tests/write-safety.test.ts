import { env } from "cloudflare:test";
import { fetchMock } from "./fetch-mock";
import { beforeEach,afterEach,expect,it,onTestFinished,vi } from "vitest";
import { writeFixture,shown,daily,expense,records,instrument } from "./write-fixtures";
let f:Awaited<ReturnType<typeof writeFixture>>;
beforeEach(async()=>{f=await writeFixture();});
afterEach(()=>{fetchMock.assertNoPendingInterceptors();fetchMock.deactivate();});
it("accepts one of three competing first saves of a day and keeps it intact",async()=>{
  const submissions=[1,2,3].map(n=>({...daily,cashSen:n*1000,costLines:[{category:"gas",amountSen:n*100,note:`save-${n}`},{category:"restock",amountSen:n*200}]}));
  const replies=await Promise.all(submissions.map((b,n)=>f.send("sheets","POST",b,`save-${n}`)));
  expect(replies.map(r=>r.status).sort()).toEqual([201,409,409]);
  const bodies=await Promise.all(replies.map(r=>r.json())) as any[];
  expect(bodies.filter(b=>b.code==="sheetChanged")).toHaveLength(2);
  const current=await (await f.send("sheets?date="+daily.date)).json() as any;
  expect(current.data).toEqual(bodies.find(b=>b.sheet));
});
it("gives every save of a day a strictly later timestamp",async()=>{
  const stamps:string[]=[];
  for(let n=0;n<4;n++) stamps.push((await (await f.send("sheets","POST",{...daily,...await shown(),cashSen:n},`stamp-${n}`)).json() as any).sheet.updatedAt);
  expect(stamps.slice(1)).toEqual([...new Set(stamps.slice(1))].sort());
  expect(new Set(stamps).size).toBe(4);
});
it("refuses a save that still shows a day deleted and entered again, even at the same Worker clock time",async()=>{
  await f.send("sheets","POST",daily,"first");
  const workerClock=Date.now()+60_000;
  vi.useFakeTimers({toFake:["Date"],now:workerClock});
  onTestFinished(()=>{vi.useRealTimers();});
  const edited=(await (await f.send("sheets","POST",{...daily,...await shown(),cashSen:2000},"edit")).json() as any).sheet;
  expect(edited.updatedAt).toBe(new Date(workerClock).toISOString());
  expect((await f.send(`sheets?${new URLSearchParams({date:daily.date,id:String(edited.id),updatedAt:edited.updatedAt})}`,"DELETE",undefined,"delete")).status).toBe(200);
  expect((await f.send("sheets","POST",{...daily,cashSen:5000},"again")).status).toBe(201);
  const stale=await f.send("sheets","POST",{...daily,updatedAt:edited.updatedAt,cashSen:100},"stale");
  expect([stale.status,(await stale.json() as any).code]).toEqual([409,"sheetChanged"]);
  expect(await env.BOKLI_DB.prepare("SELECT cash_sen FROM daily_sheets").first("cash_sen")).toBe(5000);
});
it("normalizes receipt payloads and rejects changed-body reuse without writes",async()=>{
  const original=await f.send("expenses","POST",{...expense,note:"  rent  "},"normalized");
  expect(original.status).toBe(201);
  expect((await f.send("expenses","POST",{...expense,note:"rent"},"normalized")).status).toBe(200);
  const before=await records();
  expect((await f.send("expenses","POST",{...expense,note:"rent",amountSen:1},"normalized")).status).toBe(400);
  expect(await records()).toEqual(before);
});
it("accepts one of concurrent changed-body same-key adds and rejects the other",async()=>{
  const responses=await Promise.all([f.send("expenses","POST",expense,"changed-race"),f.send("expenses","POST",{...expense,amountSen:1},"changed-race")]);
  expect(responses.map(r=>r.status).sort()).toEqual([201,400].sort());
  const accepted=await responses.find(r=>r.status===201)!.json() as any;
  expect(await env.BOKLI_DB.prepare("SELECT amount_sen FROM operating_expenses").first("amount_sen")).toBe(accepted.expense.amountSen);
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM cloud_operation_receipts").first("count(*)")).toBe(1);
});
it("rechecks mapped permission inside the committed write batch",async()=>{
  const revoked=instrument(env.BOKLI_DB,async(statements)=>{await env.BOKLI_DB.prepare("UPDATE users SET role='Operator' WHERE id=2").run();return statements;});
  expect((await f.send("expenses","POST",expense,"revoked-at-commit",f.admin,revoked.binding)).status).toBe(403);
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM operating_expenses").first("count(*)")).toBe(0);
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM cloud_operation_receipts").first("count(*)")).toBe(0);
});
it("compares the shown amount inside the committed batch, so an Operating Expense that grows just before it is not deleted",async()=>{
  const {expense:shownExpense}=await (await f.send("expenses","POST",expense,"grows")).json() as any;
  const grown=instrument(env.BOKLI_DB,async(statements)=>{await env.BOKLI_DB.prepare("UPDATE operating_expenses SET amount_sen=amount_sen+1").run();return statements;});
  const reply=await f.send("expenses","DELETE",{expenses:[{id:shownExpense.id,amountSen:shownExpense.amountSen}]},"stale-delete",f.mom,grown.binding);
  expect([reply.status,(await reply.json() as any).code]).toEqual([409,"expenseChanged"]);
  expect(await env.BOKLI_DB.prepare("SELECT amount_sen FROM operating_expenses").first("amount_sen")).toBe(1201);
});
it("scopes replay/status to current mapped identity and enforces Admin on reopen status",async()=>{
  await f.send("expenses","POST",expense,"shared");
  expect(await (await f.send("expenses?idempotencyKey=shared","GET",undefined,undefined,f.admin)).json()).toEqual({saved:false});
  const other=await f.send("expenses","POST",expense,"shared",f.admin);
  expect([other.status,((await other.json()) as any).code]).toEqual([409,"operationConflict"]);
  expect(await env.BOKLI_DB.prepare("SELECT amount_sen FROM operating_expenses").first("amount_sen")).toBe(1200);
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM cloud_operation_receipts").first("count(*)")).toBe(1);
  expect((await f.send("operations/status?operation=month.reopen&operationId=shared")).status).toBe(403);
  await env.BOKLI_DB.prepare("DELETE FROM user_emails WHERE user_id=1").run();
  expect((await f.send("expenses?idempotencyKey=shared")).status).toBe(403);
  expect((await f.send("expenses","POST",expense,"shared")).status).toBe(403);
});
it("denies a persisted Mom operation after the signed caller switches to Admin",async()=>{
  await f.send("expenses","POST",expense,"account-switch");
  const headers={"X-Bokli-Actor-Id":"1"};
  const responses=await Promise.all([
    f.send("expenses?idempotencyKey=account-switch","GET",undefined,undefined,f.admin,env.BOKLI_DB,headers),
    f.send("expenses","POST",expense,"account-switch",f.admin,env.BOKLI_DB,headers),
  ]);
  expect(responses.map(r=>r.status)).toEqual([403,403]);
  expect(await env.BOKLI_DB.prepare("SELECT amount_sen FROM operating_expenses").first("amount_sen")).toBe(1200);
});
it("preserves explicit legacy receipts after deletion/close and never guesses ownership",async()=>{
  const result={id:41,...expense,createdAt:"2026-01-02 00:00:00",updatedAt:"2026-01-02 00:00:00",merged:false,alreadySaved:false};
  await env.BOKLI_DB.prepare("INSERT INTO operating_expense_add_requests(idempotency_key,month,type,amount_sen,note,result) VALUES ('historical','2026-01','rental',1200,NULL,?)").bind(JSON.stringify(result)).run();
  const before=await records();
  expect((await f.send("expenses","POST",expense,"historical")).status).toBe(409);
  expect((await f.send("expenses?idempotencyKey=historical")).status).toBe(409);
  expect(await records()).toEqual(before);
  await env.BOKLI_DB.prepare("INSERT INTO legacy_expense_receipt_owners VALUES ('historical',1)").run();
  expect((await f.send("close","POST",{month:expense.month,cashOnHandSen:0,tngOnHandSen:0,confirmEmpty:true},"historical-close")).status).toBe(201);
  const replay=await f.send("expenses","POST",expense,"historical");
  expect(replay.status).toBe(200);expect(await replay.json()).toMatchObject({expense:{...result,alreadySaved:true},alreadySaved:true});
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM operating_expenses").first("count(*)")).toBe(0);
  expect(await (await f.send("expenses?idempotencyKey=historical")).json()).toMatchObject({saved:true});
  expect(await (await f.send("expenses?idempotencyKey=historical","GET",undefined,undefined,f.admin)).json()).toEqual({saved:false});
  expect((await f.send("expenses","POST",expense,"historical",f.admin)).status).toBe(409);
});
it("keeps a scoped accepted expense result if an older unscoped key is later imported",async()=>{
  const response=await f.send("expenses","POST",expense,"later-import");
  const accepted=await response.json() as any;
  await env.BOKLI_DB.prepare("INSERT INTO operating_expense_add_requests(idempotency_key,month,type,amount_sen,note,result) VALUES ('later-import','2026-01','rental',1,NULL,?)").bind(JSON.stringify({...accepted.expense,amountSen:1})).run();
  const replay=await f.send("expenses","POST",expense,"later-import");
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({expense:{amountSen:1200},alreadySaved:true});
});
it("checks maintenance at commit and keeps status/replays usable during maintenance",async()=>{
  await f.send("sheets","POST",daily,"before-maintenance");
  const proxy=instrument(env.BOKLI_DB,async(s)=>{await env.BOKLI_DB.prepare("UPDATE cloud_write_guard SET maintenance=1 WHERE id=1").run();return s;});
  expect((await f.send("sheets","POST",{...daily,...await shown(),cashSen:5000},"race-maintenance",f.mom,proxy.binding)).status).toBe(503);
  expect(await env.BOKLI_DB.prepare("SELECT cash_sen FROM daily_sheets").first("cash_sen")).toBe(1200);
  expect(await (await f.send("operations/status?operation=sheet.save&operationId=race-maintenance")).json()).toEqual({saved:false});
  expect((await f.send("sheets","POST",daily,"before-maintenance")).status).toBe(201);
});
it("resolves committed lost responses and precommit timeout with the same durable request",async()=>{
  const lost=instrument(env.BOKLI_DB,undefined,()=>{throw new Error("test transport lost after commit");});
  const response=await f.send("expenses","POST",expense,"lost-response",f.mom,lost.binding);
  expect(response.status).toBe(503);expect(await response.json()).toMatchObject({code:"outcomeUnknown"});
  expect(await (await f.send("expenses?idempotencyKey=lost-response")).json()).toMatchObject({saved:true,result:{expense:{amountSen:1200}}});
  expect((await f.send("expenses","POST",expense,"lost-response")).status).toBe(200);
  const timeout=instrument(env.BOKLI_DB,async()=>{throw new Error("test precommit timeout 1102");});
  expect((await f.send("expenses","POST",expense,"precommit",f.mom,timeout.binding)).status).toBe(503);
  expect(await (await f.send("expenses?idempotencyKey=precommit")).json()).toEqual({saved:false});
  expect((await f.send("expenses","POST",expense,"precommit")).status).toBe(200);
  expect(await env.BOKLI_DB.prepare("SELECT amount_sen FROM operating_expenses").first("amount_sen")).toBe(2400);
});
it("never treats overflow-like words in an unknown committed-response error as rollback",async()=>{
  const lost=instrument(env.BOKLI_DB,undefined,()=>{throw new Error("Unknown transport context includes integer overflow words");});
  const response=await f.send("expenses","POST",expense,"misleading-error",f.mom,lost.binding);
  expect(response.status).toBe(503);expect(await response.json()).toMatchObject({code:"outcomeUnknown"});
  expect(await (await f.send("expenses?idempotencyKey=misleading-error")).json()).toMatchObject({saved:true,result:{expense:{amountSen:1200}}});
});
it.each([
  ["D1_ERROR: BOKLI_SHEET_CHANGED: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)",409,"sheetChanged"],
  ["D1_ERROR: BOKLI_MONTH_LOCKED: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)",409,"monthClosed"],
  ["D1_ERROR: integer overflow: SQLITE_ERROR (extended: SQLITE_ERROR)",422,"moneyRange"],
  ["D1_ERROR: BOKLI_SHEET_CHANGED: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER) after commit",503,"outcomeUnknown"],
  ["D1_ERROR: integer overflow: SQLITE_ERROR (extended: SQLITE_ERROR) after commit",503,"outcomeUnknown"],
])("reads the error text of Cloudflare's own D1: %s",async(message,status,code)=>{
  const refused=instrument(env.BOKLI_DB,async()=>{throw new Error(message);});
  const response=await f.send("sheets","POST",daily,"real-d1",f.mom,refused.binding);
  expect([response.status,(await response.json() as any).code]).toEqual([status,code]);
});
it.each([
  ["date","INSERT INTO daily_sheets(date) VALUES ('2026-02-30')"],
  ["month","INSERT INTO operating_expenses(month,type,amount_sen) VALUES ('2026-13','rental',1)"],
  ["sen","INSERT INTO daily_sheets(date,cash_sen) VALUES ('2026-01-03',1.5)"],
  ["Gross Profit","INSERT INTO month_closes(month,revenue_sen,daily_cost_sen,gross_sen,operating_sen,net_sen) VALUES ('2026-01',3,1,1,0,1)"],
])("answers a plain refusal, not an unknown outcome, when the database refuses a bad %s",async(_name,statement)=>{
  const before=await records();
  const bad=instrument(env.BOKLI_DB,async(statements)=>[statements[0],env.BOKLI_DB.prepare(statement),...statements.slice(1)]);
  const response=await f.send("sheets","POST",daily,"bad-value",f.mom,bad.binding);
  expect([response.status,(await response.json() as any).code]).toEqual([400,"saveError"]);
  expect(await records()).toEqual(before);
});
it("replays an accepted sheet after deletion and later close without recreating it",async()=>{
  const original=await (await f.send("sheets","POST",daily,"historical-save")).json() as any;
  expect((await f.send(`sheets?date=${daily.date}&id=${original.sheet.id}&updatedAt=${encodeURIComponent(original.sheet.updatedAt)}`,"DELETE",undefined,"delete-historical")).status).toBe(200);
  expect((await f.send("close","POST",{month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,confirmEmpty:true},"close-after-delete")).status).toBe(201);
  const replay=await f.send("sheets","POST",daily,"historical-save");expect(replay.status).toBe(201);expect(await replay.json()).toEqual(original);
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM daily_sheets").first("count(*)")).toBe(0);
  expect(await env.BOKLI_DB.prepare("SELECT count(*) FROM month_close_events").first("count(*)")).toBe(1);
});
it("rejects cross-origin, missing CSRF, bad content type, service writes and unsupported methods",async()=>{
  const before=await records();
  const headers:Record<string,string>[]=[{Origin:"https://other.invalid"},{Origin:""},{"X-Bokli-Api-Generation":""},{"Content-Type":"text/plain"},{"Sec-Fetch-Site":"cross-site"}];
  for(const extra of headers)
    expect((await f.send("sheets","POST",daily,"security",f.mom,env.BOKLI_DB,extra)).status).toBeGreaterThanOrEqual(400);
  for(const method of ["PUT","PATCH"] ) expect((await f.send("sheets",method,daily,"security")).status).toBe(405);
  expect(await records()).toEqual(before);
});
it("logs the cause of a 503 for Workers Logs, and not an ordinary 4xx",async()=>{
  const logged=vi.spyOn(console,"error").mockImplementation(()=>{});
  try {
    const lost=instrument(env.BOKLI_DB,undefined,()=>{throw new Error("test transport lost after commit");});
    expect((await f.send("expenses","POST",expense,"logged",f.mom,lost.binding)).status).toBe(503);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({message:"test transport lost after commit"}));
    logged.mockClear();
    expect((await f.send("expenses","POST",{...expense,amountSen:1},"logged")).status).toBe(400);
    expect(logged).not.toHaveBeenCalled();
  } finally { logged.mockRestore(); }
});
it("logs a failed read's SQL and D1 error but not its parameters",async()=>{
  await env.BOKLI_DB.prepare("DROP TABLE daily_sheets").run();
  const logged=vi.spyOn(console,"error").mockImplementation(()=>{});
  try {
    expect((await f.send("sheets?date=2026-01-15")).status).toBe(503);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("daily_sheets"),expect.objectContaining({message:expect.stringContaining("no such table")}));
    expect(JSON.stringify(logged.mock.calls.map(c=>c.map(String)))).not.toContain("2026-01-15");
  } finally { logged.mockRestore(); }
});
