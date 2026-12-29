# No comments in code: the check is the memory

An audit on 2026-12-06 read all 881 comments in the code. Two thirds repeated the code, described code that was gone or excused a shortcut. The rest gave a real reason, but nothing checked them against the code, so they drifted. We decided the code carries no comments, and a reason worth keeping goes to the first of these that works:

1. **Make the mistake impossible:** a type or a database check.
2. **Make it fail:** lint or a test, with the reason in the test's name. A failing test without a reason gets "fixed".
3. **Write an ADR,** only when no check could ever fail for it. Delete an ADR once checks cover it; Git keeps the history.

A shortcut becomes a GitHub issue (label `tech-debt`). Script usage lives in [docs/scripts.md](../scripts.md).

- The `local/no-comments` ESLint rule (`eslint.config.mjs`) fails on any comment in TypeScript or JavaScript except bare tool directives, and cannot be switched off.
- Comments not yet dealt with are counted per file in `eslint-suppressions.json`, and `npm run lint` only lets the counts shrink. Swapping one comment for another in the same file passes, so review has to catch that. `/delete-comment` (`.claude/skills/delete-comment/`) works them off.
- ESLint does not read shell, YAML or CSS, so nothing enforces the rule there; `/delete-comment` covers those files by hand. The `# vX.Y.Z` label after each SHA-pinned action in `.github/workflows/` stays: Dependabot rewrites it on every bump.

## Considered Options

- Keep doc comments on exported functions: rejected, they drifted like the rest.
- Move every real decision into an ADR (the rule until 2026-12-30): rejected, an ADR drifts like a comment when a check could have held it.
