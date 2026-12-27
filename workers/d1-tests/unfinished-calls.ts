import { env } from "cloudflare:test";
import { afterEach, expect } from "vitest";

type Method = (...args: unknown[]) => Promise<unknown>;
let unfinished = new Set<object>();

function count(client: object, names: string[]) {
  const prototype = Object.getPrototypeOf(client) as Record<string, Method>;
  for (const name of names) {
    const original = prototype[name];
    prototype[name] = async function (...args) {
      const callsOfThisTest = unfinished, call = {};
      callsOfThisTest.add(call);
      try { return await original.apply(this, args); } finally { callsOfThisTest.delete(call); }
    };
  }
}

const database = env.BOKLI_TEST_DB ?? env.BOKLI_DB;
count(database, ["batch", "exec"]);
count(database.withSession(), ["batch"]);
count(database.prepare("SELECT 1"), ["all", "first", "raw", "run"]);

export const unfinishedCalls = () => unfinished.size;

afterEach(() => {
  const left = unfinished.size;
  unfinished = new Set();
  expect(left, "database calls still running when the test ended").toBe(0);
});
