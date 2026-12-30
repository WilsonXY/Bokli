import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminActor, momActor, operationFixture, shown } from "./write-fixtures";
import { createD1Adapter } from "../d1";
import { readDailySheet, readMonthPage } from "../reads";
import type { CloudReads } from "../../src/lib/cloud-contract";

const day = (date: string, costLines: unknown[] = [], cashSen = 1000, tngSen = 500) => ({date,updatedAt:null as string|null,cashSen,tngSen,costLines});
const line = (category: string, amountSen: unknown, note: unknown = null) => ({category,amountSen,note});
const count = async (table: string) => env.BOKLI_DB.prepare(`SELECT count(*) AS n FROM ${table}`).first("n");
afterEach(() => { vi.useRealTimers(); });

describe("Daily Sheet save", () => {
  it("uses the Kuala Lumpur date: today saves, tomorrow is futureDate", async () => {
    vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-01-01T16:30:00Z"));
    const f = await operationFixture();
    expect((await f.run("sheet.save", day("2026-01-02"))).status).toBe(201);
    await expect(f.run("sheet.save", day("2026-01-03"))).rejects.toMatchObject({status:400,code:"futureDate"});
  });

  it.each([["2026-13-01"],["2026-02-30"],["20260101"],[42]])("rejects the invalid date %j", async date => {
    const f = await operationFixture();
    await expect(f.run("sheet.save", day(date as string))).rejects.toMatchObject({status:400,code:"saveError"});
  });

  it("checks Cost Lines: category, note on other, positive safe integer sen", async () => {
    const f = await operationFixture();
    const refused = async (costLines: unknown[], code: string) =>
      expect(f.run("sheet.save", day("2026-01-02", costLines))).rejects.toMatchObject({status:400,code});
    await refused([line("snacks",100)], "saveError");
    await refused([line("other",100,"   ")], "otherNoteRequired");
    await refused([line("gas",0)], "invalidAmount");
    await refused([line("gas",-1)], "invalidAmount");
    await refused([line("gas",1.5)], "invalidAmount");
    await refused([line("gas",Number.MAX_SAFE_INTEGER+1)], "invalidAmount");
    await refused([line("gas",100,5)], "saveError");
    expect(await count("daily_sheets")).toBe(0);
  });

  it("allows zero revenue and refuses negative revenue", async () => {
    const f = await operationFixture();
    expect((await f.run("sheet.save", day("2026-01-02", [], 0, 0))).body.totalRevenueSen).toBe(0);
    await expect(f.run("sheet.save", day("2026-01-02", [], -5, 0))).rejects.toMatchObject({status:400,code:"invalidAmount"});
  });

  it("merges Cost Lines with the same category and note, blank notes counting as none", async () => {
    const f = await operationFixture();
    const {body} = await f.run("sheet.save", day("2026-01-02", [line("gas",100,null),line("gas",150,"  "),line("gas",7,"tank"),line("restock",40)]));
    expect(body.costLines.map((l: {category:string;amountSen:number;note:string|null}) => [l.category,l.amountSen,l.note]))
      .toEqual([["gas",250,null],["gas",7,"tank"],["restock",40,null]]);
    expect(body).toMatchObject({totalCostSen:297,totalRevenueSen:1500,grossProfitSen:1203});
  });

  it("keeps a Cost Line paid from today's cash apart from one that was not, as merging them would lose or invent an add-back", async () => {
    const f = await operationFixture();
    const paid = (amountSen: number) => ({...line("restock",amountSen),paidFromCash:true});
    const {body} = await f.run("sheet.save", day("2026-01-02", [paid(5000),line("restock",2000),paid(3000),{...line("restock",500),paidFromCash:false}], 50000, 20000));
    const shape = (l: {category:string;amountSen:number;paidFromCash:boolean}) => [l.category,l.amountSen,l.paidFromCash];
    expect(body.costLines.map(shape)).toEqual([["restock",8000,true],["restock",2500,false]]);
    expect(body).toMatchObject({sheet:{cashSen:50000},totalRevenueSen:70000,totalCostSen:10500,grossProfitSen:59500});
    const {data} = await readDailySheet(createD1Adapter(env.BOKLI_DB), "2026-01-02");
    expect(data!.costLines.map(shape)).toEqual([["restock",8000,true],["restock",2500,false]]);
    expect(data).toMatchObject({totalRevenueSen:70000,totalCostSen:10500,grossProfitSen:59500});
  });

  it("refuses Cash Revenue below the Cost Lines paid from today's cash, so Cash Left is never negative", async () => {
    const f = await operationFixture();
    const paid = [{...line("restock",8000),paidFromCash:true}];
    const refused = {status:400,code:"invalidAmount"};
    await expect(f.run("sheet.save", day("2026-01-02", paid, 7999))).rejects.toMatchObject(refused);
    await expect(f.run("sheet.save", {...day("2026-01-02", paid),cashSen:undefined})).rejects.toMatchObject(refused);
    await expect(f.run("sheet.save", day("2026-01-02", [{...line("gas",1),paidFromCash:1}]))).rejects.toMatchObject({status:400,code:"saveError"});
    expect(await count("daily_sheets")).toBe(0);
    expect((await f.run("sheet.save", day("2026-01-02", paid, 8000))).status).toBe(201);
  });

  it("keeps Cash Revenue whole when a page that does not know paidFromCash saves over a ticked line", async () => {
    const f = await operationFixture();
    await f.run("sheet.save", day("2026-01-02", [{...line("restock",8000),paidFromCash:true},line("restock",2000)], 50000));
    const {body} = await f.run("sheet.save", {date:"2026-01-02",...await shown("2026-01-02"),cashSen:50000,tngSen:20000,costLines:[line("restock",8000),line("restock",2000)]});
    expect(body).toMatchObject({sheet:{cashSen:50000,tngSen:20000},totalCostSen:10000,costLines:[{amountSen:10000,paidFromCash:false}]});
  });

  it("recognises a save sent before the app knew paidFromCash, as its receipt records the tick only when it is set", async () => {
    const f = await operationFixture();
    const before = day("2026-01-02", [line("gas",100)]);
    await f.run("sheet.save", before, momActor, "same-key");
    expect(await env.BOKLI_DB.prepare("SELECT payload FROM cloud_operation_receipts").first("payload"))
      .toBe('{"date":"2026-01-02","cashSen":1000,"tngSen":500,"costLines":[{"category":"gas","amountSen":100,"note":null}],"updatedAt":null}');
    expect(await f.run("sheet.save", {...before,costLines:[{...line("gas",100),paidFromCash:false}]}, momActor, "same-key")).toMatchObject({replayed:true});
  });

  it("replaces the whole sheet and keeps revenue that a save leaves out", async () => {
    const f = await operationFixture();
    await f.run("sheet.save", day("2026-01-02", [line("gas",100)]));
    const {body} = await f.run("sheet.save", {date:"2026-01-02",...await shown("2026-01-02"),tngSen:50,costLines:[line("restock",30)]});
    expect(body.sheet).toMatchObject({cashSen:1000,tngSen:50});
    expect(body.costLines).toHaveLength(1);
    expect(await count("daily_sheets")).toBe(1);
  });

  it("refuses a save that names another version of the day, or none, so no device undoes another's save unnoticed", async () => {
    const f = await operationFixture();
    const save = (updatedAt: unknown) => f.run("sheet.save", {...day("2026-01-02", [line("gas",1)], 7, 7), updatedAt});
    await expect(save("2026-01-02T00:00:00.000Z")).rejects.toMatchObject({status:409,code:"sheetChanged"});
    expect(await count("daily_sheets")).toBe(0);
    await f.run("sheet.save", day("2026-01-02"));
    for (const stale of [null, undefined, "2026-01-02T00:00:00.000Z"])
      await expect(save(stale)).rejects.toMatchObject({status:409,code:"sheetChanged"});
    for (const malformed of ["", 5, "x".repeat(101)])
      await expect(save(malformed)).rejects.toMatchObject({status:400,code:"saveError"});
    expect(await env.BOKLI_DB.prepare("SELECT cash_sen FROM daily_sheets").first("cash_sen")).toBe(1000);
    expect(await count("cost_lines")).toBe(0);
  });
});

