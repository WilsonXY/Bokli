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

  it("emits out/_headers matching public/_headers during npm run build", () => {
    fs.rmSync(outHeadersPath, { force: true });
    execFileSync("npm", ["run", "build"], {
      cwd: root,
      stdio: "pipe",
      env: { ...process.env, NODE_ENV: "production" },
    });
    expect(fs.readFileSync(outHeadersPath, "utf8")).toBe(fs.readFileSync(publicHeadersPath, "utf8"));
    expect(fs.readdirSync(outAssetsDir).length).toBeGreaterThan(0);
  }, 120_000);
});
