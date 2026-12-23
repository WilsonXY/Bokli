import { env, createScheduledController, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { fetchMock } from "./fetch-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../index";

const ping = "https://hc-ping.invalid";
beforeEach(()=>{fetchMock.activate();fetchMock.disableNetConnect();});
afterEach(()=>{fetchMock.assertNoPendingInterceptors();fetchMock.deactivate();});
async function run(extra: Record<string,unknown>) {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({cron:"*/5 * * * *"}),{...env,...extra} as never,ctx);
  await waitOnExecutionContext(ctx);
}
it("pings the health check after the database answers",async()=>{
  fetchMock.get(ping).intercept({method:"GET",path:"/check-id"}).reply(200,"OK");
  await run({HEALTHCHECK_URL:`${ping}/check-id`});
});
it("reports and logs a failure when the database does not answer",async()=>{
  fetchMock.get(ping).intercept({method:"GET",path:"/check-id/fail"}).reply(200,"OK");
  const logged=vi.spyOn(console,"error").mockImplementation(()=>{});
  try {
    await run({HEALTHCHECK_URL:`${ping}/check-id`,BOKLI_DB:{prepare:()=>{throw new Error("down");}}});
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({message:"down"}));
  } finally { logged.mockRestore(); }
});
it("does nothing without a configured health check (staging, tests)",async()=>{
  // The Worker swallows ping errors, so a stray fetch would not fail on its own.
  const fetchSpy=vi.spyOn(globalThis,"fetch");
  try { await run({HEALTHCHECK_URL:undefined}); expect(fetchSpy).not.toHaveBeenCalled(); }
  finally { fetchSpy.mockRestore(); }
});
