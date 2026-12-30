import type { ExecutionContext, ScheduledController } from "@cloudflare/workers-types";
import { ApiError } from "./api-error";
import { validateConfig, verifyAccess, lookupIdentity, withStagingTestIdentity, type WorkerEnv } from "./auth";
import { createD1Adapter } from "./d1";
import { readDailySheet, readMonthPage, readHistory, readSheetDates } from "./reads";
import { MoneyRangeError } from "../src/lib/money";
import { CLOUD_API_PREFIX, cloudOperations, type ApiErrorCode } from "../src/lib/cloud-contract";
import { DrizzleQueryError } from "drizzle-orm";
import { mutate, status, WriteError, type Operation } from "./writes";
function json(value: unknown, status=200) {
  return Response.json(value,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
const worker = {
  /** Dead-man ping: database answers -> ping; otherwise ping /fail. Healthchecks alerts when pings stop. */
  async scheduled(_controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    if (!env.HEALTHCHECK_URL) return;
    let ok = false;
    try { await env.BOKLI_DB.prepare("SELECT 1").first(); ok = true; } catch (error) { console.error(error); }
    ctx.waitUntil(fetch(ok ? env.HEALTHCHECK_URL : `${env.HEALTHCHECK_URL}/fail`, { signal: AbortSignal.timeout(10_000) }).then(() => undefined, () => undefined));
  },
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    try {
      const allowedEmails = validateConfig(env);
      const verified = await verifyAccess(request,env);
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/health" && !url.search && !url.hash &&
        verified.common_name === env.ACCESS_HEALTH_SERVICE_ID && verified.sub === "" && verified.email === undefined) {
        await env.BOKLI_DB.prepare("SELECT 1").first();
        return json({status:"ok",version:env.APP_VERSION});
      }
      const claims = withStagingTestIdentity(verified,env);
      if (claims.common_name !== undefined || url.pathname === "/api/health") throw new ApiError(403,"forbidden");
      const identity = await lookupIdentity(claims,env,allowedEmails);
      const page = url.pathname.slice(CLOUD_API_PREFIX.length+1);
      if (url.pathname !== `${CLOUD_API_PREFIX}/${page}` || !["identity","sheets","dashboard","expenses","close","history","sheet-dates","close/reopen","operations/status"].includes(page)) throw new ApiError(404,"notFound");
      const expectedActor = request.headers.get("X-Bokli-Actor-Id");
      if (expectedActor !== null && expectedActor !== String(identity.id)) throw new ApiError(403,"identityChanged");
      if (request.method !== "GET") {
        const operation = cloudOperations[`${request.method} ${page}`];
        if (!operation) throw new ApiError(405,"mutationNotSupported");
        const response = await mutate(request,env,identity,claims.email,operation);
        return json(response.body,response.status);
      }
      if (page === "close/reopen") throw new ApiError(405,"mutationNotSupported");
      if (page === "operations/status" || (page === "expenses" && url.searchParams.has("idempotencyKey"))) {
        const expense = page === "expenses";
        if ([...url.searchParams.keys()].some(k=>! (expense ? ["idempotencyKey"] : ["operation","operationId"]).includes(k)) || [...url.searchParams.keys()].some(k=>url.searchParams.getAll(k).length!==1)) throw new ApiError(400,"invalidQuery");
        const operation = expense ? "expense.add" : url.searchParams.get("operation");
        if (!Object.values(cloudOperations).includes(operation as Operation)) throw new ApiError(400,"invalidQuery");
        return json(await status(env,identity,operation as Operation,url.searchParams.get(expense?"idempotencyKey":"operationId")??""));
      }
      const parameter = page === "sheets"?"date":page === "identity"||page === "history"?undefined:"month";
      if ([...url.searchParams.keys()].some(key=>key!==parameter) || (parameter && (url.searchParams.getAll(parameter).length>1 || (url.searchParams.get(parameter)?.length??0)>10))) throw new ApiError(400,"invalidQuery");
      if (page === "identity") return json(identity);
      const db = createD1Adapter(env.BOKLI_DB);
      if (page === "sheets") return json(await readDailySheet(db,url.searchParams.get("date")??undefined));
      if (page === "dashboard" || page === "expenses" || page === "close") return json(await readMonthPage(db,page,identity,url.searchParams.get("month")??undefined));
      if (page === "history") return json(await readHistory(db));
      if (page === "sheet-dates") return json(await readSheetDates(db,url.searchParams.get("month")??""));
      throw new ApiError(404,"notFound");
    } catch (error) {
      // The supported adapter preserves D1's integer-overflow error as the query cause.
      const cause = error instanceof DrizzleQueryError ? error.cause : error;
      const integerOverflow = cause instanceof Error && /^D1_ERROR: integer overflow(?:: SQLITE_ERROR(?: \(extended: SQLITE_[A-Z_]+\))?)?$/.test(cause.message);
      const response = error instanceof WriteError ? json({error:error.error,code:error.code},error.status)
        : error instanceof MoneyRangeError || integerOverflow ? json({code:"moneyRange" satisfies ApiErrorCode},422)
        : json({code:error instanceof ApiError ? error.code : request.method === "GET" ? "readUnavailable" satisfies ApiErrorCode : "outcomeUnknown" satisfies ApiErrorCode},error instanceof ApiError ? error.status : 503);
      if (response.status >= 500) { if (error instanceof DrizzleQueryError) console.error(error.query, error.cause); else console.error(error); }
      return response;
    }
  },
};

export default worker;
