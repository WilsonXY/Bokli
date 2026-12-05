import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const noComments = {
  meta: { type: "suggestion", messages: { comment: "No comments: rename, extract or test it; put decisions in docs/adr/." } },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === "Shebang" || /^\s*(eslint-|@ts-|\/ <reference )/.test(comment.value)) continue;
          context.report({ loc: comment.loc, messageId: "comment" });
        }
      },
    };
  },
};

const eslintConfig = [
  {
    ignores: ["node_modules/**", ".next/**", ".next-prod/**", "next-env.d.ts", "drizzle/**", ".scratch/**", "out/**"],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    plugins: { local: { rules: { "no-comments": noComments } } },
    rules: { "local/no-comments": "error" },
  },
  {
    // Tests stub modules and build loose fixtures; `any` there is test plumbing.
    files: ["**/*.test.ts", "scripts/__tests__/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "react/no-children-prop": "off",
    },
  },
  {
    // Node scripts, not React: a helper named use*() is not a hook.
    files: ["scripts/**"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
];

export default eslintConfig;
