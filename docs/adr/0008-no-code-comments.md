# No comments in code

An audit on 2026-12-06 read all 881 comments in the code (823 in TypeScript and JavaScript, 58 in shell, YAML and CSS). 544 repeated what the code already said. 32 described code that no longer existed. 29 excused a shortcut instead of fixing it. The other 276 explained a real reason (about 110 distinct reasons, many spread over several comment lines), scattered where nothing checked them against the code. We decided the code carries no comments. A reason worth keeping becomes a test, a clearer name or an extracted function. A decision that is hard to reverse, surprising without context and the result of a real trade-off becomes an ADR. A shortcut becomes a GitHub issue (label `tech-debt`). Script usage lives in [docs/scripts.md](../scripts.md).

- The `local/no-comments` ESLint rule (`eslint.config.mjs`) fails on any comment in TypeScript or JavaScript. Bare tool directives are allowed: `eslint-disable`/`eslint-enable` without a `--` description, `@ts-expect-error`/`@ts-ignore`/`@ts-check`/`@ts-nocheck` with nothing after them, `/// <reference ... />`, and shebangs. A directive that names `local/no-comments` stops the lint run, so the rule cannot be switched off.
- Comments not yet dealt with are counted per file in `eslint-suppressions.json` (ESLint bulk suppressions). `npm run lint` fails when a file has more comments than its count. It also fails when one is removed until the counts are pruned (`npx eslint . --prune-suppressions`), so the counts only shrink. A count is per file, not per comment: swapping one comment for another in the same file passes, so review still has to catch that. After the audit it held the reasons that did not meet the ADR bar (110 comments). The frontend overhaul (#90), written before the ban, brought 383 more (22 of them rewordings that replaced kept ones, a net 361). Sorted the same way, 251 were deleted and 132 kept, so it holds 220 (88 from the audit, 132 from #90); `/delete-comment` (`.claude/skills/delete-comment/`) turns them into tests or names, or deletes them.
- The `# vX.Y.Z` label after each SHA-pinned action in `.github/workflows/` stays: Dependabot rewrites it on every bump.

## Considered Options

- Keep doc comments on exported functions: rejected, they drifted like the rest (several named functions and routes that no longer existed).
- Delete every comment in one go: rejected, about 110 were the only record of why a line must not be "simplified". The ones that met the ADR bar moved into ADR-0009 to ADR-0015. The rest wait under the ratchet.

## Consequences

- ESLint does not read shell, YAML or CSS, so nothing enforces the rule there; `/delete-comment` covers those files by hand.
