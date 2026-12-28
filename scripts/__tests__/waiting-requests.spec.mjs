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
  return { context, waiting: () => tracker.waiting()(), snapshot: tracker.waiting, wait: (ms) => { now += ms; } };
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

it("counts one arrival for one of two identical requests only", () => {
  const { context, waiting } = track([arrival(100_000)]);
  context.emit("request", request());
  context.emit("request", request());
  expect(waiting()).toEqual([
    `GET ${url} for 0.0 s: the server received it and has not answered`,
    `GET ${url} for 0.0 s: the server never received it`,
  ]);
});

it("does not take an answered request's late log line for the waiting one's", () => {
  const arrivals = [];
  const { context, waiting, wait } = track(arrivals);
  const quick = request();
  context.emit("request", quick);
  wait(2);
  context.emit("requestfinished", quick);
  arrivals.push(arrival(100_001));
  wait(100);
  context.emit("request", request());
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: the server never received it`]);
});

it("leaves the waiting request its arrival when an earlier one was dropped in the browser", () => {
  const arrivals = [];
  const { context, waiting, wait } = track(arrivals);
  const dropped = request();
  context.emit("request", dropped);
  wait(2);
  context.emit("requestfailed", dropped);
  wait(100);
  context.emit("request", request());
  arrivals.push(arrival(100_105));
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: the server received it and has not answered`]);
});

it("does not give a lost request the arrival of a later identical one that was answered", () => {
  const { context, waiting, wait } = track([arrival(100_505)]);
  context.emit("request", request());
  wait(500);
  const answered = request();
  context.emit("request", answered);
  wait(20);
  context.emit("response", { request: () => answered, status: () => 200 });
  expect(waiting()[0]).toBe(`GET ${url} for 0.5 s: the server never received it`);
});

it("leaves the waiting request its arrival when a later one was dropped in the browser", () => {
  const { context, waiting, wait } = track([arrival(100_005)]);
  context.emit("request", request());
  wait(500);
  const dropped = request();
  context.emit("request", dropped);
  wait(10);
  context.emit("requestfailed", dropped);
  expect(waiting()).toEqual([`GET ${url} for 0.5 s: the server received it and has not answered`]);
});

it("does not give a lost request the arrival of a much later one that was cancelled", () => {
  const { context, waiting, wait } = track([arrival(110_005)]);
  context.emit("request", request());
  wait(10_000);
  const cancelled = request();
  context.emit("request", cancelled);
  wait(10);
  context.emit("requestfailed", cancelled);
  expect(waiting()).toEqual([`GET ${url} for 10.0 s: the server never received it`]);
});

it("tells a lost request from a later identical one that the server still holds", () => {
  const { context, waiting, wait } = track([arrival(110_005)]);
  context.emit("request", request());
  wait(10_000);
  context.emit("request", request());
  expect(waiting()).toEqual([
    `GET ${url} for 10.0 s: the server never received it`,
    `GET ${url} for 0.0 s: the server received it and has not answered`,
  ]);
});

it("does not let an answered request take the arrival of an earlier cancelled one", () => {
  const { context, waiting, wait } = track([arrival(100_005), arrival(100_105)]);
  const [cancelled, answered] = [request(), request()];
  context.emit("request", cancelled);
  wait(10);
  context.emit("requestfailed", cancelled);
  wait(90);
  context.emit("request", answered);
  wait(20);
  context.emit("response", { request: () => answered, status: () => 200 });
  context.emit("requestfinished", answered);
  wait(80);
  context.emit("request", request());
  expect(waiting()).toEqual([`GET ${url} for 0.0 s: the server never received it`]);
});

it("judges the requests waiting at the failure by what the log shows a little later", () => {
  const arrivals = [];
  const { context, snapshot, wait } = track(arrivals);
  const [late, ended] = [request("POST"), request()];
  context.emit("request", late);
  context.emit("request", ended);
  const describe = snapshot();
  arrivals.push(arrival(100_010, "POST"), arrival(100_010));
  wait(5000);
  context.emit("requestfinished", ended);
  expect(describe()).toEqual([
    `POST ${url} for 0.0 s: the server received it and has not answered`,
    `GET ${url} for 0.0 s: it ended just after the failure`,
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
