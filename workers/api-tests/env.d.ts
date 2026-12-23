/// <reference types="@cloudflare/vitest-pool-workers/types" />
declare namespace Cloudflare {
  interface Env {
    BOKLI_DB: import("@cloudflare/workers-types").D1Database;
    BOKLI_RECOVERY_DB: import("@cloudflare/workers-types").D1Database;
    TEST_READ_CASES: string;
    ACCESS_ISSUER: string;
    ACCESS_AUD: string;
    ACCESS_ALLOWED_EMAILS: string;
    ACCESS_HEALTH_SERVICE_ID: string;
    APP_VERSION: string;
  }
}
