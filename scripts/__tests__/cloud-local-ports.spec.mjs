import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { signTestJwt, startCloudLocal, TEST_EMAILS } from "../cloud-local.mjs";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-ports-"));
const page = path.resolve("out/index.html");
const madePage = !fs.existsSync(page);
const realClose = net.Server.prototype.close;
const strangers = [];
let server;

beforeAll(() => {
  if (!madePage) return;
  fs.mkdirSync(path.dirname(page), { recursive: true });
  fs.writeFileSync(page, "<!doctype html><title>Bokli</title>");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server?.stop();
  server = undefined;
  for (const stranger of strangers.splice(0)) stranger.close();
});
afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  if (madePage) fs.rmSync(page);
});

const answerAsStranger = (socket) => {
  socket.on("error", () => {});
  socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nstranger");
};

function watchPicks(isTaken) {
  const picks = [];
  vi.spyOn(net.Server.prototype, "close").mockImplementation(function (done) {
    const { port } = this.address();
    if (!isTaken(picks.push(port))) return realClose.call(this, done);
    strangers.push(this.on("connection", answerAsStranger));
    done();
    return this;
  });
  return picks;
}

const takePort = () => new Promise((resolve) => {
  const stranger = net.createServer(answerAsStranger).listen(0, "127.0.0.1", () => resolve(stranger.address().port));
  strangers.push(stranger);
});

const start = (options) => startCloudLocal({ testIdentity: true, build: false, ...options });
const portOf = ({ baseURL }) => Number(new URL(baseURL).port);

it("moves to new ports when the chosen server port is taken before the server starts", async () => {
  vi.stubEnv("WRANGLER_LOG", "none");
  const picks = watchPicks((nth) => nth === 1);
  server = await start();
  expect(picks).toHaveLength(2);
  expect(portOf(server)).toBe(picks[1]);
  expect(await fetch(server.baseURL).then((r) => r.text())).toContain("<title>");
}, 180_000);

it("fails at once when a fixed port is taken", async () => {
  const port = await takePort();
  const picks = watchPicks(() => false);
  await expect(start({ port })).rejects.toThrow(`port ${port} is already in use`);
  expect(picks).toHaveLength(0);
}, 180_000);

it("gives up after four tries when every chosen port is taken", async () => {
  const picks = watchPicks(() => true);
  await expect(start()).rejects.toThrow(/port \d+ is already in use/);
  expect(picks).toHaveLength(4);
}, 180_000);

it("refuses a public origin without a scheme at once", async () => {
  await expect(start({ publicOrigin: "preview.example.invalid" })).rejects.toThrow("Invalid URL");
});

it("does not retry any other startup error", async () => {
  const breakServer = path.join(scratch, "break-server.cjs");
  fs.writeFileSync(breakServer, 'if (process.argv[1]?.endsWith("cloud-server.mjs")) { console.error("broken on purpose"); process.exit(3); }');
  vi.stubEnv("NODE_OPTIONS", `--require ${breakServer}`);
  const picks = watchPicks(() => false);
  await expect(start()).rejects.toThrow("the local server exited (3)");
  expect(picks).toHaveLength(1);
}, 180_000);

const processesOf = (group) => {
  try {
    return process.kill(-group, 0) && "running";
  } catch (err) {
    return err.code;
  }
};
const expectStopped = (group) => expect.poll(() => processesOf(group), { timeout: 15_000 }).toBe("ESRCH");

it.each([
  ["crashes", 'throw new Error("crash on purpose")'],
  ["loses its terminal", 'process.kill(process.pid, "SIGHUP")'],
  ["gets a second signal while it stops", 'process.prependListener("exit", () => process.kill(process.pid, "SIGTERM")); process.kill(process.pid, "SIGTERM")'],
])("leaves no server behind when the script %s", async (_, ending) => {
  const module = new URL("../cloud-local.mjs", import.meta.url).href;
  const script = `import { signTestJwt, startCloudLocal, TEST_EMAILS } from "${module}";
    const { child } = await startCloudLocal({ testIdentity: true, build: false });
    console.log("STARTED " + child.pid);
    ${ending};`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text) => { output += text; });
  await new Promise((resolve) => child.once("close", resolve));
  const group = Number(output.match(/STARTED (\d+)/)?.[1]);
  expect(group).toBeGreaterThan(1);
  await expectStopped(group);
}, 180_000);