describe("Login email", () => {
  it.each([[undefined],[null],[42],[""],["  "],["mom"],["mo m@example.invalid"],[["mom@example.invalid"]],["mom@example.invalid@example.invalid"]])("refuses %j as an unknown identity, saving nothing", async email => {
    const f = await operationFixture();
    await expect(f.run("sheet.save", day("2026-01-02"), {...momActor,email})).rejects.toMatchObject({status:403,code:"unknownIdentity"});
    expect(await count("cloud_operation_receipts")).toBe(0);
  });

  it("saves for a login email with capitals and outer spaces", async () => {
    const f = await operationFixture();
    expect((await f.run("sheet.save", day("2026-01-02"), {...momActor,email:" MOM@Example.Invalid "})).status).toBe(201);
  });
});

describe("Daily Sheet delete", () => {
  it("is notFound for a missing sheet and monthClosed in a closed month", async () => {
    const f = await operationFixture();
    await expect(f.run("sheet.delete", {date:"2026-01-02",id:"1",updatedAt:"x"})).rejects.toMatchObject({status:404,code:"notFound"});
    const {body} = await f.run("sheet.save", day("2026-01-02", [line("gas",100)]));
    await f.run("month.close", {month:"2026-01",cashOnHandSen:1400,tngOnHandSen:0,note:null});
    await expect(f.run("sheet.delete", {date:"2026-01-02",id:String(body.sheet.id),updatedAt:body.sheet.updatedAt}))
      .rejects.toMatchObject({status:409,code:"monthClosed"});
    expect(await count("cost_lines")).toBe(1);
  });

  it("refuses a malformed id or missing updatedAt", async () => {
    const f = await operationFixture();
    await expect(f.run("sheet.delete", {date:"2026-01-02",id:"0",updatedAt:"x"})).rejects.toMatchObject({status:400});
    await expect(f.run("sheet.delete", {date:"2026-01-02",id:"1",updatedAt:null})).rejects.toMatchObject({status:400});
  });
});

