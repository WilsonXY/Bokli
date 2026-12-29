import { applyD1Migrations, env } from "cloudflare:test";
import { fetchMock } from "./fetch-mock";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import worker from "../index";
import type { WorkerEnv } from "../auth";
import { jwks, signingKey, token, type SigningKey } from "./jwt-fixtures";
let key: SigningKey;
const staging = {APP_VERSION:"staging-0f720d6",ACCESS_HEALTH_SERVICE_ID:"operator-id.access",ACCESS_TEST_SERVICE_IDS:"operator-id.access,admin-id.access"};
beforeAll(async()=>{key=await signingKey();});
beforeEach(async()=>{
  fetchMock.activate();
  await applyD1Migrations(env.BOKLI_DB,env.TEST_MIGRATIONS);
  await env.BOKLI_DB.batch([
    env.BOKLI_DB.prepare("INSERT INTO users(id,username,password_hash,role) VALUES (1,'mom','x','Operator'),(2,'katte','x','Admin')"),
    env.BOKLI_DB.prepare("INSERT INTO user_emails(email,user_id) VALUES ('operator@staging.invalid',1),('admin@staging.invalid',2)"),
  ]);
});
afterEach(()=>{fetchMock.assertNoPendingInterceptors();fetchMock.deactivate();});
async function ask(overrides: Partial<WorkerEnv>, service: string, path = "/api/cloud-v1/identity", init: RequestInit = {}, claims = {}) {
  const jwt=await token(key,{email:undefined,sub:"",common_name:service,...claims});
  const response=await worker.fetch(new Request(`https://synthetic.invalid${path}`,{...init,headers:{...init.headers,"Cf-Access-Jwt-Assertion":jwt}}),{...env,...overrides} as WorkerEnv);
  return {status:response.status,body:await response.json()};
}
it.each([["operator-id.access",{id:1,role:"Operator"}],["admin-id.access",{id:2,role:"Admin"}]])("staging signs the test login %s in as its fake user, because a browser test cannot read an emailed PIN",async(service,body)=>{
  jwks([key]);
  expect(await ask(staging,service)).toEqual({status:200,body});
});
it("a staging test login can save, and still reads health",async()=>{
  jwks([key]);
  const save=await ask(staging,"operator-id.access","/api/cloud-v1/expenses",{method:"POST",body:JSON.stringify({month:"2026-01",type:"rental",amountSen:500}),
    headers:{Origin:"https://synthetic.invalid","Content-Type":"application/json","X-Bokli-Api-Generation":"cloud-v1","Idempotency-Key":"staging-login-save"}});
  expect(save).toMatchObject({status:201});
  jwks([key]);
  expect(await ask(staging,"operator-id.access","/api/health")).toEqual({status:200,body:{status:"ok",version:staging.APP_VERSION}});
});
it("refuses a service login staging does not list",async()=>{
  jwks([key]);
  expect(await ask(staging,"other-id.access")).toEqual({status:403,body:{code:"forbidden"}});
});
it("refuses a listed service login that also claims a person",async()=>{
  jwks([key]);
  expect(await ask(staging,"operator-id.access",undefined,undefined,{sub:"someone",email:"mom@example.invalid"})).toEqual({status:403,body:{code:"forbidden"}});
});
it("refuses service logins on data when no test logins are configured",async()=>{
  jwks([key]);
  expect(await ask({...staging,ACCESS_TEST_SERVICE_IDS:undefined},"operator-id.access")).toEqual({status:403,body:{code:"forbidden"}});
});
it.each([
  ["a production version",{APP_VERSION:"v1.4.0"}],["the production placeholder",{APP_VERSION:"production"}],
  ["one login for both roles",{ACCESS_TEST_SERVICE_IDS:"operator-id.access,operator-id.access"}],
  ["a missing login",{ACCESS_TEST_SERVICE_IDS:"operator-id.access"}],["a malformed login",{ACCESS_TEST_SERVICE_IDS:"operator-id.access,admin"}],["an empty value",{ACCESS_TEST_SERVICE_IDS:""}],
])("answers nothing when test logins come with %s",async(_name,overrides)=>{
  expect(await ask({...staging,...overrides},"operator-id.access")).toEqual({status:503,body:{code:"invalidConfiguration"}});
});
