# No comments in code

An audit on 2026-12-06 read all 881 comments in the code. 544 repeated what the code already said. 32 described code that no longer existed. 29 excused a shortcut instead of fixing it. About 110 explained a real reason, scattered where nothing checked them against the code. We decided the code carries no comments. A reason worth keeping becomes a test, a clearer name or an extracted function. A decision that is hard to reverse, surprising without context and the result of a real trade-off becomes an ADR. A shortcut becomes a GitHub issue (label `tech-debt`). Script usage lives in [docs/scripts.md](../scripts.md).

- The `local/no-comments` ESLint rule (`eslint.config.mjs`) fails on any comment in TypeScript or JavaScript. Tool directives (`eslint-*`, `@ts-*`, `/// <reference`) and shebangs are allowed.
- Comments not yet dealt with are counted per file in `eslint-suppressions.json` (ESLint bulk suppressions). `npm run lint` fails when a file gains a comment. It also fails when one is removed until the counts are pruned (`npx eslint . --prune-suppressions`), so the list only shrinks. After the audit it holds the reasons that did not meet the ADR bar; `/delete-comment` (`.claude/skills/delete-comment/`) turns them into tests or names, or deletes them.
- The `# vX.Y.Z` label after each SHA-pinned action in `.github/workflows/` stays: Dependabot rewrites it on every bump.

## Considered Options

- Keep doc comments on exported functions: rejected, they drifted like the rest (several named functions and routes that no longer existed).
- Delete every comment in one go: rejected, about 110 were the only record of why a line must not be "simplified". The ones that met the ADR bar moved into ADR-0009 to ADR-0015. The rest wait under the ratchet.

## Consequences

- ESLint does not read shell, YAML or CSS, so nothing enforces the rule there; `/delete-comment` covers those files by hand.
