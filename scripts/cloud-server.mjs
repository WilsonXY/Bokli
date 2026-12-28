#!/usr/bin/env node
import { createRequire } from "node:module";
import path from "node:path";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

const wranglerRequire = createRequire(createRequire(import.meta.url).resolve("wrangler"));
const { Log, LogLevel, Miniflare } = wranglerRequire("miniflare");

const [config, script, state, port, publicOrigin] = process.argv.slice(2);
const { workerOptions } = unstable_getMiniflareWorkerOptions(config);

const server = new Miniflare({
  host: "127.0.0.1",
  port: Number(port),
  upstream: publicOrigin,
  defaultPersistRoot: path.join(state, "v3"),
  log: new Log(LogLevel.INFO, { prefix: "wrangler" }),
  workers: [
    {
      name: "arrivals",
      compatibilityDate: workerOptions.compatibilityDate,
      modules: true,
      script: `export default { fetch(request, env) {
        console.log("[received] " + JSON.stringify({ at: Date.now(), method: request.method, url: request.url }));
        return env.BOKLI.fetch(request);
      } }`,
      serviceBindings: { BOKLI: "bokli" },
    },
    { ...workerOptions, name: "bokli", modules: true, scriptPath: script },
  ],
});
await server.ready;
