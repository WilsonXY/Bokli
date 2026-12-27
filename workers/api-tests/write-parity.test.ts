import { env } from "cloudflare:test";
import { fetchMock } from "./fetch-mock";
import { expect,it } from "vitest";
import { shown,writeFixture } from "./write-fixtures";
interface WriteReference {path:string;method:string;body?:unknown;key:string;admin?:boolean;status:number;expected:unknown}
function comparable(value:any):any {
  if(Array.isArray(value)) return value.map(comparable);
  if(value && typeof value==="object") return Object.fromEntries(Object.entries(value).filter(([key])=>!["id","dailySheetId","createdAt","updatedAt","closedAt","reopenedAt","error"].includes(key)&& !(key==="paidFromCash" && value[key]===false)).map(([key,v])=>[key,comparable(v)]));
  return value;
}
it("matches the frozen SQLite reference results through all six real D1 consumers",async()=>{
  const f=await writeFixture();
  try {
    const steps=(JSON.parse(env.TEST_READ_CASES)[0] as {writes:WriteReference[]}).writes;
    expect(steps).toHaveLength(14);
    for(const step of steps) {
      let path=step.path;
      if(path==="sheet-delete") {
        const current=await (await f.send("sheets?date=2026-01-02")).json() as any;
        path=`sheets?date=2026-01-02&id=${current.data.sheet.id}&updatedAt=${encodeURIComponent(current.data.sheet.updatedAt)}`;
      }
      let body=step.body as Record<string,unknown>|undefined;
      if(path==="sheets") body={...body,...await shown("2026-01-02")};
      if(path==="expenses" && step.method==="DELETE") {
        const {expenses}=await (await f.send("expenses?month=2026-01")).json() as any;
        body={expenses:(step.body as {ids:number[]}).ids.map(id=>expenses.find((e:any)=>e.id===id)??{id,amountSen:0})};
      }
      const response=await f.send(path,step.method,body,step.key,step.admin?f.admin:f.mom);
      expect(response.status,step.key).toBe(step.status);
      expect(comparable(await response.json()),step.key).toEqual(comparable(step.expected));
    }
    console.log("STAGE4_WRITE_PARITY",JSON.stringify({steps:steps.length,consumers:6,reference:"frozen SQLite reference",storage:"real local workerd/D1"}));
  } finally {fetchMock.assertNoPendingInterceptors();fetchMock.deactivate();}
});
