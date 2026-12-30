import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { plainSen, type PlainSave } from "./plain-sen";

type Sent = { method: string; url: string; key: string | null; actor: string | null; body: string };
let sent: Sent[];
let replies: ((r: Request) => Response | Promise<Response>)[];
let stored: Map<string, string>;
let blocked: boolean;

beforeEach(() => {
  sent = [];
  replies = [];
  stored = new Map();
  blocked = false;
  vi.stubGlobal("location", { origin: "https://bokli.test" });
  vi.stubGlobal("window", {
    get localStorage() {
      if (blocked) throw new Error("blocked");
      return {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => void stored.set(k, v),
        removeItem: (k: string) => void stored.delete(k),
      };
    },
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(new URL(String(input instanceof Request ? input.url : input), "https://bokli.test"), input instanceof Request ? input : init);
    if (r.url.endsWith("/api/cloud-v1/identity")) return Response.json({ id: 7, role: "Operator" });
    sent.push({ method: r.method, url: r.url.replace("https://bokli.test", ""), key: r.headers.get("Idempotency-Key"), actor: r.headers.get("X-Bokli-Actor-Id"), body: await r.text() });
    return replies.shift()!(r);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function page() {
  vi.resetModules();
  const client = await import("./cloud-client");
  return { ...client, save: client.save as PlainSave, saveSheet: plainSen(client.saveSheet) };
}
const lost = () => { throw new TypeError("Failed to fetch"); };
const sheet = (cashSen: number) => ({ date: "2026-10-01" as const, updatedAt: null as string | null, cashSen, costLines: [] });
const status = (key: string | null, operation = "sheet.save") =>
  ({ method: "GET", url: `/api/cloud-v1/operations/status?operation=${operation}&operationId=${key}` });
const pending = () => JSON.parse(stored.get("bokli.pendingSaves") ?? "[]");

it("keeps one key per input and asks status before resending an unknown save", async () => {
  const { save } = await page();
  replies.push(lost, lost);
  expect(await save("sheet.save", sheet(100))).toEqual({ saved: false, error: { code: "outcomeUnknown", error: "Save outcome unknown" }, unconfirmedKey: sent[0].key });
  const key = sent[0].key;
  expect(key).toMatch(/^[0-9a-f]{32}$/);
  expect(sent.map((s) => s.actor)).toEqual(["7", "7"]);

  const stored = { sheet: { id: 1, updatedAt: "t1" } };
  replies.push(() => Response.json({ saved: true, status: 201, result: stored }), () => Response.json({ data: stored }));
  expect(await save("sheet.save", sheet(100))).toEqual({ saved: true, result: stored });
  expect(sent[2]).toMatchObject(status(key));
  expect(sent.map((s) => s.method)).toEqual(["POST", "GET", "GET", "GET"]);
  expect(pending()).toEqual([]);

  replies.push(() => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  await save("sheet.save", sheet(200));
  expect(sent[4]).toMatchObject({ method: "POST", url: "/api/cloud-v1/sheets" });
  expect(sent[4].key).not.toBe(key);
});

it("sends the same key again for an unchanged input whose save was not stored", async () => {
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  replies.push(() => Response.json({ saved: false }), () => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  expect((await save("sheet.save", sheet(100))).saved).toBe(true);
  expect(sent[3]).toMatchObject({ method: "POST", key: sent[0].key });
});

it("remembers an unconfirmed save across a reload, on every screen", async () => {
  replies.push(lost, lost);
  await (await page()).save("month.close", { month: "2026-09", cashOnHandSen: 0, tngOnHandSen: 0, confirmEmpty: true });
  const key = sent[0].key;
  expect(pending()).toMatchObject([{ operation: "month.close", key }]);

  const { save } = await page();
  replies.push(() => Response.json({ saved: true, status: 201, result: { balanced: true } }));
  expect(await save("month.close", { month: "2026-09", cashOnHandSen: 0, tngOnHandSen: 0, confirmEmpty: true }))
    .toEqual({ saved: true, result: { balanced: true } });
  expect(sent[2]).toMatchObject(status(key, "month.close"));
  expect(pending()).toEqual([]);
});

it("returns a refusal's code and forgets its key: the outcome is known", async () => {
  const { save } = await page();
  replies.push(() => Response.json({ error: "closed", code: "monthClosed" }, { status: 409 }));
  expect(await save("sheet.save", sheet(100))).toEqual({ saved: false, error: { error: "closed", code: "monthClosed" } });
  expect(pending()).toEqual([]);
  replies.push(() => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  await save("sheet.save", sheet(100));
  expect(sent[1]).toMatchObject({ method: "POST" });
  expect(sent[1].key).not.toBe(sent[0].key);
});

it("sends a Daily Sheet delete as a query with no body", async () => {
  const { save } = await page();
  replies.push(() => Response.json({ deleted: true, date: "2026-10-01" }));
  await save("sheet.delete", { date: "2026-10-01", id: 3, updatedAt: "2026-10-01T01:00:00.000Z" });
  expect(sent[0]).toMatchObject({ method: "DELETE", url: "/api/cloud-v1/sheets?date=2026-10-01&id=3&updatedAt=2026-10-01T01%3A00%3A00.000Z", body: "" });
});

it.each<[string, () => Promise<Response>, string]>([
  ["no connection", async () => lost(), "network"],
  ["a refusal with a code", async () => Response.json({ code: "unknownIdentity" }, { status: 403 }), "unknownIdentity"],
  ["an error page with no code", async () => new Response("<h1>Bad gateway</h1>", { status: 502 }), "saveError"],
])("gives a failure before sending a code: %s", async (_, answer, code) => {
  vi.stubGlobal("fetch", answer);
  const { save } = await page();
  expect(await save("expense.delete", { expenses: [{ id: 1, amountSen: 100 }] })).toMatchObject({ saved: false, error: { code } });
});

it("gives a refusal that arrives without a code the general one", async () => {
  const { save } = await page();
  replies.push(() => new Response("<h1>Too many requests</h1>", { status: 429 }));
  expect(await save("sheet.save", sheet(100))).toMatchObject({ saved: false, error: { code: "saveError" } });
});

it("leaves a read's own timeout as a timeout, not a lost connection", async () => {
  vi.stubGlobal("fetch", async () => { throw new DOMException("too slow", "TimeoutError"); });
  const { cloudRead } = await page();
  await expect(cloudRead("history")).rejects.toMatchObject({ name: "TimeoutError" });
});

it("tells the Expenses screen once which unconfirmed adds went through", async () => {
  const rental = { month: "2026-05" as const, type: "rental" as const, amountSen: 5000 };
  const wages = { month: "2026-05" as const, type: "wages" as const, amountSen: 7000 };
  replies.push(lost, lost, lost, lost);
  const first = await page();
  await first.save("expense.add", rental);
  await first.save("expense.add", wages);
  const [rentalKey, wagesKey] = [sent[0].key, sent[2].key];

  const { checkUnconfirmed } = await page();
  replies.push(
    (r) => Response.json(r.url.includes(rentalKey!) ? { saved: true, status: 201, result: {} } : { saved: false }),
    (r) => Response.json(r.url.includes(rentalKey!) ? { saved: true, status: 201, result: {} } : { saved: false }),
  );
  const answer = await checkUnconfirmed("expense.add");
  expect(answer).toMatchObject({ saved: [rental], notSaved: [wages] });
  expect(pending()).toHaveLength(2);
  answer.shown();
  expect(pending()).toMatchObject([{ key: wagesKey, reported: true }]);

  replies.push(() => Response.json({ saved: false }));
  expect(await checkUnconfirmed("expense.add")).toMatchObject({ saved: [], notSaved: [] });
  expect(await checkUnconfirmed("sheet.save")).toMatchObject({ saved: [], notSaved: [] });
});

it("drops expired and malformed entries instead of reusing them", async () => {
  const input = JSON.stringify(sheet(100));
  const old = Date.now() - 24 * 60 * 60 * 1000 - 1;
  for (const raw of [
    "not json",
    JSON.stringify({ operation: "sheet.save", input, key: "k", createdAt: Date.now() }),
    JSON.stringify([{ operation: "sheet.save", input, key: "k", createdAt: old }]),
    JSON.stringify([{ operation: "sheet.save", input: "not json", key: "k", createdAt: Date.now() }]),
    JSON.stringify([{ operation: "laptop.save", input, key: "k", createdAt: Date.now() }]),
    JSON.stringify([{ operation: "sheet.save", input, key: "", createdAt: Date.now() }]),
  ]) {
    stored.set("bokli.pendingSaves", raw);
    sent = [];
    const { save } = await page();
    replies.push(() => Response.json({ sheet: { id: 1 } }, { status: 201 }));
    await save("sheet.save", sheet(100));
    expect(sent.map((s) => s.method)).toEqual(["POST"]);
    expect(sent[0].key).not.toBe("k");
  }
});

it("still remembers an unconfirmed save 23 hours later", async () => {
  const first = await page();
  replies.push(lost, lost);
  await first.save("sheet.save", sheet(100));
  const later = Date.now() + 23 * 60 * 60 * 1000;
  vi.spyOn(Date, "now").mockReturnValue(later);
  const { save } = await page();
  replies.push(() => Response.json({ saved: false }), () => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  expect((await save("sheet.save", sheet(100))).saved).toBe(true);
  expect(sent[2]).toMatchObject(status(sent[0].key));
  expect(sent[3]).toMatchObject({ method: "POST", key: sent[0].key });
});

it("still reuses a key within the page when browser storage is blocked", async () => {
  blocked = true;
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  replies.push(() => Response.json({ saved: false }), () => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  expect((await save("sheet.save", sheet(100))).saved).toBe(true);
  expect(sent[3]).toMatchObject({ method: "POST", key: sent[0].key });
});

it("never lets an older unconfirmed save answer for a later save of the same record", async () => {
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  replies.push(() => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  await save("sheet.save", sheet(150));
  replies.push(() => Response.json({ sheet: { id: 1 } }, { status: 201 }));
  expect((await save("sheet.save", sheet(100))).saved).toBe(true);
  expect(sent[3]).toMatchObject({ method: "POST", url: "/api/cloud-v1/sheets" });
  expect(sent[3].key).not.toBe(sent[0].key);
});

it("sends nothing while it can't tell whether the save being corrected went through", async () => {
  const { saveSheet } = await page();
  replies.push(lost, lost);
  const { unconfirmedKey } = await saveSheet(sheet(100), null);
  expect(unconfirmedKey).toBe(sent[0].key);
  replies.push(lost);
  expect(await saveSheet(sheet(150), unconfirmedKey)).toMatchObject({ reply: { saved: false, error: { code: "outcomeUnknown" } }, updatedAt: null, unconfirmedKey });
  expect(sent[2]).toMatchObject(status(sent[0].key));
  expect(sent).toHaveLength(3);
  expect(pending()).toMatchObject([{ key: sent[0].key }]);
});

it("keeps every unconfirmed Operating Expense add: each one adds", async () => {
  const { save } = await page();
  replies.push(lost, lost, lost, lost);
  await save("expense.add", { month: "2026-05", type: "rental", amountSen: 5000 });
  await save("expense.add", { month: "2026-05", type: "wages", amountSen: 7000 });
  expect(pending()).toHaveLength(2);
});

it("treats a status answer of saved without a result as unknown", async () => {
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  replies.push(() => Response.json({ saved: true }));
  expect(await save("sheet.save", sheet(100))).toMatchObject({ saved: false, error: { code: "outcomeUnknown" } });
  expect(pending()).toHaveLength(1);
});

it.each([
  ["cannot be read", lost],
  ["arrives cut off", () => new Response('{"data":{"sheet"')],
])("stays unknown and keeps the key when the day %s after a saved answer", async (_, dayReply) => {
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  replies.push(() => Response.json({ saved: true, status: 201, result: { sheet: { id: 1, updatedAt: "t1" } } }), dayReply);
  expect(await save("sheet.save", sheet(100))).toMatchObject({ saved: false, error: { code: "outcomeUnknown" } });
  expect(sent[3]).toMatchObject({ method: "GET", url: "/api/cloud-v1/sheets?date=2026-10-01" });
  expect(pending()).toMatchObject([{ key: sent[0].key }]);
});

it("refuses when the day was deleted and entered again within the same second", async () => {
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  const day = (id: number) => ({ sheet: { id, updatedAt: "2026-10-01 01:00:00" } });
  replies.push(() => Response.json({ saved: true, status: 201, result: day(1) }), () => Response.json({ data: day(2) }));
  expect(await save("sheet.save", sheet(100))).toMatchObject({ saved: false, error: { code: "sheetChanged" } });
});

const savedAnswer = () => Response.json({ saved: true, status: 201, result: { sheet: { id: 1, updatedAt: "t1" } } });
it.each([
  ["status check", []],
  ["day read", [savedAnswer]],
])("gives up on a stalled %s at the read deadline and keeps the key", async (_, before) => {
  const { save, READ_DEADLINE_MS } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  replies.push(...before, (r) => new Promise((_resolve, reject) => {
    r.signal.addEventListener("abort", () => reject(r.signal.reason));
    deadline.abort();
  }));
  expect(await save("sheet.save", sheet(100))).toMatchObject({ saved: false, error: { code: "outcomeUnknown" } });
  expect(timeout).toHaveBeenLastCalledWith(READ_DEADLINE_MS);
  expect(pending()).toMatchObject([{ key: sent[0].key }]);
});

it("keeps the key when the resend after a not-saved answer loses its reply too", async () => {
  const { save } = await page();
  replies.push(lost, lost);
  await save("sheet.save", sheet(100));
  replies.push(() => Response.json({ saved: false }), lost, lost);
  expect(await save("sheet.save", sheet(100))).toMatchObject({ saved: false, error: { code: "outcomeUnknown" } });
  expect(pending()).toMatchObject([{ key: sent[0].key }]);
});

it("leaves unconfirmed adds untouched when the server can't be asked", async () => {
  replies.push(lost, lost);
  await (await page()).save("expense.add", { month: "2026-05", type: "rental", amountSen: 5000 });
  const before = pending();
  const { checkUnconfirmed } = await page();
  replies.push(lost);
  const answer = await checkUnconfirmed("expense.add");
  expect(answer).toMatchObject({ saved: [], notSaved: [] });
  answer.shown();
  expect(pending()).toEqual(before);
});

it("lets a Month Close after a reopen go through, even with the same counts", async () => {
  const counts = { month: "2026-09" as const, cashOnHandSen: 100, tngOnHandSen: 0, confirmEmpty: true };
  const { save } = await page();
  replies.push(lost, lost);
  await save("month.close", counts);
  replies.push(() => Response.json({ close: {}, message: "reopened" }));
  await save("month.reopen", { month: "2026-09", reason: "fix a sheet" });
  replies.push(() => Response.json({ balanced: true }, { status: 201 }));
  expect((await save("month.close", counts)).saved).toBe(true);
  expect(sent[3]).toMatchObject({ method: "POST", url: "/api/cloud-v1/close" });
  expect(sent[3].key).not.toBe(sent[0].key);
});
