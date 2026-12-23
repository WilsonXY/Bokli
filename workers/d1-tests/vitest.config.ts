import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { assertLocalD1TestConfig } from "./safety";

export default defineConfig(async () => {
  const { cloudflareTest, readD1Migrations } = await import("@cloudflare/vitest-pool-workers");
  // No Wrangler config/account. The pool owns ephemeral, per-test storage.
  const workers = {
    remoteBindings: false,
    miniflare: {
      compatibilityDate: "2026-03-10",
      d1Databases: ["BOKLI_TEST_DB"],
      bindings: { TEST_MIGRATIONS: await readD1Migrations(resolve("drizzle")) },
    },
  };
  assertLocalD1TestConfig(workers);
  return {
    plugins: [cloudflareTest(workers)],
    test: {
      include: ["workers/d1-tests/**/*.test.ts"],
      setupFiles: ["workers/d1-tests/reset-storage.ts"],
    },
  };
});
