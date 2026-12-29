#!/usr/bin/env node
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startCloudLocal, signTestJwt, TEST_EMAILS } from "./cloud-local.mjs";
import { trackRequests } from "./waiting-requests.mjs";

const args = process.argv.slice(2);
const flowPath = args.find((a) => a.endsWith(".mjs"));
const stagingURL = args.find((a) => a.startsWith("https://"));
const user = args.find((a) => a in TEST_EMAILS) ?? "mom";
const mobile = args.includes("--mobile");
const preparedIn = args.find((a) => a.startsWith("--prepared-in="))?.slice("--prepared-in=".length);
if (!flowPath) {
  console.error("usage: node scripts/cloud-verify.mjs <flow.mjs> [mom|katte] [--mobile] [--no-build] [--prepared-in=<dir>] [https://<staging>]");
  process.exit(2);
}
const logins = Object.fromEntries(Object.entries({ mom: "OPERATOR", katte: "ADMIN" }).map(([who, name]) => [who, {
  "CF-Access-Client-Id": process.env[`STAGING_${name}_CLIENT_ID`], "CF-Access-Client-Secret": process.env[`STAGING_${name}_CLIENT_SECRET`],
}]));
if (stagingURL && Object.values(logins).some((login) => Object.values(login).some((value) => !value))) {
  console.error("Set STAGING_OPERATOR_CLIENT_ID/_SECRET and STAGING_ADMIN_CLIENT_ID/_SECRET (docs/runbook-cloud.md)");
  process.exit(2);
}
const flow = (await import(pathToFileURL(path.resolve(flowPath)).href)).default;

let sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()) sha += "-dirty";
const evidence = path.resolve(".evidence", sha, `cloud-${path.basename(flowPath, ".mjs")}-${user}${mobile ? "-390" : ""}`);
fs.rmSync(evidence, { recursive: true, force: true });
fs.mkdirSync(evidence, { recursive: true });

const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
const server = stagingURL ? { baseURL: stagingURL, stop() {} }
  : await startCloudLocal({ testIdentity: true, build: !preparedIn && !args.includes("--no-build"), preparedIn });
const browser = await chromium.launch({ headless: true });
const contexts = [];
let shots = 0;
let ok = false;
let explained = false;
let flowEnded = false;
const problems = [];
const requests = trackRequests(server.arrivals);

function explainFailure(waiting) {
  explained = true;
  for (const line of waiting.length ? waiting : ["no request was waiting for an answer"]) console.error("WAITING:", line);
  if (stagingURL) return;
  const { exitCode, signalCode } = server.child;
  console.error(`SERVER: its main process ${signalCode || exitCode !== null ? `stopped (${signalCode ?? exitCode})` : "is running"}; machine load ${os.loadavg()[0].toFixed(1)} on ${os.availableParallelism()} CPUs`);
  console.error(`SERVER LOG, last ${server.log.length} lines:\n${server.log.map((line) => `  ${line}`).join("\n")}`);
}

async function askServer() {
  if (stagingURL) return;
  const start = Date.now();
  const answer = await fetch(server.baseURL, { method: "HEAD", signal: AbortSignal.timeout(5000) }).then((res) => `answered ${res.status}`, (err) => `failed (${err.cause?.code ?? err.name})`);
  console.error(`SERVER: a new request to / ${answer} after ${Date.now() - start} ms`);
}

process.once("SIGTERM", () => process.exit(143));
process.prependListener("exit", () => { if (!ok && !explained) explainFailure(requests.waiting()()); });

const strayRejection = new Promise((_, reject) => {
  process.on("unhandledRejection", (err) => {
    reject(err);
    if (!flowEnded) {
      flowEnded = true;
      return;
    }
    ok = false;
    console.error("ALSO: a step nobody waited for failed:", Object(err).stack || err);
  });
});

async function openAs(who) {
  const context = await browser.newContext({
    baseURL: server.baseURL, viewport, recordVideo: { dir: evidence, size: viewport },
    extraHTTPHeaders: stagingURL ? logins[who] : { "Cf-Access-Jwt-Assertion": signTestJwt(server, TEST_EMAILS[who]) },
  });
  context.setDefaultTimeout(15000);
  contexts.push(context);
  requests.watch(context);
  if (stagingURL) {
    const reply = await context.request.get("/api/cloud-v1/identity", { maxRedirects: 0 });
    if (!reply.ok()) throw new Error(`the ${who} test login did not get into staging (HTTP ${reply.status()})`);
  }
  const page = await context.newPage();
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  page.on("response", (res) => { if (res.status() >= 500) problems.push(`${res.status()} ${res.request().method()} ${res.url()}`); });
  return page;
}

const page = await openAs(user);
const shot = async (name, target = page) => {
  const file = path.join(evidence, `${String(++shots).padStart(2, "0")}-${name}.png`);
  await target.screenshot({ path: file, fullPage: true });
  console.log("SHOT:", file);
};
try {
  await Promise.race([flow({ page, shot, openAs }), strayRejection]);
  flowEnded = true;
  if (problems.length) throw new Error(problems.splice(0).join("\n"));
  ok = true;
} catch (err) {
  flowEnded = true;
  console.error("FAIL:", err?.stack || err);
  for (const problem of problems) console.error("ALSO:", problem);
  const describeWaiting = requests.waiting();
  await askServer();
  explainFailure(describeWaiting());
  await shot("failure").catch((err) => console.error("ALSO: no screenshot of the failure:", err?.message ?? err));
} finally {
  for (const [i, context] of contexts.entries()) {
    const video = context.pages()[0]?.video();
    await context.close();
    if (video) fs.renameSync(await video.path(), path.join(evidence, i ? `flow-${i}.webm` : "flow.webm"));
  }
  await browser.close();
  server.stop();
}
console.log(ok ? `PASS: evidence in ${evidence}` : "FAIL: flow did not finish");
process.exit(ok ? 0 : 1);
