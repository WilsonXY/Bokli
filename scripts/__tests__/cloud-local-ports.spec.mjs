import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startCloudLocal } from "../cloud-local.mjs";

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

it("moves to new ports when the chosen server port is taken before wrangler starts", async () => {
  vi.stubEnv("WRANGLER_LOG", "none");
  const picks = watchPicks((nth) => nth === 1);
  server = await start();
  expect(picks).toHaveLength(4);
  expect(portOf(server)).toBe(picks[2]);
  expect(await fetch(server.baseURL).then((r) => r.text())).toContain("<title>");
}, 180_000);

it("keeps a fixed port when only the debugger port is taken", async () => {
  const probe = net.createServer();
  const port = await new Promise((resolve) => probe.listen(0, "127.0.0.1", () => resolve(probe.address().port)));
  await new Promise((resolve) => probe.close(resolve));
  const picks = watchPicks((nth) => nth === 1);
  server = await start({ port });
  expect(picks).toHaveLength(2);
  expect(portOf(server)).toBe(port);
}, 180_000);

it("fails at once when a fixed port is taken", async () => {
  const port = await takePort();
  const picks = watchPicks(() => false);
  await expect(start({ port })).rejects.toThrow(`port ${port} is already in use`);
  expect(picks).toHaveLength(1);
}, 180_000);

it("gives up after four tries when every chosen port is taken", async () => {
  const picks = watchPicks(() => true);
  await expect(start()).rejects.toThrow(/port \d+ is already in use/);
  expect(picks).toHaveLength(8);
}, 180_000);

it("does not retry any other startup error", async () => {
  const breakDev = path.join(scratch, "break-dev.cjs");
  fs.writeFileSync(breakDev, 'if (process.argv.includes("dev")) { console.error("broken on purpose"); process.exit(3); }');
  vi.stubEnv("NODE_OPTIONS", `--require ${breakDev}`);
  const picks = watchPicks(() => false);
  await expect(start()).rejects.toThrow("wrangler dev exited (3)");
  expect(picks).toHaveLength(2);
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
  const script = `import { startCloudLocal } from "${module}";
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

it("leaves no server behind when wrangler's main process is killed", async () => {
  server = await start();
  server.child.kill("SIGKILL");
  await expectStopped(server.child.pid);
}, 180_000);

it("stop() ignores a process that is already gone, and nothing else", async () => {
  server = await start();
  const failKill = (code) => vi.spyOn(process, "kill").mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
  failKill("EPERM");
  expect(() => server.stop()).toThrow("EPERM");
  failKill("ESRCH");
  expect(() => server.stop()).not.toThrow();
}, 180_000);
