import { env, fetchMock } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import { jwks } from "./jwt-fixtures";
import { close, daily, expense, records, shown, writeFixture } from "./write-fixtures";

// The screens' real save client against the real Worker. The stub adds only what
// the browser and Cloudflare Access add; every other header must come from the client.
const origin = "https://synthetic.invalid";
type Fixture = Awaited<ReturnType<typeof writeFixture>>;
// The Worker shares this global: its own requests (Access keys) must still reach the real fetch.
const realFetch = globalThis.fetch;
afterEach(() => { vi.unstubAllGlobals(); fetchMock.assertNoPendingInterceptors(); fetchMock.deactivate(); });

interface PageOptions { lose?: (request: Request) => boolean; offline?: () => boolean; storage?: Map<string, string>; signedIn?: () => string }
async function openPage(fx: Fixture, identity: string, { lose = () => false, offline = () => false, storage = new Map(), signedIn = () => identity }: PageOptions = {}) {
  const switchTo = () => {
    vi.stubGlobal("window", { localStorage: {
      getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k),
    } });
    vi.stubGlobal("location", new URL(origin));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(typeof input === "string" ? new URL(input, origin) : input, init);
      if (new URL(request.url).origin !== origin) return realFetch(request);
      if (offline()) throw new TypeError("Failed to fetch");
      const headers = new Headers(request.headers);
      headers.set("Cf-Access-Jwt-Assertion", signedIn());
      headers.set("Sec-Fetch-Site", "same-origin");
      if (request.method !== "GET") headers.set("Origin", origin);
      jwks([fx.key]);
      const reply = await worker.fetch(new Request(request, { headers }), env);
      if (lose(request)) throw new TypeError("Failed to fetch");
      return reply;
    });
  };
  vi.resetModules();
  switchTo();
  return { ...(await import("@/lib/cloud-client")), switchTo };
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
  await saved(mom.save("expense.delete", { expenses: [added] }));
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
  await saved((await openPage(fx, fx.admin)).save("sheet.save", { ...daily, ...(await shown()), cashSen: 25000 }));

  const { save, cloudRead } = await openPage(fx, fx.mom, { storage });
  const cash = async () => (await cloudRead("sheets", `?date=${daily.date}`)).data?.sheet.cashSen;
  expect(await save("sheet.save", daily)).toMatchObject({ saved: false, error: { code: "sheetChanged" } });
  expect(await cash()).toBe(25000);

  const reloaded = await openPage(fx, fx.mom, { storage });
  await saved(reloaded.save("sheet.save", { ...daily, ...(await shown()) }));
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

const saveOrStatus = (r: Request) => r.method === "POST" || r.url.includes("operations/status");
const changed = (code: string) => ({ saved: false, error: { code } });
type Page = Awaited<ReturnType<typeof openPage>>;
const shownDay = async (page: Page) => (await page.cloudRead("sheets", `?date=${daily.date}`)).data?.sheet ?? null;
const shownExpenses = async (page: Page) => (await page.cloudRead("expenses", "?month=2026-01")).expenses.map(({ id, amountSen }) => ({ id, amountSen }));

