import { afterEach, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { startCloudLocal } from "../cloud-local.mjs";
import { preparedIn } from "./build-app.mjs";

let server;

afterEach(() => {
  vi.restoreAllMocks();
  server?.stop();
  server = undefined;
});

const start = () => startCloudLocal({ testIdentity: true, preparedIn, build: false });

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
    const { child } = await startCloudLocal({ testIdentity: true, build: false, preparedIn: ${JSON.stringify(preparedIn)} });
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

it("stop() ignores a process that is already gone, and nothing else", async () => {
  server = await start();
  const failKill = (code) => vi.spyOn(process, "kill").mockImplementationOnce(() => { throw Object.assign(new Error(code), { code }); });
  failKill("EPERM");
  expect(() => server.stop()).toThrow("EPERM");
  failKill("ESRCH");
  expect(() => server.stop()).not.toThrow();
}, 180_000);
