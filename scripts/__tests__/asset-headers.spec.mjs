import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const publicHeadersPath = path.join(root, "public/_headers");
const outDir = path.join(root, "out");

describe("static asset cache headers", () => {
  it("configures immutable private caching only for /assets/*", () => {
    const content = fs.readFileSync(publicHeadersPath, "utf8");
    const lines = content.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith("#"));
    expect(lines).toEqual([
      "/assets/*",
      "  Cache-Control: private, max-age=31536000, immutable",
    ]);
  });

  it("never answers a missing asset with a page, which browsers would keep for a year", () => {
    const config = fs.readFileSync(path.join(root, "workers/wrangler.json"), "utf8");
    expect(config).not.toMatch(/"not_found_handling"\s*:\s*"(?!none")/);
    expect(fs.existsSync(path.join(root, "public/_redirects"))).toBe(false);
  });

  it("gives every file in out/assets a content hash, so a changed file gets a new name", async () => {
    expect(fs.existsSync(path.join(root, "public/assets"))).toBe(false);
    expect(fs.readFileSync(path.join(root, "vite.config.ts"), "utf8")).not.toContain("FileNames");

    fs.rmSync(outDir, { recursive: true, force: true });
    await promisify(execFile)("npm", ["run", "build"], {
      cwd: root,
      env: { ...process.env, NODE_ENV: "production" },
      timeout: 290_000,
    });
    expect(fs.readFileSync(path.join(outDir, "_headers"), "utf8")).toBe(fs.readFileSync(publicHeadersPath, "utf8"));
    const assets = fs.readdirSync(path.join(outDir, "assets"));
    expect(assets).not.toEqual([]);
    expect(assets.filter((name) => !/-[\w-]{8}\.\w+$/.test(name))).toEqual([]);
  }, 300_000);
});
