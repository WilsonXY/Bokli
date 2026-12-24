import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const publicHeadersPath = path.join(root, "public/_headers");
const outHeadersPath = path.join(root, "out/_headers");
const outAssetsDir = path.join(root, "out/assets");
const expectedCacheControl = "private, max-age=31536000, immutable";
const htmlEntryPaths = [
  "/",
  "/index.html",
  "/dashboard",
  "/dashboard.html",
  "/expenses",
  "/expenses.html",
  "/close",
  "/close.html",
  "/settings",
  "/settings.html",
];

function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^\s/.test(rawLine)) {
      current = { pattern: trimmed, headers: [] };
      rules.push(current);
      continue;
    }
    if (!current) throw new Error(`Header without path pattern: ${rawLine}`);
    if (trimmed.startsWith("!")) continue;
    const colon = trimmed.indexOf(":");
    if (colon === -1) throw new Error(`Malformed header line: ${rawLine}`);
    current.headers.push([trimmed.slice(0, colon).trim().toLowerCase(), trimmed.slice(colon + 1).trim()]);
  }
  return rules;
}

function matchesHeaderPattern(pattern, pathname) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/:[A-Za-z0-9_]+/g, "[^/]+")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(pathname);
}

function cacheControlValuesFor(rules, pathname) {
  return rules
    .filter((rule) => matchesHeaderPattern(rule.pattern, pathname))
    .flatMap((rule) => rule.headers)
    .filter(([name]) => name === "cache-control")
    .map(([, value]) => value);
}

describe("static asset cache headers", () => {
  it("configures immutable private caching for /assets/* without marking HTML entry paths immutable", () => {
    expect(fs.existsSync(publicHeadersPath)).toBe(true);
    const rules = parseHeadersFile(fs.readFileSync(publicHeadersPath, "utf8"));
    expect(rules.some((rule) => rule.pattern === "/assets/*")).toBe(true);
    expect(cacheControlValuesFor(rules, "/assets/index-abc123.js")).toEqual([expectedCacheControl]);
    expect(cacheControlValuesFor(rules, "/assets/index-abc123.css")).toEqual([expectedCacheControl]);

    for (const htmlPath of htmlEntryPaths) {
      for (const value of cacheControlValuesFor(rules, htmlPath)) {
        expect(value.toLowerCase()).not.toContain("immutable");
      }
    }
  });

  it("emits out/_headers matching public/_headers during npm run build", () => {
    fs.rmSync(outHeadersPath, { force: true });
    execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
    expect(fs.existsSync(outHeadersPath)).toBe(true);
    expect(fs.readFileSync(outHeadersPath, "utf8")).toBe(fs.readFileSync(publicHeadersPath, "utf8"));
    expect(fs.readdirSync(outAssetsDir).length).toBeGreaterThan(0);
  }, 120_000);
});
