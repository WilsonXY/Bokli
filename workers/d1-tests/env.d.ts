/// <reference types="@cloudflare/vitest-pool-workers/types" />
declare namespace Cloudflare {
  interface Env {
    BOKLI_TEST_DB: import("@cloudflare/workers-types").D1Database;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
