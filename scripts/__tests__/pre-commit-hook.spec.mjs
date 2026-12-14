import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const hook = path.join(root, ".githooks/pre-commit");
let dir;

const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
const commit = () => {
  const r = spawnSync("git", ["commit", "-qm", "test"], { cwd: dir, encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
};
const write = (file, text) => writeFileSync(path.join(dir, file), text);
const read = (file) => readFileSync(path.join(dir, file), "utf8");
const committed = (file) => git("show", `HEAD:${file}`);

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bokli-hook-"));
  git("init", "-q");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  git("config", "core.hooksPath", ".githooks");
  mkdirSync(path.join(dir, ".githooks"));
  copyFileSync(hook, path.join(dir, ".githooks/pre-commit"));
  copyFileSync(path.join(root, "eslint.config.mjs"), path.join(dir, "eslint.config.mjs"));
  symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  write(".gitignore", "node_modules\n");
  write("old.ts", "export const a = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base", "--no-verify");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pre-commit hook", { timeout: 60_000 }, () => {
  it("fixes and re-stages a fixable issue, including filenames with spaces", () => {
    write("my file.ts", "let x = 1;\nexport default x;\n");
    git("add", "my file.ts");
    expect(commit().status).toBe(0);
    expect(committed("my file.ts")).toContain("const x = 1;");
    expect(git("status", "--porcelain")).toBe("");
  });

  it("blocks on an error ESLint can't fix", () => {
    write("bad.ts", "export const y: any = 1;\n");
    git("add", "bad.ts");
    const r = commit();
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("no-explicit-any");
  });

  it("blocks on a warning, like CI's --max-warnings=0", () => {
    write("warn.ts", "const unused = 1;\nexport {};\n");
    git("add", "warn.ts");
    expect(commit().status).not.toBe(0);
  });

  it("leaves commits without lintable files alone, including deletions", () => {
    write("notes.md", "let x = 1;\n");
    git("add", "notes.md");
    git("rm", "-q", "old.ts");
    expect(commit().status).toBe(0);
  });

  it("skips a partially staged file with a note, committing only its staged part", () => {
    write("old.ts", "let b = 1;\nexport default b;\n");
    git("add", "old.ts");
    write("old.ts", "let b = 1;\nexport default b;\nexport const later = 2;\n");
    const r = commit();
    expect(r.status).toBe(0);
    expect(r.out).toContain("old.ts");
    expect(committed("old.ts")).not.toContain("later");
    expect(read("old.ts")).toContain("later");
  });

  it("lets through comments listed in eslint-suppressions.json", () => {
    write(
      "eslint-suppressions.json",
      JSON.stringify({ "kept.ts": { "local/no-comments": { count: 1 } }, "elsewhere.ts": { "local/no-comments": { count: 3 } } }),
    );
    write("kept.ts", "// kept\nexport const k = 1;\n");
    git("add", "eslint-suppressions.json", "kept.ts");
    expect(commit().status).toBe(0);
  });

  it("blocks when an allowed comment is removed but eslint-suppressions.json is not pruned", () => {
    write("eslint-suppressions.json", JSON.stringify({ "kept.ts": { "local/no-comments": { count: 2 } } }));
    write("kept.ts", "// one\n// two\nexport const k = 1;\n");
    git("add", ".");
    git("commit", "-qm", "kept", "--no-verify");
    write("kept.ts", "// one\nexport const k = 1;\n");
    git("add", "kept.ts");
    expect(commit().status).not.toBe(0);
  });

  it("fixes and commits tracked changes with commit -a", () => {
    write("old.ts", "let b = 1;\nexport default b;\n");
    const r = spawnSync("git", ["commit", "-qam", "all"], { cwd: dir, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(committed("old.ts")).toContain("const b = 1;");
    expect(git("status", "--porcelain")).toBe("");
  });

  it("still fixes with commit -a in a worktree whose name contains next-index-", () => {
    git("worktree", "add", "-q", "next-index-wt");
    const wt = path.join(dir, "next-index-wt");
    symlinkSync(path.join(root, "node_modules"), path.join(wt, "node_modules"));
    writeFileSync(path.join(wt, "old.ts"), "let b = 1;\nexport default b;\n");
    const r = spawnSync("git", ["commit", "-qam", "wt"], { cwd: wt, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(readFileSync(path.join(wt, "old.ts"), "utf8")).toContain("const b = 1;");
  });

  it("only checks, never fixes, when committing named paths", () => {
    write("old.ts", "let b = 1;\nexport default b;\n");
    const r = spawnSync("git", ["commit", "-qm", "named", "old.ts"], { cwd: dir, encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(read("old.ts")).toContain("let b = 1;");
    expect(git("status", "--porcelain")).toBe(" M old.ts\n");
  });

  it("treats filenames literally: no glob expansion, no option parsing", () => {
    write("a*.ts", "let g = 1;\nexport default g;\n");
    write("another.ts", "untracked\n");
    write("--opt.ts", "export const o = 1;\n");
    git("add", "--", ":(literal)a*.ts", "--opt.ts");
    expect(commit().status).toBe(0);
    expect(committed("a*.ts")).toContain("const g = 1;");
    expect(git("ls-files", "another.ts")).toBe("");
  });

  it("never fixes through a staged symlink", () => {
    write("target.ts", "let t = 1;\nexport default t;\n");
    symlinkSync("target.ts", path.join(dir, "link.ts"));
    git("add", "link.ts");
    expect(commit().status).toBe(0);
    expect(read("target.ts")).toContain("let t = 1;");
  });

  it("skips with a note a staged regular file whose working copy is now a symlink", () => {
    write("bad.ts", "let y = 1;\nexport default y;\n");
    git("add", "bad.ts");
    rmSync(path.join(dir, "bad.ts"));
    write("fixable.ts", "let f = 1;\nexport default f;\n");
    symlinkSync("fixable.ts", path.join(dir, "bad.ts"));
    const r = commit();
    expect(r.status).toBe(0);
    expect(r.out).toContain("skipped bad.ts");
    expect(read("fixable.ts")).toContain("let f = 1;");
  });

  it("never lints into a staged submodule whose name looks like a JS file", () => {
    mkdirSync(path.join(dir, "chart.js"));
    write("chart.js/inner.ts", "let i = 1;\nexport default i;\n");
    git("update-index", "--add", "--cacheinfo", `160000,${git("rev-parse", "HEAD").trim()},chart.js`);
    expect(commit().status).toBe(0);
    expect(read("chart.js/inner.ts")).toContain("let i = 1;");
  });

  it("lints a symlink replaced by a regular file", () => {
    symlinkSync("old.ts", path.join(dir, "link.ts"));
    git("add", "link.ts");
    git("commit", "-qm", "link", "--no-verify");
    rmSync(path.join(dir, "link.ts"));
    write("link.ts", "export const y: any = 1;\n");
    git("add", "link.ts");
    expect(commit().status).not.toBe(0);
  });

  it("npm's prepare script turns the hook on in a fresh clone", () => {
    git("config", "--unset", "core.hooksPath");
    const { prepare } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
    execFileSync("sh", ["-c", prepare], { cwd: dir });
    expect(git("config", "--local", "core.hooksPath").trim()).toBe(".githooks");
  });

  it("prepare leaves an enclosing repo alone when unpacked without its own .git", () => {
    git("config", "core.hooksPath", "parent-hooks");
    mkdirSync(path.join(dir, "unpacked"));
    const { prepare } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
    execFileSync("sh", ["-c", prepare], { cwd: path.join(dir, "unpacked") });
    expect(git("config", "--local", "core.hooksPath").trim()).toBe("parent-hooks");
  });
});
