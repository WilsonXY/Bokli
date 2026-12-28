import { setLanguage } from "./settings-helpers.mjs";
const typed = "123.45";
const lateNavigationMs = 300;
const amount = { "/": "#cash-input", "/expenses": "#expense-amount-input", "/close": "#close-cash-input" };
const button = (page, name) => page.getByRole("button", { name }).filter({ visible: true }).first();
const warning = (page) => page.getByRole("dialog", { name: "Discard unsaved changes?" });
const addressIs = (address) => (url) => url.pathname + url.search === address;
const amountOn = (page, address) => page.locator(amount[address.split("?")[0]]);

const back = (page) => page.goBack({ waitUntil: "commit" });
const forward = (page) => page.goForward({ waitUntil: "commit" });
const twoBack = (page) => page.evaluate(() => history.go(-2));
const prevDay = (page) => button(page, "Prev Day").click();
const tap = (name) => (page) => page.getByRole("link", { name }).filter({ visible: true }).first().click();

async function arrive(page, address) {
  await page.waitForURL(addressIs(address));
  await page.locator('[aria-busy="true"]').waitFor({ state: "detached" });
  if (address === "/dashboard") await page.getByText("Cash vs TnG Revenue").first().waitFor();
  else if (address === "/expenses") await button(page, "Add Operating Expense").waitFor();
  else await amountOn(page, address).waitFor();
  if (address === "/") await page.locator('button[title="Next Day"]:disabled').waitFor();
  if (address.startsWith("/?date=")) await page.locator('button[title="Next Day"]:enabled').waitFor();
  if (await warning(page).count()) throw new Error(`warning shown on arrival at ${address}`);
}

async function go(page, leave, address) {
  await leave(page);
  await arrive(page, address);
}

async function expectUntouched(page, address) {
  await page.waitForURL(addressIs(address));
  const now = await amountOn(page, address).inputValue();
  if (now !== typed) throw new Error(`${address}: typed ${typed}, now "${now}"`);
}

async function expectWarning(page, leave, from) {
  await leave(page);
  await warning(page).waitFor();
  await expectUntouched(page, from);
}

async function warnStayWarnLeave(page, leave, from, to, shot = async () => {}) {
  await amountOn(page, from).fill(typed);
  await expectWarning(page, leave, from);
  await shot();
  await warning(page).getByRole("button", { name: "Keep Editing" }).click();
  await warning(page).waitFor({ state: "hidden" });
  await page.waitForTimeout(lateNavigationMs);
  await expectUntouched(page, from);
  await expectWarning(page, leave, from);
  await warning(page).getByRole("button", { name: "Discard & Leave" }).click();
  await arrive(page, to);
}

export default async function flow({ page, shot }) {
  await setLanguage(page, "en");
  await page.goto("/dashboard");
  await arrive(page, "/dashboard");
  await go(page, tap("Daily Sheet"), "/");
  await go(page, tap("Expenses"), "/expenses");
  await go(page, back, "/");
  await go(page, back, "/dashboard");
  await go(page, forward, "/");

  await warnStayWarnLeave(page, back, "/", "/dashboard", () => shot("sheet-back"));
  await go(page, forward, "/");
  if ((await amountOn(page, "/").inputValue()) === typed) throw new Error("the discarded amount came back");
  await warnStayWarnLeave(page, forward, "/", "/expenses", () => shot("sheet-forward"));
  await go(page, back, "/");
  await warnStayWarnLeave(page, tap("Expenses"), "/", "/expenses");

  await go(page, tap("Overview"), "/dashboard");
  await go(page, tap("Daily Sheet"), "/");
  await warnStayWarnLeave(page, twoBack, "/", "/expenses");

  await go(page, tap("Daily Sheet"), "/");
  await prevDay(page);
  await page.waitForURL("**/?date=*");
  const yesterday = `/${new URL(page.url()).search}`;
  await arrive(page, yesterday);
  await warnStayWarnLeave(page, back, yesterday, "/");
  await warnStayWarnLeave(page, prevDay, "/", yesterday);

  await go(page, tap("Expenses"), "/expenses");
  await button(page, "Add Operating Expense").click();
  await page.locator('form button[aria-pressed="true"]:focus').waitFor();
  await warnStayWarnLeave(page, back, "/expenses", yesterday, () => shot("expenses-back"));
  await go(page, forward, "/expenses");

  await go(page, tap("Month Close"), "/close");
  await warnStayWarnLeave(page, back, "/close", "/expenses", () => shot("month-close-back"));
  await go(page, forward, "/close");
  await go(page, back, "/expenses");
}
