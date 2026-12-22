import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: { outDir: "out", assetsInlineLimit: 0, target: ["chrome87", "safari14"] },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
});
