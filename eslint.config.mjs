import jsxA11y from "eslint-plugin-jsx-a11y";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const noComments = {
  meta: { type: "suggestion", messages: { comment: "No comments: make it a type, a check or a named test; docs/adr/ only when no check could fail for it." } },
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
    ignores: ["node_modules/**", "drizzle/**", ".scratch/**", ".agents/**", "out/**"],
  },
  ...tseslint.configs.recommended,
  react.configs.flat.recommended,
  react.configs.flat["jsx-runtime"],
  reactHooks.configs["recommended-latest"],
  {
    plugins: { "jsx-a11y": jsxA11y },
    settings: { react: { version: "detect" } },
    rules: {
      "react/prop-types": "off",
      "jsx-a11y/alt-text": "error",
      "jsx-a11y/aria-props": "error",
      "jsx-a11y/aria-proptypes": "error",
      "jsx-a11y/aria-unsupported-elements": "error",
      "jsx-a11y/role-has-required-aria-props": "error",
      "jsx-a11y/role-supports-aria-props": "error",
    },
  },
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