describe("Month Close", () => {
  async function january() {
    const f = await operationFixture();
    await f.run("sheet.save", day("2026-01-01", [line("gas",300)], 1000, 500));
    await f.run("expense.add", {month:"2026-01",type:"rental",amountSen:200,note:null});
    return f;
  }

  it("snapshots revenue, Daily Costs, Gross, Operating Expenses and Net in sen", async () => {
    const f = await january();
    const {status,body} = await f.run("month.close", {month:"2026-01",cashOnHandSen:1000,tngOnHandSen:0,note:null});
    expect(status).toBe(201);
    expect(body.close).toMatchObject({month:"2026-01",revenueSen:1500,dailyCostSen:300,grossSen:1200,operatingSen:200,netSen:1000,cashOnHandSen:1000,tngOnHandSen:0,reopenedAt:null});
    expect(body).toMatchObject({balanced:true,expectedSen:1000,actualSen:1000,differenceSen:0});
    expect(body.warning).toBeUndefined();
  });

  it("snapshots exactly the figures the Month Close and Operating Expenses pages preview, because those are what the Operator reviewed", async () => {
    const f = await january();
    await f.run("sheet.save", day("2026-01-09", [line("restock",1234),line("other",5,"ice")], 77, 0));
    const db = createD1Adapter(env.BOKLI_DB);
    const page = await readMonthPage(db, "close", momActor.identity, "2026-01") as CloudReads["close"];
    expect(await readMonthPage(db, "close", momActor.identity)).toEqual(page);
    expect((await readMonthPage(db, "expenses", momActor.identity, "2026-01") as CloudReads["expenses"]).summary).toEqual(page.financials);
    const {body} = await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:"short"});
    const {month,revenueSen,dailyCostSen,grossSen,operatingSen,netSen} = body.close;
    expect({month,revenueSen,dailyCostSen,grossSen,operatingSen,netSen}).toEqual(page.financials);
  });

  it("needs a note when Reconciliation doesn't balance, then only warns", async () => {
    const f = await january();
    await expect(f.run("month.close", {month:"2026-01",cashOnHandSen:900,tngOnHandSen:0,note:"  "}))
      .rejects.toMatchObject({status:400,code:"varianceNoteRequired"});
    expect(await count("month_closes")).toBe(0);
    expect(await count("month_close_events")).toBe(0);
    const {body} = await f.run("month.close", {month:"2026-01",cashOnHandSen:900,tngOnHandSen:0,note:" short 1 RM "});
    expect(body).toMatchObject({balanced:false,differenceSen:-100,close:{note:"short 1 RM"}});
    expect(body.warning).toMatch(/mismatch/);
  });

  it("refuses a second close, a bad month and a future month", async () => {
    vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-02-10T04:00:00Z"));
    const f = await january();
    await f.run("month.close", {month:"2026-01",cashOnHandSen:1000,tngOnHandSen:0,note:null});
    await expect(f.run("month.close", {month:"2026-01",cashOnHandSen:1000,tngOnHandSen:0,note:null})).rejects.toMatchObject({status:409,code:"monthClosed"});
    await expect(f.run("month.close", {month:"2026-1",cashOnHandSen:0,tngOnHandSen:0,note:null})).rejects.toMatchObject({status:400,code:"saveError"});
    await expect(f.run("month.close", {month:"2026-03",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true})).rejects.toMatchObject({status:400,code:"futureDate"});
  });

  it("closes a month with no Daily Sheets only when confirmed, as all zeros", async () => {
    const f = await operationFixture();
    await expect(f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null})).rejects.toMatchObject({status:400,code:"saveError"});
    expect(await count("month_closes")).toBe(0);
    const {body} = await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true});
    expect(body.close).toMatchObject({revenueSen:0,dailyCostSen:0,grossSen:0,operatingSen:0,netSen:0});
  });

  it("keeps past profit from changing silently: a closed month refuses edits until it is reopened with a reason", async () => {
    const f = await january();
    await expect(f.run("month.reopen", {month:"2026-01",reason:"x"}, adminActor)).rejects.toMatchObject({status:404,code:"notFound"});
    await f.run("month.close", {month:"2026-01",cashOnHandSen:1000,tngOnHandSen:0,note:null});
    await expect(f.run("sheet.save", day("2026-01-05"))).rejects.toMatchObject({status:409,code:"monthClosed"});
    await expect(f.run("expense.add", {month:"2026-01",type:"wages",amountSen:1,note:null})).rejects.toMatchObject({status:409,code:"monthClosed"});
    await expect(f.run("month.reopen", {month:"2026-01",reason:"  "}, adminActor)).rejects.toMatchObject({status:400,code:"reopenReasonRequired"});
    await expect(f.run("month.reopen", {month:"2026-01"}, adminActor)).rejects.toMatchObject({status:400,code:"reopenReasonRequired"});
    const {body} = await f.run("month.reopen", {month:"2026-01",reason:" recount "}, adminActor);
    expect(body.close).toMatchObject({reopenReason:"recount"});
    expect(body.close.reopenedAt).toEqual(expect.any(String));
    await expect(f.run("month.reopen", {month:"2026-01",reason:"again"}, adminActor)).rejects.toMatchObject({status:400,code:"saveError"});
    expect((await f.run("sheet.save", day("2026-01-05"))).status).toBe(201);
    expect(await env.BOKLI_DB.prepare("SELECT group_concat(action) AS a FROM (SELECT action FROM month_close_events ORDER BY id)").first("a")).toBe("close,reopen");
  });
});

