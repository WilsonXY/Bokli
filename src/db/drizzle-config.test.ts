import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("drizzle.config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("uses BOKLI_DB_PATH as the db url when set", async () => {
    const target = path.join(os.tmpdir(), "bokli-drizzle-test", "bokli.db");
    vi.stubEnv("BOKLI_DB_PATH", target);
    vi.resetModules();
    const { default: config } = await import("../../drizzle.config");
    expect(config).toMatchObject({ dbCredentials: { url: target } });
  });

  it("throws when BOKLI_DB_PATH is unset", async () => {
    vi.stubEnv("BOKLI_DB_PATH", undefined);
    vi.resetModules();
    await expect(import("../../drizzle.config")).rejects.toThrow(/BOKLI_DB_PATH is not set/);
  });
});
