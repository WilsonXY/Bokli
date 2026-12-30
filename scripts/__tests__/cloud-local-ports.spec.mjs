import { afterAll, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startCloudLocal } from "../cloud-local.mjs";
import { preparedIn } from "./build-app.mjs";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-ports-"));
const realClose = net.Server.prototype.close;
const strangers = [];
let server;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server?.stop();
  server = undefined;
  for (const stranger of strangers.splice(0)) stranger.close();
});
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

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
  const stranger = net.createServer(answerAsStranger).listen(0, "127.0.0.1", () => resolve(stranger.address()["port"]));
  strangers.push(stranger);
});

const start = (options) => startCloudLocal({ testIdentity: true, preparedIn, build: false, ...options });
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
