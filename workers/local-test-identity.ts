import worker from "./index";
import type { WorkerEnv } from "./auth";

const LOCAL_TEST_ISSUER = "https://bokli-local-test.cloudflareaccess.com";
const realFetch = globalThis.fetch;

const localTestWorker = {
  fetch(request: Request, env: WorkerEnv & { LOCAL_TEST_JWKS: string }): Promise<Response> | Response {
    if (env.ACCESS_ISSUER !== LOCAL_TEST_ISSUER || env.APP_VERSION !== "local" || !env.LOCAL_TEST_JWKS) return new Response("Local test identity only", { status: 503 });
    globalThis.fetch = (input, init) =>
      new Request(input).url === `${LOCAL_TEST_ISSUER}/cdn-cgi/access/certs`
        ? Promise.resolve(new Response(env.LOCAL_TEST_JWKS, { headers: { "content-type": "application/json" } }))
        : realFetch(input, init);
    return worker.fetch(request, env);
  },
};

export default localTestWorker;
