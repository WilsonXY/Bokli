#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

const CHECKS = [
  { name: "typecheck" },
  { name: "lint" },
  { name: "test:unit" },
  { name: "test:d1", neededFor: ["workers/", "drizzle/", "src/db/", "src/lib/"] },
  { name: "test:deploy", neededFor: ["workers/", "drizzle/", "scripts/"] },
  { name: "build" },
];
const KNOWN_PATHS = /^(src|workers|drizzle|scripts|docs)\/|\.md$/;

export function planChecks(files) {
  const unknown = files.find((file) => !KNOWN_PATHS.test(file));
  const runAll = !files.length ? "changed files unknown" : unknown && `${unknown} can affect anything`;
  const plan = CHECKS.map(({ name, neededFor }) => {
    if (runAll) return { name, run: true, reason: runAll };
    if (!neededFor) return { name, run: true, reason: "always needed" };
    const file = files.find((file) => neededFor.some((folder) => file.startsWith(folder)));
    return { name, run: Boolean(file), reason: file ? `${file} changed` : `no change in ${neededFor.join(", ")}` };
  });
  const deployTests = plan.find(({ name }) => name === "test:deploy").run;
  return plan.map((check) => (deployTests && check.name === "build" ? { ...check, run: false, reason: "test:deploy builds the app" } : check));
}

export function installIsCurrent(root) {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  try {
    const asked = read("package.json");
    const wanted = read("package-lock.json").packages;
    const installed = read("node_modules/.package-lock.json").packages;
    return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].every((kind) => isDeepStrictEqual(asked[kind], wanted[""][kind]))
      && Object.entries(wanted).every(([name, { integrity, optional }]) => !name || (installed[name] ? installed[name].integrity === integrity : optional))
      && Object.keys(installed).every((name) => name in wanted);
  } catch {
    return false;
  }
}

export function changedFiles(root, start = "origin/main") {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const base = git("merge-base", "--", start, "HEAD").trim();
  const diff = (...args) => git("diff", "--name-only", "--no-renames", "-z", ...args);
  const lists = [diff(base, "HEAD"), diff("--cached", base), diff(base), git("ls-files", "--others", "--exclude-standard", "-z")];
  return [...new Set(lists.join("").split("\0").filter(Boolean))];
}

function main(start) {
  const root = path.resolve(import.meta.dirname, "..");
  let files = [];
  try {
    files = changedFiles(root, start);
    console.log(`${files.length} changed files`);
  } catch (err) {
    console.log(`Cannot tell which files changed, so every check runs. ${err.message.trim()}`);
  }
  let failed;
  if (!installIsCurrent(root)) {
    console.log("\n==> npm ci (node_modules does not match package-lock.json)");
    if (spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" }).status !== 0) failed = "npm ci";
  }
  const report = planChecks(files).map(({ name, run, reason }) => {
    if (!run) return `skipped  ${name} (${reason})`;
    if (failed) return `NOT RUN  ${name} (stopped because ${failed} failed)`;
    console.log(`\n==> npm run ${name} (${reason})`);
    const { status, signal, error } = spawnSync("npm", ["run", name], { cwd: root, stdio: "inherit" });
    if (status === 0) return `passed   ${name}`;
    failed = name;
    return `FAILED   ${name} (${error?.message ?? signal ?? `exit code ${status}`})`;
  });
  console.log(`\n${report.join("\n")}`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]);
