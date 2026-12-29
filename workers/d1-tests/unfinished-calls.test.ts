import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { unfinishedCalls } from "./unfinished-calls";

const db = env.BOKLI_TEST_DB;
it.each([
  ["a statement", () => db.prepare("SELECT 1").run()],
  ["a statement with values", () => db.prepare("SELECT ?").bind(1).first()],
  ["a batch", () => db.batch([db.prepare("SELECT 1")])],
  ["a batch in a session", () => db.withSession("first-primary").batch([db.prepare("SELECT 1")])],
  ["raw SQL", () => db.exec("SELECT 1")],
  ["a failing statement", () => db.prepare("SELECT * FROM missing").run().catch((error: unknown) => error)],
])("counts %s until it has finished", async (_name, start) => {
  const call = start();
  expect(unfinishedCalls()).toBeGreaterThan(0);
  await call;
  expect(unfinishedCalls()).toBe(0);
});

it.fails("fails a test that leaves a call running", () => { void db.prepare("SELECT 1").run(); });

it("does not blame the next test for it", () => { expect(unfinishedCalls()).toBe(0); });
