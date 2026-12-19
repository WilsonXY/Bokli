import { env, fetchMock } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../index";
import { jwks } from "./jwt-fixtures";
import { close, daily, expense, records, writeFixture } from "./write-fixtures";

// The screens' real save client against the real Worker. The stub adds only what
// the browser and Cloudflare Access add; every other header must come from the client.
const origin = "https://synthetic.invalid";
type Fixture = Awaited<ReturnType<typeof writeFixture>>;
// The Worker shares this global: its own requests (Access keys) must still reach the real fetch.
const realFetch = globalThis.fetch;
afterEach(() => { vi.unstubAllGlobals(); fetchMock.assertNoPendingInterceptors(); fetchMock.deactivate(); });

interface PageOptions { lose?: (request: Request) => boolean; storage?: Map<string, string>; signedIn?: () => string }
async function openPage(fx: Fixture, identity: string, { lose = () => false, storage = new Map(), signedIn = () => identity }: PageOptions = {}) {
  vi.resetModules();
  vi.stubGlobal("window", { localStorage: {
    getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k),
  } });
  vi.stubGlobal("location", new URL(origin));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(typeof input === "string" ? new URL(input, origin) : input, init);
    if (new URL(request.url).origin !== origin) return realFetch(request);
    const headers = new Headers(request.headers);
    headers.set("Cf-Access-Jwt-Assertion", signedIn());
    headers.set("Sec-Fetch-Site", "same-origin");
    if (request.method !== "GET") headers.set("Origin", origin);
    jwks([fx.key]);
    const reply = await worker.fetch(new Request(request, { headers }), env);
    if (lose(request)) throw new TypeError("Failed to fetch");
    return reply;
  });
  return import("@/lib/cloud-client");
}

