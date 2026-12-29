---
name: delete-comment
description: Use when asked to delete, audit or burn down code comments, or to shrink eslint-suppressions.json. Classifies each comment, deletes it, files an issue for a shortcut it excused, and turns a real decision into a type, database check, lint rule or test (an ADR only as a last resort).
---

# Delete comments

The codebase carries no comments ([ADR-0008](../../../docs/adr/0008-no-code-comments.md)). The `local/no-comments` ESLint rule enforces it; `eslint-suppressions.json` counts the comments not yet dealt with, per file. Each run takes a slice of those (or comments in files ESLint does not read) down to zero. Run it as a normal task: feature branch, the AGENTS.md checks, review, PR.

## 1. Find the comments

- TypeScript and JavaScript: lint with an empty suppressions file to see every comment.
  ```bash
  T="$(mktemp -d)"; echo '{}' > "$T/none.json"
  npx eslint . --suppressions-location "$T/none.json" -f json -o "$T/comments.json"
  ```
  Each `local/no-comments` message is one comment (each `//` line is its own; a `/* */` block is one). `$T` is the scratch folder used in every step below. Pick the slice: the files the user named, or the biggest counts in `eslint-suppressions.json`.
- Shell, YAML and CSS: `git ls-files '*.sh' '*.yml' | xargs grep -nE '^\s*#|\s#\s'` and `git ls-files '*.css' | xargs grep -n '/\*'`, then read each hit. A shebang, or a `#` inside a string or URL, is not a comment.
- Never touch: tool directives (`eslint-*`, `@ts-*`, `/// <reference`), the `# vX.Y.Z` label after a SHA-pinned action (Dependabot rewrites it), and `drizzle/` (generated migrations).

## 2. Classify each comment

Read the code around it, and grep for what it names, before deciding.

| Class | Meaning | Action |
|---|---|---|
| Tautology | Repeats the code, its names, the test name or assertion; a section label; narration. | Delete. |
| Stale | Names code, routes or behaviour that no longer exist (the SQLite services, `/api/*`, the laptop server, "formerly"). | Delete. |
| Excuse | Justifies a shortcut: swallowed error, cast, `!`, `eslint-disable`, magic number, "for now", legacy path, known gap. | Delete, and file an issue to fix the code. |
| Decision | A non-obvious reason the code must stay as it is. | See below. |

For a Decision, take the first step that works, then delete the comment:
1. **Make the mistake impossible:** a type or a database check (or a clearer name or extracted function, if that says it all).
2. **Make it fail:** a lint rule or a test, with the reason in the test's name. A failing test without a reason gets "fixed". Plant the mistake and watch the check fail.
3. **Write an ADR** in `docs/adr/`, only when no check could ever fail for it and it is hard to reverse, surprising and a real trade-off.

If a check is possible but too big for this task, leave the comment in place (it stays counted in the baseline) and say so in the report.
- How to run a script goes into `docs/scripts.md`, not an ADR.

Delete an ADR that the code no longer follows or that checks now cover. Git keeps the history.

## 3. File the excuses

One issue per shortcut. Several comments about the same hack share one issue. Use the label `tech-debt`, and put the body in a file so the shell leaves backticks alone:

```bash
gh issue create --label tech-debt --title "<the fix, as an imperative>" --body-file "$T/issue.md"
```

The body says what is hacky, why it matters and a suggested fix. It ends with a permalink to the comment on the commit before your change (`https://github.com/<owner>/<repo>/blob/<sha>/<file>#L<n>`). In T3 Code, link each issue to the thread.

## 4. Delete

- TypeScript and JavaScript: from the repo root, list the comments that stay as `"file:line"` strings (the first line of each comment) in a JSON array, then run
  ```bash
  node .claude/skills/delete-comment/strip-comments.mjs "$T/keep.json" <files...>   # "-" keeps nothing
  ```
  It deletes every other `local/no-comments` hit in those files and tidies the blank lines it leaves. Keep or delete a multi-line `//` block as a whole; keeping only some of its lines leaves a fragment.
- Other files: delete by hand, then `bash -n` the shell scripts and parse the YAML.
- Shrink the baseline and confirm it holds:
  ```bash
  npx eslint . --prune-suppressions
  npm run lint
  ```
  Lint fails while `eslint-suppressions.json` still counts comments that are gone, and when a file has more comments than it counts.

## 5. Verify and report

Run the AGENTS.md checks (typecheck, lint, unit, `test:d1`, `test:deploy`, build). Deleting a comment can still break things: a JSX `{/* */}` left as empty braces, or an empty `catch {}` that another rule rejects. In the report give the counts per class, the issues filed, the checks added, the ADRs written or deleted, the comments left and why, and the lines shed (`git diff --shortstat`).