describe("Active Month", () => {
  const sheet = (month: string) => ["sheet.save", day(`${month}-03`, [line("gas",Number(month.slice(5))*100)], Number(month.slice(5))*1000)] as const;
  const rental = (month: string) => ["expense.add", {month,type:"rental",amountSen:Number(month.slice(5))*10,note:null}] as const;
  const closed = (month: string) => ["month.close", {month,cashOnHandSen:0,tngOnHandSen:0,note:null,confirmEmpty:true}] as const;
  const sum = (amounts: number[]) => amounts.reduce((total, sen) => total + sen, 0);

  it.each([
    ["no data at all", [], undefined, "2026-06"],
    ["newest data is a Daily Sheet", [rental("2026-02"),closed("2026-03"),sheet("2026-04")], undefined, "2026-04"],
    ["newest data is an Operating Expense", [sheet("2026-02"),closed("2026-03"),rental("2026-04")], undefined, "2026-04"],
    ["newest data is a Month Close", [sheet("2026-02"),rental("2026-03"),closed("2026-04")], undefined, "2026-04"],
    ["only an Operating Expense", [rental("2026-04")], undefined, "2026-04"],
    ["only a Month Close", [closed("2026-04")], undefined, "2026-04"],
    ["only future data", [sheet("2026-07"),rental("2026-07"),closed("2026-08")], undefined, "2026-06"],
    ["future data after past data", [sheet("2026-04"),sheet("2026-07"),rental("2026-07"),closed("2026-08")], undefined, "2026-04"],
    ["a requested month", [sheet("2026-02"),rental("2026-02"),sheet("2026-04")], "2026-02", "2026-02"],
    ["a requested month without data", [sheet("2026-04")], "2026-03", "2026-03"],
    ["a requested future month", [sheet("2026-04"),sheet("2026-06"),sheet("2026-07")], "2026-07", "2026-06"],
    ["an invalid requested month", [sheet("2026-04"),rental("2026-04")], "2026-13", "2026-04"],
  ])("is the same for the month selector and the figures: %s", async (_name, writes, requested, expected) => {
    vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-08-10T04:00:00Z"));
    const f = await operationFixture();
    for (const [operation, input] of writes) await f.run(operation, input);
    vi.setSystemTime(new Date("2026-06-10T04:00:00Z"));
    const read = (page: "dashboard"|"expenses"|"close") => readMonthPage(createD1Adapter(env.BOKLI_DB), page, momActor.identity, requested);

    const dashboard = await read("dashboard") as CloudReads["dashboard"];
    expect(dashboard).toMatchObject({activeMonth:expected,tile:{month:expected}});
    expect(dashboard.trend.filter(d => !d.date.startsWith(expected))).toEqual([]);
    expect(sum(dashboard.trend.map(d => d.totalSen))).toBe(dashboard.tile.revenueSen);
    expect(sum(Object.values(dashboard.costByCategory))).toBe(dashboard.tile.dailyCostSen);

    const expenses = await read("expenses") as CloudReads["expenses"];
    expect(expenses).toMatchObject({activeMonth:expected,summary:{month:expected}});
    expect(expenses.expenses.filter(e => e.month !== expected)).toEqual([]);
    expect(sum(expenses.expenses.map(e => e.amountSen))).toBe(expenses.summary.operatingSen);

    expect(await read("close")).toMatchObject({activeMonth:expected,financials:{month:expected}});
  });
});

