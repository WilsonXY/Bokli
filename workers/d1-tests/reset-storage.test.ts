import { abortAllDurableObjects, env } from "cloudflare:test";
import { expect, it } from "vitest";

it("leaves a table behind in a database that has stopped", async () => {
  await env.BOKLI_TEST_DB.prepare("CREATE TABLE leftover (id INTEGER)").run();
  await abortAllDurableObjects();
});

it("starts empty even though the previous test's database had stopped", async () => {
  const { results } = await env.BOKLI_TEST_DB.prepare("SELECT name FROM sqlite_master WHERE name = 'leftover'").all();
  expect(results).toEqual([]);
});
