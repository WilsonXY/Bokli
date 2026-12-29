import { execFileSync } from "node:child_process";
import fs from "node:fs";

export default function buildApp() {
  fs.rmSync("out", { recursive: true, force: true });
  execFileSync("npm", ["run", "build"], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NODE_ENV: "production" }, timeout: 290_000 });
}
