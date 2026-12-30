import { env } from "cloudflare:test";
import { expect,it } from "vitest";
import { OPERATING_EXPENSE_TYPES } from "../../src/lib/vocab";
import { bigInteger,businessDate,businessMonth,flag,id,integer,nullable,oneOf,rowReader,sen,text } from "../rows";
const first=(sql:string)=>env.BOKLI_DB.prepare(sql).first();
const invalidRecord=expect.objectContaining({status:503,code:"invalidRecord"});
it("gives each listed column its kind and leaves out the rest",async()=>{
  const read=rowReader({id,total:bigInteger,sen,change:integer,note:nullable(text),closed:flag,role:oneOf(["Operator","Admin"]),empty:nullable(integer)});
  expect(read(await first("SELECT '7' AS id,CAST(9007199254740991 AS TEXT) AS total,'-5' AS sen,'-6' AS change,NULL AS note,1 AS closed,'Admin' AS role,NULL AS empty,'x' AS extra")))
    .toEqual({id:7,total:9007199254740991n,sen:-5,change:-6,note:null,closed:true,role:"Admin",empty:null});
});
it.each([["a required",text],["a nullable",nullable(text)]])("refuses a row without %s column, so a misspelled name in the SQL never reaches a screen as a blank",async(_name,kind)=>{
  const row=await first("SELECT 'rent' AS noet");
  expect(()=>rowReader({note:kind})(row)).toThrow(invalidRecord);
});
it("refuses a JSON null where a row belongs as a broken record",()=>{
  expect(()=>rowReader({note:nullable(text)})(null)).toThrow(invalidRecord);
});
it("refuses an integer read without CAST AS TEXT, because D1 hands it over as a number already rounded above 2^53",async()=>{
  const row=await first("SELECT 9007199254740993 AS sen");
  expect(row).toEqual({sen:9007199254740992});
  for(const kind of [integer,bigInteger,id,sen,nullable(integer)]) expect(()=>rowReader({sen:kind})(row)).toThrow(invalidRecord);
  expect(()=>rowReader({sen:integer})({sen:1200})).toThrow(invalidRecord);
});
it.each([[id,"0"],[integer,"12.5"],[integer,""],[sen,"12.5"],[flag,2],[flag,"1"],[flag,null],[text,null],[text,5],[oneOf(["Operator","Admin"]),"Owner"]])("refuses a value of the wrong kind #%#",(kind,value)=>{
  expect(()=>rowReader({value:kind})({value})).toThrow(invalidRecord);
});
it("keeps an amount above 2^53 a money refusal instead of a broken record",()=>{
  for(const kind of [integer,bigInteger,id,sen]) for(const amount of ["9007199254740992","9007199254740993","-9007199254740992","9223372036854775807"])
    expect(()=>rowReader({sen:kind})({sen:amount}),amount).toThrow(expect.objectContaining({name:"MoneyRangeError"}));
});
it.each([["note read as an Operating Expense type",oneOf(OPERATING_EXPENSE_TYPES),"'stall A'"],["month read as a date",businessDate,"'2026-01'"],["date read as a month",businessMonth,"'2026-01-02'"],["note read as a month",businessMonth,"'rent'"]])(
  "refuses a %s, so a wrong name in the SQL never reaches a screen",async(_name,kind,sql)=>{
  const row=await first(`SELECT ${sql} AS value`);
  expect(()=>rowReader({value:kind})(row)).toThrow(invalidRecord);
});
it("still reads an old row dated on a day that does not exist, because a date column promises only its shape",async()=>{
  const read=rowReader({date:businessDate,month:businessMonth});
  expect(read(await first("SELECT '2024-02-31' AS date,'2024-02' AS month"))).toEqual({date:"2024-02-31",month:"2024-02"});
});