it("leaves no server behind when the server's main process is killed", async () => {
  server = await start();
  server.child.kill("SIGKILL");
  await expectStopped(server.child.pid);
  expect(server.child.signalCode).toBe("SIGKILL");
}, 180_000);

const save = (baseURL) => new Promise((resolve) => {
  http.request(`${baseURL}/api/cloud-v1/sheets`, { method: "POST", agent: false, timeout: 5000 }, (res) => {
    res.resume().on("end", () => resolve(res.statusCode));
  }).on("timeout", function () { this.destroy(new Error("no answer in 5 s")); }).on("error", (err) => resolve(err.message)).end("{}");
});
const saves = (baseURL) => Promise.all(Array.from({ length: 10 }, () => save(baseURL)));

it("answers every request that arrives just as its idle connections close after 5 s", async () => {
  server = await start();
  const answers = new Set(await saves(server.baseURL));
  for (const idle of [4955, 4965, 4975, 4960, 4970, 4980]) {
    await new Promise((resolve) => setTimeout(resolve, idle));
    for (const answer of await saves(server.baseURL)) answers.add(answer);
  }
  expect([...answers]).toEqual([401]);
}, 180_000);

it("knows which requests reached the server, also one it never answers, and does not print them", async () => {
  const printed = vi.spyOn(process.stdout, "write");
  server = await start();
  const { hostname, port } = new URL(server.baseURL);
  const before = Date.now();
  const socket = net.connect(port, hostname);
  try {
    socket.write(`POST /api/cloud-v1/sheets?never=ends HTTP/1.1\r\nHost: ${hostname}:${port}\r\nContent-Length: 9\r\n\r\n{`);
    const url = `${server.baseURL}/api/cloud-v1/sheets?never=ends`;
    await expect.poll(() => server.arrivals.find((arrival) => arrival.url === url), { timeout: 10_000 }).toMatchObject({ method: "POST" });
    expect(Math.abs(server.arrivals.at(-1).at - before)).toBeLessThan(10_000);
    expect(server.log.join("\n")).toContain("never=ends");
    expect(printed.mock.calls.join("")).not.toContain("never=ends");
  } finally {
    socket.destroy();
  }
}, 180_000);

it("stop() ignores a process that is already gone, and nothing else", async () => {
  server = await start();
  const failKill = (code) => vi.spyOn(process, "kill").mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
  failKill("EPERM");
  expect(() => server.stop()).toThrow("EPERM");
  failKill("ESRCH");
  expect(() => server.stop()).not.toThrow();
}, 180_000);

it("accepts saves from the public origin only, as behind a tunnel", async () => {
  const publicOrigin = "https://preview.example.invalid";
  server = await start({ publicOrigin: `${publicOrigin}/ignored/` });
  const saveFrom = (origin) => fetch(`${server.baseURL}/api/cloud-v1/expenses`, {
    method: "POST",
    headers: {
      "Cf-Access-Jwt-Assertion": signTestJwt(server, TEST_EMAILS.mom), Origin: origin, "Content-Type": "application/json",
      "X-Bokli-Api-Generation": "cloud-v1", "Idempotency-Key": origin,
    },
    body: JSON.stringify({ month: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7), type: "utilities", amountSen: 100, note: null }),
  }).then((res) => res.status);
  expect(await saveFrom(publicOrigin)).toBe(201);
  expect(await saveFrom("https://other.example.invalid")).toBe(403);
}, 180_000);
