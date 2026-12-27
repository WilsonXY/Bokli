import { defineConfig } from "vitest/config";
import { assertLocalWorkerTestConfig } from "./safety";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
export default defineConfig(async () => {
 const { cloudflareTest, readD1Migrations } = await import("@cloudflare/vitest-pool-workers");
 const workers = {
      main: resolve("workers/index.ts"),
      remoteBindings: false,
      miniflare: {
        compatibilityDate: "2026-03-10",
        d1Databases: ["BOKLI_DB","BOKLI_RECOVERY_DB"],
        bindings: {
          TEST_READ_CASES: readFileSync(resolve("workers/api-tests/reference-cases.json"),"utf8"),
          TEST_MIGRATIONS: await readD1Migrations(resolve("drizzle")),
          ACCESS_ISSUER: "https://bokli-synthetic.cloudflareaccess.com",
          ACCESS_AUD: "synthetic-audience",
          ACCESS_ALLOWED_EMAILS: "mom@example.invalid,admin@example.invalid",
          ACCESS_HEALTH_SERVICE_ID: "synthetic-monitor.access",
          APP_VERSION: "stage3-synthetic",
        },
      },
    };
 assertLocalWorkerTestConfig(workers);
 return {plugins:[cloudflareTest(workers)],resolve:{alias:{"@":resolve("src")}},test:{include:["workers/api-tests/**/*.test.ts"],setupFiles:["workers/d1-tests/reset-storage.ts","workers/d1-tests/unfinished-calls.ts"]}};
});
