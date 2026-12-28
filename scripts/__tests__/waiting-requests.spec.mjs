import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { trackRequests } from "../waiting-requests.mjs";

const url = "http://127.0.0.1:1/assets/app.js";
const request = (method = "GET", address = url) => ({ method: () => method, url: () => address });
const arrival = (at, method = "GET", address = url) => ({ at, method, url: address });

function track(arrivals) {
  const context = new EventEmitter();
  let now = 100_000;
  const tracker = trackRequests(arrivals, () => now);
  tracker.watch(context);
  return { context, waiting: tracker.waiting, wait: (ms) => { now += ms; } };
}

it("names a request that is still waiting, for how long, and that the server has it", () => {
  const arrivals = [];
  const { context, waiting, wait } = track(arrivals);
  context.emit("request", request("POST"));
  arrivals.push(arrival(100_005, "POST"));
  wait(15_300);
  expect(waiting()).toEqual([`POST ${url} for 15.3 s: the server received it and has not answered`]);
});

it("says when the server never received the request", () => {
  const { context, waiting, wait } = track([arrival(100_000, "POST"), arrival(100_000, "GET", `${url}?other`), arrival(90_000)]);
  context.emit("request", request());
  wait(1000);
  expect(waiting()).toEqual([`GET ${url} for 1.0 s: the server never received it`]);
});

it("does not take an answered request's arrival for the waiting one's", () => {
  const arrivals = [];
  const { context, waiting } = track(arrivals);
  const [first, second] = [request(), request()];
  context.emit("request", first);
  arrivals.push(arrival(100_000));
  context.emit("requestfinished", first);
  context.emit("request", second);
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: the server never received it`]);
});

it("says when only the rest of the answer is missing", () => {
  const { context, waiting } = track([arrival(100_000)]);
  const slow = request();
  context.emit("request", slow);
  context.emit("response", { request: () => slow, status: () => 200 });
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: answered 200, but the answer never finished`]);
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
