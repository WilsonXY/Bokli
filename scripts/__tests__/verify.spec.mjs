import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { changedFiles, installIsCurrent, planChecks } from "../verify.mjs";

const ALWAYS = ["typecheck", "lint", "test:unit", "build"];
const EVERYTHING = ["typecheck", "lint", "test:unit", "test:d1", "test:deploy"];
const chosen = (files) => planChecks(files).filter((check) => check.run).map((check) => check.name);

describe("which checks a changed file needs", () => {
  it.each([
    ["src/components/DashboardView.tsx", ALWAYS],
    ["docs/scripts.md", ALWAYS],
    ["AGENTS.md", ALWAYS],
    ["src/lib/money.ts", ["typecheck", "lint", "test:unit", "test:d1", "build"]],
    ["src/db/schema.ts", ["typecheck", "lint", "test:unit", "test:d1", "build"]],
    ["scripts/staging-db.mjs", ["typecheck", "lint", "test:unit", "test:deploy"]],
    ["workers/reads.ts", EVERYTHING],
    ["drizzle/0000_smooth_boomer.sql", EVERYTHING],
  ])("%s", (file, checks) => {
    expect(chosen([file])).toEqual(checks);
  });

  it.each(["package.json", "package-lock.json", ".nvmrc", "tsconfig.json", "eslint.config.mjs", "vite.config.ts",
    ".github/workflows/ci.yml", ".githooks/pre-commit", "public/_headers", "index.html", "new-folder/file.ts", "srcs/file.ts"])(
    "runs everything for %s, whose effect it does not know", (file) => {
      expect(chosen(["src/main.tsx", file])).toEqual(EVERYTHING);
    });

  it("adds up the checks of all changed files", () => {
    expect(chosen(["src/lib/money.ts", "scripts/verify.mjs"])).toEqual(EVERYTHING);
  });

  it("runs everything when no changed file was found", () => {
    expect(chosen([])).toEqual(EVERYTHING);
  });

  it("says why a check is skipped", () => {
    expect(planChecks(["src/main.tsx"]).find((check) => check.name === "test:deploy"))
      .toEqual({ name: "test:deploy", run: false, reason: "no change in workers/, drizzle/, scripts/" });
  });
});

it("does not build twice: test:deploy builds the app itself", () => {
  expect(planChecks(["workers/reads.ts"]).find((check) => check.name === "build"))
    .toEqual({ name: "build", run: false, reason: "test:deploy builds the app" });
  expect(fs.readFileSync(path.join(import.meta.dirname, "build-app.mjs"), "utf8")).toContain('["run", "build"]');
});

describe("whether npm ci can be skipped", () => {
  let folder;
  const lock = { "": { name: "bokli", dependencies: { a: "^1.0.0" } }, "node_modules/a": { version: "1.0.0", integrity: "sha512-a" }, "node_modules/mac-only": { version: "1.0.0", integrity: "sha512-m", optional: true } };
  const installed = { "node_modules/a": lock["node_modules/a"] };
  const write = (file, packages) => fs.writeFileSync(path.join(folder, file), JSON.stringify({ packages }));

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-install-"));
    fs.mkdirSync(path.join(folder, "node_modules"));
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(lock[""]));
    write("package-lock.json", lock);
    write("node_modules/.package-lock.json", installed);
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  it("skips it when npm's own record of the install matches the lock file, leaving out packages for other systems", () => {
    expect(installIsCurrent(folder)).toBe(true);
  });

  it.each([
    ["another version", { "node_modules/a": { version: "2.0.0", integrity: "sha512-b" } }],
    ["a missing package", {}],
    ["a package the lock file no longer has", { ...installed, "node_modules/old": { version: "1.0.0" } }],
  ])("installs again after %s", (_, packages) => {
    write("node_modules/.package-lock.json", packages);
    expect(installIsCurrent(folder)).toBe(false);
  });

  it("installs again when package.json changed without the lock file", () => {
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "bokli", dependencies: { a: "^2.0.0" } }));
    expect(installIsCurrent(folder)).toBe(false);
  });

  it("installs again when an interrupted install left half a record", () => {
    fs.writeFileSync(path.join(folder, "node_modules/.package-lock.json"), '{"packages": {"node_mod');
    expect(installIsCurrent(folder)).toBe(false);
  });

  it("installs when nothing is installed", () => {
    fs.rmSync(path.join(folder, "node_modules"), { recursive: true });
    expect(installIsCurrent(folder)).toBe(false);
  });
});

describe("which files changed", () => {
  let repo;
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, encoding: "utf8" }).trim();
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const commitAll = () => { git("add", "-A"); git("commit", "-qm", "change"); };

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-verify-"));
    git("init", "-q", "-b", "main");
    for (const name of ["committed", "staged", "unstaged", "undone", "deleted", "moved", "untouched"]) write(`src/${name}.ts`, `export const ${name} = 1;\n`);
    write(".gitignore", "ignored.ts\n");
    commitAll();
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-qc", "feature");
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  function changeEverything() {
    write("src/committed.ts", "2");
    fs.renameSync(path.join(repo, "src/moved.ts"), path.join(repo, "src/moved to 中文.ts"));
    commitAll();
    write("src/staged.ts", "2");
    write("src/undone.ts", "2");
    git("add", "-A");
    git("restore", "--worktree", "--source=HEAD", "src/undone.ts");
    write("src/unstaged.ts", "2");
    fs.rmSync(path.join(repo, "src/deleted.ts"));
    write("docs/untracked.md", "2");
    write("ignored.ts", "2");
  }
  const EXPECTED = ["docs/untracked.md", "src/committed.ts", "src/deleted.ts", "src/moved to 中文.ts", "src/moved.ts", "src/staged.ts", "src/undone.ts", "src/unstaged.ts"];

  it("finds committed, staged, unstaged, untracked, deleted and both names of moved files", () => {
    changeEverything();
    expect(changedFiles(repo).sort()).toEqual(EXPECTED);
  });

  it("ignores what main gained after the branch started", () => {
    git("switch", "-q", "main");
    write("src/untouched.ts", "2");
    commitAll();
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "feature");
    write("src/committed.ts", "2");
    expect(changedFiles(repo)).toEqual(["src/committed.ts"]);
  });

  it("finds the same files in a snapshot commit without origin/main when given the starting commit", () => {
    const start = git("rev-parse", "origin/main");
    changeEverything();
    commitAll();
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(changedFiles(repo, start).sort()).toEqual(EXPECTED.filter((file) => file !== "src/undone.ts"));
  });

  it("fails without origin/main, with an unknown commit and with an empty one", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");
    for (const start of [undefined, "0123456789", ""]) expect(() => changedFiles(repo, start)).toThrow();
  });

  it("refuses a start commit that is a git option, which would compare HEAD with itself and skip checks", () => {
    for (const start of ["--fork-point", "--octopus", "--independent"]) expect(() => changedFiles(repo, start), start).toThrow();
  });
});

it("runs the checks when started through a symlinked folder, instead of passing without running any", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-verify-link-"));
  try {
    fs.symlinkSync(path.resolve(import.meta.dirname, "../.."), path.join(folder, "bokli"));
    const run = spawnSync(process.execPath, [path.join(folder, "bokli/scripts/verify.mjs")], { encoding: "utf8", env: { PATH: folder } });
    expect(run.stdout).toContain("FAILED   typecheck (spawnSync npm ENOENT)");
    expect(run.status).toBe(1);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
