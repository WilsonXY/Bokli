import { env, reset } from "cloudflare:test";
import { beforeEach } from "vitest";

const databases = [env.BOKLI_TEST_DB, env.BOKLI_DB, env.BOKLI_RECOVERY_DB].filter(Boolean);

beforeEach(async () => {
  await Promise.all(databases.map((database) => database.prepare("SELECT 1").run()));
  await reset();
});
