import { env } from "cloudflare:test";
import { afterEach, expect } from "vitest";

type Method = (...args: unknown[]) => Promise<unknown>;
let unfinished = 0;

function count(client: object, names: string[]) {
  const prototype = Object.getPrototypeOf(client) as Record<string, Method>;
  for (const name of names) {
    const original = prototype[name];
    prototype[name] = async function (...args) {
      unfinished++;
      try { return await original.apply(this, args); } finally { unfinished--; }
    };
  }
}

const database = env.BOKLI_TEST_DB ?? env.BOKLI_DB;
count(database, ["batch", "exec"]);
count(database.withSession(), ["batch"]);
count(database.prepare("SELECT 1"), ["all", "first", "raw", "run"]);

export const unfinishedCalls = () => unfinished;

afterEach(() => { expect(unfinished, "database calls still running when the test ended").toBe(0); });