describe("Operating Expense add", () => {
  it("checks month, type, note on other and amount", async () => {
    vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-02-10T04:00:00Z"));
    const f = await operationFixture();
    const refused = async (input: Record<string,unknown>, code: string) =>
      expect(f.run("expense.add", {month:"2026-01",type:"rental",amountSen:100,note:null,...input})).rejects.toMatchObject({status:400,code});
    await refused({month:"2026-1"}, "saveError");
    await refused({month:"2026-03"}, "saveError");
    await refused({type:"petrol"}, "saveError");
    await refused({type:"other",note:" "}, "otherNoteRequired");
    await refused({amountSen:-1}, "invalidAmount");
    await refused({amountSen:1.5}, "invalidAmount");
    await refused({note:7}, "saveError");
    expect((await f.run("expense.add", {month:"2026-02",type:"rental",amountSen:0,note:null})).status).toBe(201);
    expect(await count("operating_expenses")).toBe(1);
  });

  it("uses the Kuala Lumpur month for the future-month check", async () => {
    vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-01-31T16:30:00Z"));
    const f = await operationFixture();
    expect((await f.run("expense.add", {month:"2026-02",type:"rental",amountSen:1,note:null})).status).toBe(201);
  });

  it("merges into the row with the same month, type and note, trimmed first because the unique index compares notes as stored", async () => {
    const f = await operationFixture();
    const first = await f.run("expense.add", {month:"2026-01",type:"utilities",amountSen:100,note:null});
    const merged = await f.run("expense.add", {month:"2026-01",type:"utilities",amountSen:50,note:"  "});
    expect(merged).toMatchObject({status:200,body:{merged:true,expense:{id:first.body.expense.id,amountSen:150}}});
    await f.run("expense.add", {month:"2026-01",type:"utilities",amountSen:5,note:"water"});
    await f.run("expense.add", {month:"2026-01",type:"utilities",amountSen:5,note:" water\n"});
    await f.run("expense.add", {month:"2026-01",type:"wages",amountSen:5,note:"water"});
    expect(await count("operating_expenses")).toBe(3);
  });
});

