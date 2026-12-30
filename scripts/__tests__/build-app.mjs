import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { startCloudLocal } from "../cloud-local.mjs";

export const preparedIn = path.resolve("node_modules/.deploy-tests");

export default async function buildApp() {
  for (const old of ["out", preparedIn]) fs.rmSync(old, { recursive: true, force: true });
  execFileSync("npm", ["run", "build"], { stdio: "inherit", env: { ...process.env, NODE_ENV: "production" }, timeout: 290_000 });
  await startCloudLocal({ testIdentity: true, build: false, prepareIn: preparedIn });
}
