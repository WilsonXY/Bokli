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

const screenBoundary = (allowTypeImports) => ["error", { patterns: [{
  regex: "(^|/)(db|workers)(/|$)|^drizzle-|^better-sqlite3",
  allowTypeImports,
  message: "Screens reach the books only through the Worker's API: take shared types from @/lib/cloud-contract.",
}] }];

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
    rules: {
      "no-empty": "error",
      "no-restricted-syntax": ["error", {
        selector: "CatchClause > BlockStatement[body.length=0], CallExpression[callee.property.name='catch'] > :function > BlockStatement[body.length=0], CallExpression[callee.property.name='then'] > :function:nth-child(2) > BlockStatement[body.length=0]",
        message: "This drops the error, with or without a comment inside: handle it, report it, or return a value that says what happens instead.",
      }, {
        selector: "Literal[value=/min-[hw]-\\[4[48]px\\]/], TemplateElement[value.raw=/min-[hw]-\\[4[48]px\\]/]",
        message: "Tap sizes have names in tailwind.config.ts: tap (48px) and tap-compact (44px).",
      }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}", "workers/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/db/**", "**/*.test.ts"],
    rules: { "@typescript-eslint/no-restricted-imports": screenBoundary(false) },
  },
  {
    files: ["src/lib/cloud-contract.ts"],
    rules: { "@typescript-eslint/no-restricted-imports": screenBoundary(true) },
  },
  {
    files: ["workers/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { patterns: [{
        regex: "(^|/)src/(?!lib/|db/)|^@/(?!lib/|db/)|^react",
        message: "The Worker must not import screens: shared code lives in src/lib or src/db.",
      }] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}", "workers/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{
        regex: "(^|/)plain-sen$",
        message: "plain-sen lets a test write amounts as plain numbers. App and Worker code must use Sen.",
      }] }],
    },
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