describe("Operating Expense delete", () => {
  it("deletes the given rows, ignores one already gone because deleting it undoes nothing, and refuses bad ids", async () => {
    const f = await operationFixture();
    const a = await f.run("expense.add", {month:"2026-01",type:"rental",amountSen:1,note:null});
    const b = await f.run("expense.add", {month:"2026-01",type:"wages",amountSen:1,note:null});
    expect((await f.run("expense.delete", {expenses:[a.body.expense,b.body.expense,{id:999,amountSen:1}]})).body).toEqual({deleted:2});
    await expect(f.run("expense.delete", {expenses:[]})).rejects.toMatchObject({status:400,code:"saveError"});
    await expect(f.run("expense.delete", {expenses:[{id:"abc",amountSen:1}]})).rejects.toMatchObject({status:400,code:"saveError"});
    await expect(f.run("expense.delete", {expenses:[null]})).rejects.toMatchObject({status:400,code:"saveError"});
    await expect(f.run("expense.delete", {expenses:[{id:a.body.expense.id}]})).rejects.toMatchObject({status:400,code:"invalidAmount"});
    await expect(f.run("expense.delete", {})).rejects.toMatchObject({status:400,code:"saveError"});
  });

  it("deletes none when any shown amount is out of date, the amount being all that can change on an Operating Expense", async () => {
    const f = await operationFixture();
    const add = async (type: string) => (await f.run("expense.add", {month:"2026-01",type,amountSen:100,note:null})).body.expense;
    const [rental, wages] = [await add("rental"), await add("wages")];
    await add("rental");
    await expect(f.run("expense.delete", {expenses:[rental,wages]})).rejects.toMatchObject({status:409,code:"expenseChanged"});
    expect(await count("operating_expenses")).toBe(2);
    expect((await f.run("expense.delete", {expenses:[{...rental,amountSen:200},wages]})).body).toEqual({deleted:2});
  });

  it("refuses rows in a closed month and deletes them after a reopen", async () => {
    const f = await operationFixture();
    const {body} = await f.run("expense.add", {month:"2026-01",type:"rental",amountSen:1,note:null});
    await f.run("month.close", {month:"2026-01",cashOnHandSen:0,tngOnHandSen:0,note:"x",confirmEmpty:true});
    await expect(f.run("expense.delete", {expenses:[body.expense]})).rejects.toMatchObject({status:409,code:"monthClosed"});
    await f.run("month.reopen", {month:"2026-01",reason:"fix"}, adminActor);
    expect((await f.run("expense.delete", {expenses:[body.expense]})).body).toEqual({deleted:1});
  });
});