async function saved<T>(outcome: Promise<{ saved: true; result: T } | { saved: false; error: unknown }>): Promise<T> {
  const reply = await outcome;
  if (!reply.saved) throw new Error(`refused: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

it("saves and reads every page through the browser client", async () => {
  const fx = await writeFixture();
  const mom = await openPage(fx, fx.mom);
  expect((await mom.cloudIdentity()).id).toBe(1);

  const sheet = (await saved(mom.save("sheet.save", daily))).sheet;
  expect(sheet).toMatchObject({ date: daily.date, cashSen: 1200, tngSen: 300 });
  expect((await mom.cloudRead("sheets", `?date=${daily.date}`)).data?.costLines).toMatchObject([{ category: "gas", amountSen: 250 }]);
  expect(await mom.cloudRead("sheet-dates", `?month=${daily.date.slice(0, 7)}`)).toEqual({ month: daily.date.slice(0, 7), dates: [daily.date] });

  const added = (await saved(mom.save("expense.add", expense))).expense;
  expect((await mom.cloudRead("expenses", "?month=2026-01")).expenses.map((e) => e.id)).toEqual([added.id]);
  await saved(mom.save("expense.delete", { ids: [added.id] }));
  expect((await mom.cloudRead("expenses", "?month=2026-01")).expenses).toEqual([]);

  await saved(mom.save("month.close", close));
  expect((await mom.cloudRead("close", "?month=2026-01")).closeRecord).toMatchObject({ month: "2026-01", reopenedAt: null });
  expect((await mom.cloudRead("dashboard", "?month=2026-01")).tiles.find((t) => t.month === "2026-01")).toMatchObject({ status: "closed" });
  expect((await mom.cloudRead("history")).map((h) => h.month)).toEqual(["2026-01"]);

  const admin = await openPage(fx, fx.admin);
  await saved(admin.save("month.reopen", { month: "2026-01", reason: "Fix a typo" }));
  const current = (await admin.cloudRead("sheets", `?date=${daily.date}`)).data!.sheet;
  await saved(admin.save("sheet.delete", { date: daily.date, id: current.id, updatedAt: current.updatedAt }));
  expect((await admin.cloudRead("sheets", `?date=${daily.date}`)).data).toBeNull();
});

it("a save whose reply was lost is checked with the server and stored once", async () => {
  const fx = await writeFixture();
  const page = await openPage(fx, fx.mom, { lose: (r) => r.method === "POST" });
  expect(await page.save("expense.add", expense)).toMatchObject({ saved: true, result: { expense: { amountSen: 1200 } } });
  expect((await records()).operating_expenses).toMatchObject([{ amount_sen: "1200" }]);
});

it("a save whose outcome stayed unknown is checked with the server after a reload and stored once", async () => {
  const fx = await writeFixture();
  const storage = new Map<string, string>();
  const lost = await openPage(fx, fx.mom, { storage, lose: (r) => r.method === "POST" || r.url.includes("operations/status") });
  const first = await lost.save("expense.add", expense);
  expect(first).toMatchObject({ saved: false, error: { code: "outcomeUnknown" } });
  expect((await records()).operating_expenses).toMatchObject([{ amount_sen: "1200" }]);

  const reloaded = await openPage(fx, fx.mom, { storage });
  const again = await reloaded.save("expense.add", expense);
  expect(again.saved).toBe(true);
  expect((await records()).operating_expenses).toMatchObject([{ amount_sen: "1200" }]);
});

it("refuses the same Daily Sheet again when another device changed the day after its reply was lost", async () => {
  const fx = await writeFixture();
  const storage = new Map<string, string>();
  const lost = await openPage(fx, fx.mom, { storage, lose: (r) => r.method === "POST" || r.url.includes("operations/status") });
  expect(await lost.save("sheet.save", daily)).toMatchObject({ saved: false, error: { code: "outcomeUnknown" } });
  await saved((await openPage(fx, fx.admin)).save("sheet.save", { ...daily, cashSen: 25000 }));

  const { save, cloudRead } = await openPage(fx, fx.mom, { storage });
  const cash = async () => (await cloudRead("sheets", `?date=${daily.date}`)).data?.sheet.cashSen;
  expect(await save("sheet.save", daily)).toMatchObject({ saved: false, error: { code: "sheetChanged" } });
  expect(await cash()).toBe(25000);

  const reloaded = await openPage(fx, fx.mom, { storage });
  await saved(reloaded.save("sheet.save", daily));
  expect(await cash()).toBe(daily.cashSen);
});

it("refuses the same Daily Sheet again when another device deleted the day after its reply was lost", async () => {
  const fx = await writeFixture();
  const storage = new Map<string, string>();
  const lost = await openPage(fx, fx.mom, { storage, lose: (r) => r.method === "POST" || r.url.includes("operations/status") });
  await lost.save("sheet.save", daily);
  const admin = await openPage(fx, fx.admin);
  const { id, updatedAt } = (await admin.cloudRead("sheets", `?date=${daily.date}`)).data!.sheet;
  await saved(admin.save("sheet.delete", { date: daily.date, id, updatedAt }));

  const { save } = await openPage(fx, fx.mom, { storage });
  expect(await save("sheet.save", daily)).toMatchObject({ saved: false, error: { code: "sheetChanged" } });
});

it("a Daily Sheet saved again straight after a lost reply is stored once", async () => {
  const fx = await writeFixture();
  const storage = new Map<string, string>();
  const lost = await openPage(fx, fx.mom, { storage, lose: (r) => r.method === "POST" || r.url.includes("operations/status") });
  await lost.save("sheet.save", daily);
  const before = await records();
  await saved((await openPage(fx, fx.mom, { storage })).save("sheet.save", daily));
  expect(await records()).toEqual(before);
});

it("refuses a save after the signed-in user changed under an open page", async () => {
  const fx = await writeFixture();
  let login = fx.mom;
  const page = await openPage(fx, fx.mom, { signedIn: () => login });
  expect((await page.cloudIdentity()).id).toBe(1);
  login = fx.admin;
  expect(await page.save("expense.add", expense)).toMatchObject({ saved: false, error: { code: "identityChanged" } });
  expect((await records()).operating_expenses).toEqual([]);
});
