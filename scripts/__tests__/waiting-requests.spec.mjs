import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { trackRequests } from "../waiting-requests.mjs";

const url = "http://127.0.0.1:1/assets/app.js";
const request = (method = "GET", address = url) => ({ method: () => method, url: () => address });
const arrival = (at, method = "GET", address = url) => ({ at, method, url: address });
const notLogged = "the server logged no such request, looking from 1 s before its start";

function track(arrivals) {
  const context = new EventEmitter();
  let now = 100_000;
  const tracker = trackRequests(arrivals, () => now);
  tracker.watch(context);
  return { context, waiting: () => tracker.waiting()(), snapshot: tracker.waiting, wait: (ms) => { now += ms; } };
}

it("says when the server logged no such request", () => {
  const { context, waiting, wait } = track([arrival(100_000, "POST"), arrival(100_000, "GET", `${url}?other`), arrival(98_999)]);
  context.emit("request", request());
  wait(1000);
  expect(waiting()).toEqual([`GET ${url} for 1.0 s: ${notLogged}`]);
});

it("names a request that is still waiting, for how long, and when the server logged it", () => {
  const { context, waiting, wait } = track([arrival(100_005, "POST")]);
  context.emit("request", request("POST", `${url}#top`));
  wait(15_300);
  expect(waiting()).toEqual([`POST ${url}#top for 15.3 s: the server logged this method and address at +5 ms from its start`]);
});

it("gives every time the server logged that address, without saying which one is this request", () => {
  const { context, waiting, wait } = track([arrival(99_800), arrival(100_000), arrival(110_005)]);
  const answered = request();
  context.emit("request", request());
  context.emit("request", answered);
  context.emit("requestfinished", answered);
  wait(15_000);
  expect(waiting()).toEqual([`GET ${url} for 15.0 s: the server logged this method and address at -200 ms, +0 ms, +10005 ms from its start`]);
});

it("gives the status when only the rest of the answer is missing", () => {
  const { context, waiting } = track([arrival(100_000)]);
  const slow = request();
  context.emit("request", slow);
  context.emit("response", { request: () => slow, status: () => 200 });
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: status 200 received; the server logged this method and address at +0 ms from its start`]);
});

it("describes the requests waiting at the failure by what is known a little later", () => {
  const arrivals = [];
  const { context, snapshot, wait } = track(arrivals);
  const [late, ended] = [request("POST"), request()];
  context.emit("request", late);
  context.emit("request", ended);
  const describe = snapshot();
  arrivals.push(arrival(100_010, "POST"));
  wait(5000);
  context.emit("requestfailed", ended);
  expect(describe()).toEqual([
    `POST ${url} for 0.0 s: the server logged this method and address at +10 ms from its start`,
    `GET ${url} for 0.0 s: ended just after the failure; ${notLogged}`,
  ]);
});

it("lists nothing once every request finished or failed", () => {
  const { context, waiting } = track([]);
  const [done, failed] = [request(), request()];
  context.emit("request", done);
  context.emit("request", failed);
  context.emit("requestfinished", done);
  context.emit("requestfailed", failed);
  expect(waiting()).toEqual([]);
});

it("does not guess about a server whose log it cannot see", () => {
  const { context, waiting } = track(undefined);
  context.emit("request", request());
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: this server's log is not visible here`]);
});
