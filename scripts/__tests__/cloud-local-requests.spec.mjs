import { afterEach, expect, it, vi } from "vitest";
import http from "node:http";
import net from "node:net";
import { signTestJwt, startCloudLocal, TEST_EMAILS } from "../cloud-local.mjs";
import { preparedIn } from "./build-app.mjs";

let server;

afterEach(() => {
  vi.restoreAllMocks();
  server?.stop();
  server = undefined;
});

const start = (options) => startCloudLocal({ testIdentity: true, preparedIn, build: false, ...options });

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
  const socket = net.connect(Number(port), hostname);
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
