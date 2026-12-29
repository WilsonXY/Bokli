#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(root, "node_modules/.bin/wrangler");
export const TEST_EMAILS = { mom: "mom@example.invalid", katte: "admin@example.invalid" };
const TEST_ISSUER = "https://bokli-local-test.cloudflareaccess.com";
const TEST_AUD = "bokli-local-test";
const MAX_STARTS = 4;
const RECEIVED = /^\[received\] (\d+) (\S+) (\S+)$/;
const LOG_LINES = 40;
const MAX_ARRIVALS = 1000;

function parseDevVars(file) {
  return Object.fromEntries(fs.readFileSync(file, "utf8").split("\n")
    .map((line) => line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/))
    .filter(Boolean)
    .map(([, key, value]) => [key, value.replace(/^(["'])(.*)\1$/, "$2")]));
}

export function seedSql(operatorEmail, adminEmail) {
  for (const email of [operatorEmail, adminEmail]) {
    if (!/^[!-~]+@[!-~]+\.[!-~]+$/.test(email ?? "") || email.includes("'")) throw new Error(`Bad seed email: ${email}`);
  }
  const lastMonth = (days) => `date('now','+8 hours','start of month','-1 month','+${days} days')`;
  return `
INSERT INTO users(id,username,password_hash,role) VALUES (1,'mom','cloud-access-only','Operator'),(2,'katte','cloud-access-only','Admin');
INSERT INTO user_emails(email,user_id) VALUES ('${operatorEmail}',1),('${adminEmail}',2);
INSERT INTO daily_sheets(date,cash_sen,tng_sen) VALUES (${lastMonth(2)},45000,12000),(${lastMonth(9)},52000,8000),(${lastMonth(16)},38000,15000);
INSERT INTO cost_lines(daily_sheet_id,amount_sen,category,note) SELECT id,15000,'restock',NULL FROM daily_sheets;
INSERT INTO cost_lines(daily_sheet_id,amount_sen,category,note) SELECT id,2500,'gas',NULL FROM daily_sheets WHERE id=1;
INSERT INTO operating_expenses(month,type,amount_sen,note) VALUES
  (strftime('%Y-%m','now','+8 hours','start of month','-1 month'),'rental',80000,NULL),
  (strftime('%Y-%m','now','+8 hours','start of month','-1 month'),'utilities',12000,NULL);
`;
}

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

export function signTestJwt(server, email) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${encode({ alg: "RS256", kid: server.kid })}.${encode({
    iss: TEST_ISSUER, aud: [TEST_AUD], type: "app", sub: `local-${email}`, email, iat: now, nbf: now, exp: now + 3600,
  })}`;
  return `${data}.${crypto.sign("sha256", Buffer.from(data), server.privateKey).toString("base64url")}`;
}

function run(args, env) {
  execFileSync(wrangler, args, { cwd: root, stdio: ["ignore", "ignore", "inherit"], env });
}

function stopGroup(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (err) {
    if (err.code !== "ESRCH") throw err;
  }
}

async function waitUntilReady(child, baseURL, { arrivals, log }) {
  let output = "";
  let closed = false;
  let ready = false;
  for (const name of ["stdout", "stderr"]) {
    readline.createInterface({ input: child[name] }).on("line", (line) => {
      if (!ready) output += `${line}\n`;
      log.push(line);
      if (log.length > LOG_LINES) log.shift();
      const [received, at, method, url] = line.match(RECEIVED) ?? [];
      if (received) {
        arrivals.push({ at: Number(at), method, url });
        if (arrivals.length > MAX_ARRIVALS) arrivals.shift();
      } else process[name].write(`${line}\n`);
    });
  }
  child.once("close", () => { closed = true; });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (closed) {
      const takenPort = Number(output.match(/Address already in use\D*127\.0\.0\.1:(\d+)/)?.[1]);
      const reason = takenPort ? `: port ${takenPort} is already in use` : "";
      throw Object.assign(new Error(`the local server exited (${child.exitCode})${reason}`), { takenPort });
    }
    ready = output.includes("Ready on") && await fetch(baseURL, { method: "HEAD", signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
    if (ready && !closed) return;
    if (Date.now() > deadline) throw new Error('the local server did not print "Ready on" and answer within 60 s');
    await new Promise((r) => setTimeout(r, 500));
  }
}

export async function startCloudLocal({ port, testIdentity = false, build = true, publicOrigin, prepareIn, preparedIn } = {}) {
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error(`Bad --port: ${port}`);
  const upstream = publicOrigin && new URL(publicOrigin).origin;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-cloud-"));
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };
  let vars, main, emails, privateKey, kid;
  if (testIdentity) {
    ({ privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }));
    kid = crypto.randomUUID();
    const jwk = { ...crypto.createPublicKey(privateKey).export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
    main = path.join(root, "workers/local-test-identity.ts");
    emails = [TEST_EMAILS.mom, TEST_EMAILS.katte];
    vars = {
      ACCESS_ISSUER: TEST_ISSUER, ACCESS_AUD: TEST_AUD, ACCESS_ALLOWED_EMAILS: emails.join(","),
      ACCESS_HEALTH_SERVICE_ID: "bokli-local-test.access", APP_VERSION: "local", LOCAL_TEST_JWKS: JSON.stringify({ keys: [jwk] }),
    };
  } else {
    const devVars = path.join(root, "workers/.dev.vars");
    if (!fs.existsSync(devVars)) throw new Error("workers/.dev.vars is missing (see docs/scripts.md), or pass --test-identity.");
    fs.copyFileSync(devVars, path.join(dir, ".dev.vars"));
    main = path.join(root, "workers/index.ts");
    const devEnv = parseDevVars(devVars);
    emails = (devEnv.ACCESS_ALLOWED_EMAILS ?? "").split(",");
    if (emails.length < 2) throw new Error("ACCESS_ALLOWED_EMAILS needs the Operator's email, then the Admin's.");
    vars = {};
  }

  if (build) {
    execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit", env });
  }

  const base = JSON.parse(fs.readFileSync(path.join(root, "workers/wrangler.json"), "utf8"));
  delete base.$schema;
  const config = path.join(dir, "wrangler.json");
  fs.writeFileSync(config, JSON.stringify({
    ...base, name: "bokli-cloud-local", main,
    assets: { ...base.assets, directory: path.join(root, "out") },
    d1_databases: [{ binding: "BOKLI_DB", database_name: "bokli-local", database_id: "local", migrations_dir: path.join(root, "drizzle") }],
    vars,
  }, null, 2));
  const state = path.join(dir, "state");
  fs.writeFileSync(path.join(dir, "seed.sql"), seedSql(emails[0], emails[1]));
  const bundle = path.join(dir, "bundle");
  if (preparedIn) {
    for (const made of [state, bundle]) fs.cpSync(path.join(preparedIn, path.basename(made)), made, { recursive: true });
  } else {
    run(["d1", "migrations", "apply", "BOKLI_DB", "--local", "--config", config, "--persist-to", state], env);
    run(["d1", "execute", "BOKLI_DB", "--local", "--config", config, "--persist-to", state, "--file", path.join(dir, "seed.sql")], env);
    run(["deploy", "--dry-run", "--env=", "--outdir", bundle, "--config", config], env);
  }
  if (prepareIn) {
    for (const made of [state, bundle]) fs.cpSync(made, path.join(prepareIn, path.basename(made)), { recursive: true });
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  }
  const script = path.join(bundle, `${path.basename(main, ".ts")}.js`);

  let child;
  const stop = () => {
    process.off("exit", stop);
    try {
      if (child?.pid) stopGroup(child);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  };
  process.once("exit", stop);
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(128 + os.constants.signals[signal]));
  for (let starts = 1; ; starts++) {
    const serverPort = port ?? await freePort();
    const arrivals = [];
    const log = [];
    const server = child = spawn(process.execPath, [path.join(root, "scripts/cloud-server.mjs"), config, script, state, String(serverPort), ...(upstream ? [upstream] : [])],
      { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    server.once("exit", () => { stopGroup(server); child = undefined; });
    const baseURL = `http://127.0.0.1:${serverPort}`;
    try {
      await waitUntilReady(server, baseURL, { arrivals, log });
      return { baseURL, stop, child: server, arrivals, log, privateKey, kid };
    } catch (err) {
      if (!err.takenPort || err.takenPort === port || starts === MAX_STARTS) { stop(); throw err; }
      console.error(`==> ${err.message}; trying again with a new automatic port`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const prepareIn = option("--prepare-in");
  const server = await startCloudLocal({
    prepareIn,
    port: Number(option("--port") ?? 8787),
    publicOrigin: option("--public-origin"),
    testIdentity: args.includes("--test-identity"),
    build: !args.includes("--no-build"),
  });
  if (prepareIn) process.exit();
  console.log(`==> Bokli cloud build at ${server.baseURL} (Ctrl+C stops it and deletes the local data)`);
  if (server.privateKey) {
    console.log(`    Test header for mom: Cf-Access-Jwt-Assertion: ${signTestJwt(server, TEST_EMAILS.mom)}`);
  }
  server.child.on("close", (code) => process.exit(code ?? 1));
}
