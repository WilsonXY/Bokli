import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const publicHeadersPath = path.join(root, "public/_headers");
const outHeadersPath = path.join(root, "out/_headers");
const outAssetsDir = path.join(root, "out/assets");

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
    expect(config.match(/"not_found_handling".*/g)).toEqual(['"not_found_handling": "none"']);
  });

  it("keeps public/assets absent, because Vite copies public files without a content hash", () => {
    expect(fs.existsSync(path.join(root, "public/assets"))).toBe(false);
  });

  it("builds out/_headers and only content-hashed files in out/assets", () => {
    fs.rmSync(outHeadersPath, { force: true });
    execFileSync("npm", ["run", "build"], {
      cwd: root,
      stdio: "pipe",
      env: { ...process.env, NODE_ENV: "production" },
      timeout: 110_000,
    });
    expect(fs.readFileSync(outHeadersPath, "utf8")).toBe(fs.readFileSync(publicHeadersPath, "utf8"));
    const assets = fs.readdirSync(outAssetsDir);
    expect(assets).not.toEqual([]);
    expect(assets.filter((name) => !/-[\w-]{8}\.\w+$/.test(name))).toEqual([]);
  }, 120_000);
});
