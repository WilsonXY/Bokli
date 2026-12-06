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
          const text = comment.value.trim();
          if (text.includes("local/no-comments")) throw new Error(`${context.filename}: local/no-comments cannot be disabled (docs/adr/0008-no-code-comments.md).`);
          const directive =
            /^\/ <reference [^>]*\/>$/.test(text) ||
            /^@ts-(expect-error|ignore|nocheck|check)$/.test(text) ||
            (/^eslint-(disable|enable)(-next-line|-line)?(\s|$)/.test(text) && !text.includes("--"));
          if (comment.type === "Shebang" || directive) continue;
          context.report({ loc: comment.loc, messageId: "comment" });
        }
      },
    };
  },
};

const eslintConfig = [
  {
    ignores: ["node_modules/**", ".next/**", ".next-prod/**", "next-env.d.ts", "drizzle/**", ".scratch/**", ".agents/**", "out/**"],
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
    files: ["scripts/**"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
];

export default eslintConfig;
