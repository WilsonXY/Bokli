import { defineConfig } from "vitest/config";
import path from "node:path";

const clickTests = "src/**/*.dom.test.ts";
const stagingDb = "scripts/__tests__/staging-db.spec.mjs";

export default defineConfig({
  test: {
    environment: "node",
    projects: [
      { extends: true, test: { name: "unit", include: ["src/**/*.test.ts"], exclude: [clickTests] } },
      { extends: true, test: { name: "clicks", include: [clickTests], environment: "jsdom" } },
      {
        extends: true,
        test: {
          name: "deploy",
          include: ["scripts/__tests__/**/*.{spec,test}.{ts,js,mjs}"],
          exclude: [stagingDb],
          globalSetup: "scripts/__tests__/build-app.mjs",
        },
      },
      { extends: true, test: { name: "staging-db", include: [stagingDb] } },
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