describe("two devices with the same record open", () => {
  it("refuses a Daily Sheet save from a page that still shows the day empty, until it is reloaded", async () => {
    const fx = await writeFixture();
    const a = await openPage(fx, fx.mom);
    expect(await shownDay(a)).toBeNull();
    const b = await openPage(fx, fx.mom);
    await saved(b.save("sheet.save", { ...daily, cashSen: 25000, updatedAt: null }));

    a.switchTo();
    const stale = { ...daily, cashSen: 10000, updatedAt: null };
    expect(await a.save("sheet.save", stale)).toMatchObject(changed("sheetChanged"));
    expect(await a.save("sheet.save", stale)).toMatchObject(changed("sheetChanged"));
    expect(await shownDay(a)).toMatchObject({ cashSen: 25000 });

    const reloaded = await openPage(fx, fx.mom);
    const { updatedAt } = (await shownDay(reloaded))!;
    await saved(reloaded.save("sheet.save", { ...stale, updatedAt }));
    expect(await shownDay(reloaded)).toMatchObject({ cashSen: 10000 });
  });

  it("refuses a Daily Sheet save over a day another device changed or deleted", async () => {
    const fx = await writeFixture();
    const a = await openPage(fx, fx.mom);
    const first = (await saved(a.save("sheet.save", { ...daily, updatedAt: null }))).sheet;
    const second = (await saved(a.save("sheet.save", { ...daily, cashSen: 25000, updatedAt: first.updatedAt }))).sheet;
    expect(await a.save("sheet.save", { ...daily, cashSen: 1, updatedAt: first.updatedAt })).toMatchObject(changed("sheetChanged"));
    expect(await shownDay(a)).toMatchObject({ cashSen: 25000 });

    await saved(a.save("sheet.delete", { date: daily.date, id: second.id, updatedAt: second.updatedAt }));
    expect(await a.save("sheet.save", { ...daily, cashSen: 1, updatedAt: second.updatedAt })).toMatchObject(changed("sheetChanged"));
    expect(await shownDay(a)).toBeNull();
  });

  it("refuses a save pressed again after the first never reached the server and another device saved", async () => {
    const fx = await writeFixture();
    let offline = false;
    const a = await openPage(fx, fx.mom, { offline: () => offline });
    await a.cloudIdentity();
    offline = true;
    const input = { ...daily, cashSen: 10000, updatedAt: null };
    expect(await a.save("sheet.save", input)).toMatchObject(changed("outcomeUnknown"));
    await saved((await openPage(fx, fx.mom)).save("sheet.save", { ...daily, cashSen: 25000, updatedAt: null }));

    a.switchTo();
    offline = false;
    expect(await a.save("sheet.save", input)).toMatchObject(changed("sheetChanged"));
    expect(await shownDay(a)).toMatchObject({ cashSen: 25000 });
  });

  it("refuses to delete an Operating Expense that grew on another device, until it is reloaded", async () => {
    const fx = await writeFixture();
    const a = await openPage(fx, fx.mom);
    await saved(a.save("expense.add", { ...expense, amountSen: 100 }));
    await saved(a.save("expense.add", { ...expense, type: "wages", amountSen: 70 }));
    const shown = await shownExpenses(a);
    await saved((await openPage(fx, fx.mom)).save("expense.add", { ...expense, amountSen: 50 }));

    a.switchTo();
    expect(await a.save("expense.delete", { expenses: shown })).toMatchObject(changed("expenseChanged"));
    expect(await a.save("expense.delete", { expenses: shown })).toMatchObject(changed("expenseChanged"));
    expect((await shownExpenses(a)).map((e) => e.amountSen)).toEqual([150, 70]);

    const reloaded = await openPage(fx, fx.mom);
    expect(await saved(reloaded.save("expense.delete", { expenses: await shownExpenses(reloaded) }))).toEqual({ deleted: 2 });
  });
});

describe("after a save whose reply was lost", () => {
  it("lets her correct the figures without blaming another device, also when the correction's reply is lost", async () => {
    const fx = await writeFixture();
    let lossy = true;
    const page = await openPage(fx, fx.mom, { lose: (r) => {
      if (r.method === "POST") lossy = true;
      return lossy && saveOrStatus(r);
    } });
    expect(await page.save("sheet.save", { ...daily, updatedAt: null })).toMatchObject(changed("outcomeUnknown"));
    lossy = false;
    const corrected = { ...daily, cashSen: 2000, updatedAt: null };
    expect(await page.save("sheet.save", corrected)).toMatchObject(changed("outcomeUnknown"));
    lossy = false;
    expect(await page.save("sheet.save", corrected)).toMatchObject({ saved: true });
    expect(await shownDay(page)).toMatchObject({ cashSen: 2000 });
  });

  it("still refuses the corrected figures when another device changed the day in between", async () => {
    const fx = await writeFixture();
    let lossy = true;
    const a = await openPage(fx, fx.mom, { lose: (r) => lossy && saveOrStatus(r) });
    await a.save("sheet.save", { ...daily, updatedAt: null });
    lossy = false;
    const b = await openPage(fx, fx.mom);
    await saved(b.save("sheet.save", { ...daily, cashSen: 25000, updatedAt: (await shownDay(b))!.updatedAt }));

    a.switchTo();
    expect(await a.save("sheet.save", { ...daily, cashSen: 2000, updatedAt: null })).toMatchObject(changed("sheetChanged"));
    expect(await shownDay(a)).toMatchObject({ cashSen: 25000 });
  });

  it("refuses another tab of the same browser that never showed that save", async () => {
    const fx = await writeFixture();
    const storage = new Map<string, string>();
    const otherTab = await openPage(fx, fx.mom, { storage });
    expect(await shownDay(otherTab)).toBeNull();
    const lost = await openPage(fx, fx.mom, { storage, lose: saveOrStatus });
    await lost.save("sheet.save", { ...daily, updatedAt: null });

    otherTab.switchTo();
    expect(await otherTab.save("sheet.save", { ...daily, cashSen: 2000, updatedAt: null })).toMatchObject(changed("sheetChanged"));
    expect(await shownDay(otherTab)).toMatchObject({ cashSen: daily.cashSen });
  });
});
