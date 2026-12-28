import { setLanguage } from "./settings-helpers.mjs";
const expectValue = async (input, value) => {
  for (let i = 0; i < 50 && (await input.inputValue()) !== value; i++) await new Promise((r) => setTimeout(r, 100));
  if ((await input.inputValue()) !== value) throw new Error(`expected ${value}, got ${await input.inputValue()}`);
};
const stored = (page) => page.evaluate(async () => {
  const res = await fetch("/api/cloud-v1/sheets");
  if (!res.ok) throw new Error(`sheet read ${res.status}`);
  const { data } = await res.json();
  if (!data) return "none";
  const lines = data.costLines.map((l) => `${l.category}:${l.amountSen}:${l.note ?? ""}${l.paidFromCash ? ":cash" : ""}`).sort().join(",");
  return `cash ${data.sheet.cashSen}, tng ${data.sheet.tngSen}, costs ${lines}`;
});
const expectStored = async (page, want) => {
  let got;
  for (let i = 0; i < 50 && (got = await stored(page)) !== want; i++) await new Promise((r) => setTimeout(r, 100));
  if (got !== want) throw new Error(`stored ${got}, want ${want}`);
};
const costs = (page) => page.getByRole("region", { name: "Daily Costs", exact: true });
const categoryFocusedAfterAdd = (page) => costs(page).locator('button[aria-pressed="true"]:focus').waitFor();
const costRows = (page) => costs(page).locator("[aria-expanded]");
const expectRows = async (page, want) => {
  let got;
  for (let i = 0; i < 50; i++) {
    got = (await costRows(page).allInnerTexts()).map((t) => t.replace(/\s+/g, "").match(/RM[\d,.]+$/)?.[0]).join(" ");
    if (got === want) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`rows ${got}, want ${want}`);
};
async function openCalendar(page) {
  await page.getByTitle("Pick a date").click();
  return page.getByRole("dialog", { name: "Pick a date" }).locator('button[aria-current="date"]');
}
// "No dot" must hold for a second, so a dot drawn late still fails it.
async function expectSavedDot(page, today, saved) {
  if (saved) await today.locator("[data-saved-dot]").waitFor({ state: "attached" });
  else for (let i = 0; i < 10; i++) {
    if (await today.locator("[data-saved-dot]").count()) throw new Error("today has a dot, want none");
    await page.waitForTimeout(100);
  }
  const heard = await today.evaluate((b) => document.getElementById(b.getAttribute("aria-describedby") ?? "")?.textContent ?? "");
  const dots = await today.locator("[data-saved-dot]").count();
  if (heard !== (saved ? "Saved" : "") || dots !== (saved ? 1 : 0)) throw new Error(`today: dots ${dots}, heard "${heard}", want saved=${saved}`);
}
const sheetDatesRead = (page) => page.waitForResponse((r) => r.url().includes("/api/cloud-v1/sheet-dates?month="));
async function expectRead(response, date, saved) {
  const { dates } = await (await response).json();
  if (dates.includes(date) !== saved) throw new Error(`sheet-dates ${JSON.stringify(dates)}, want ${date} saved=${saved}`);
}
async function save(page) {
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await page.getByText("Daily Sheet saved successfully").filter({ visible: true }).first().waitFor();
}
async function refusedDeleteShowsOtherDevice(page, other, amount, shot) {
  await other.goto("/");
  await other.locator("#cash-input").fill(amount);
  await save(other);
  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("alert").waitFor();
  await expectValue(page.locator("#cash-input"), amount);
  await shot(`delete-refused-${amount}`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await shot(`delete-refused-${amount}-cancelled`);
  if (await page.getByText(/^Unsaved/).filter({ visible: true }).count()) throw new Error("unsaved after a refused delete");
  if (await page.getByRole("button", { name: "Save Sheet" }).isEnabled()) throw new Error("Save enabled after a refused delete");
}
async function savingAgainAfterLostReplyKeepsOtherDevice(page, other, shot) {
  const unsure = page.getByRole("alert").filter({ hasText: "Not sure it saved" });
  const refused = page.getByRole("alert").filter({ hasText: "so nothing was saved" });
  const expectSaveStillRefused = async () => {
    await refused.getByRole("button", { name: "Close" }).click();
    await refused.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Save Sheet" }).click();
    await refused.or(page.getByRole("button", { name: "Confirm & Save" })).waitFor();
    if (await page.getByRole("dialog").count()) throw new Error("save allowed before a reload");
    if (!(await stored(page)).startsWith("cash 33000,")) throw new Error(`other device's cash lost: ${await stored(page)}`);
  };
  const loseReply = async (route) => {
    if (route.request().method() === "POST") await route.fetch();
    if (route.request().method() === "POST" || route.request().url().includes("operations/status")) await route.abort();
    else await route.continue();
  };
  await page.route("**/api/cloud-v1/**", loseReply);
  await page.locator("#cash-input").fill("320");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await unsure.waitFor();
  await shot("save-reply-lost");
  await page.unroute("**/api/cloud-v1/**", loseReply);

  await other.goto("/");
  await expectValue(other.locator("#cash-input"), "320");
  await other.locator("#cash-input").fill("330");
  await save(other);

  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await refused.waitFor();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await shot("save-refused-day-changed");
  await expectSaveStillRefused();
  await shot("save-still-refused-before-reload");

  await page.getByRole("button", { name: "Discard changes" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard Changes" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await refused.waitFor();
  await page.getByRole("button", { name: "Prev Day" }).click();
  await page.waitForURL("**/?date=*");
  await expectValue(page.locator("#cash-input"), "");
  await page.getByRole("button", { name: "Next Day" }).click();
  await expectValue(page.locator("#cash-input"), "330");
  await page.locator("#cash-input").fill("320");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await refused.or(page.getByRole("button", { name: "Confirm & Save" })).waitFor();
  await expectSaveStillRefused();
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await expectValue(page.locator("#cash-input"), "330");
  await shot("save-refused-reloaded");
  await page.locator("#cash-input").fill("320");
  await save(page);
  if (!(await stored(page)).startsWith("cash 32000,")) throw new Error(`save after reload not stored: ${await stored(page)}`);
}
const saveRefused = (page) => page.getByRole("alert").filter({ hasText: "so nothing was saved" });
async function outdatedScreenCannotSaveEvenAfterARefresh(page, other, shot) {
  await other.goto("/");
  await other.locator("#cash-input").fill("340");
  await save(other);
  await page.locator("#cash-input").fill("350");
  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  const dialog = page.getByRole("dialog");
  const refreshed = page.waitForResponse((r) => r.url().endsWith("/api/cloud-v1/sheets") && r.request().method() === "GET");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("alert").waitFor();
  await (await refreshed).finished();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await expectValue(page.locator("#cash-input"), "350");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await saveRefused(page).waitFor();
  if (!(await stored(page)).startsWith("cash 34000,")) throw new Error(`other device's cash lost: ${await stored(page)}`);
  await shot("outdated-save-refused-after-refresh");
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await expectValue(page.locator("#cash-input"), "340");
}
async function correctionAfterLostReplyAndRefusedDeleteSaves(page, shot) {
  const loseReply = async (route) => {
    if (route.request().method() === "POST") await route.fetch();
    await route.abort();
  };
  const lossy = (url) => url.pathname.endsWith("/operations/status") || url.pathname.endsWith("/sheets");
  await page.locator("#cash-input").fill("341");
  await page.route(lossy, loseReply);
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await page.getByRole("alert").filter({ hasText: "Not sure it saved" }).waitFor();
  await page.unroute(lossy, loseReply);
  const dialog = page.getByRole("dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("alert").waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator("#cash-input").fill("342");
  await save(page);
  if (!(await stored(page)).startsWith("cash 34200,")) throw new Error(`correction not stored: ${await stored(page)}`);
  await shot("corrected-after-lost-reply");
}
async function emptyScreenCannotReplaceOtherDevicesDay(page, other, shot) {
  await other.goto("/");
  await other.locator("#cash-input").fill("250");
  await save(other);
  await page.locator("#cash-input").fill("100");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await saveRefused(page).waitFor();
  await expectStored(page, "cash 25000, tng 0, costs ");
  await shot("empty-day-save-refused");
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await expectValue(page.locator("#cash-input"), "250");
  await page.locator("#cash-input").fill("100");
  await save(page);
  await expectStored(page, "cash 10000, tng 0, costs ");
  await shot("empty-day-saved-after-reload");
}
async function todayLinkKeepsTypingOnTodaysSheet(page, todayDate) {
  await page.goto(`/?date=${todayDate}`);
  await page.locator("#cash-input").fill("77");
  await page.getByRole("link", { name: "Daily Sheet" }).filter({ visible: true }).first().click();
  await page.waitForTimeout(300);
  if (await page.getByRole("dialog").count()) throw new Error("warned although today's sheet is already open");
  await page.waitForURL(`**/?date=${todayDate}`);
  await expectValue(page.locator("#cash-input"), "77");
}
const tapLink = (page, name) => page.getByRole("link", { name }).filter({ visible: true }).first().click();
async function leavingAfterStayingGoesToTheNewPlace(page) {
  const warning = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await tapLink(page, "Expenses");
  await warning.getByRole("button", { name: "Keep Editing" }).click();
  await warning.waitFor({ state: "hidden" });
  await tapLink(page, "Overview");
  await warning.getByRole("button", { name: "Discard & Leave" }).click();
  await page.waitForURL("**/dashboard");
}
async function backWaitsForASave(page) {
  await tapLink(page, "Daily Sheet");
  await page.locator("#cash-input").fill("78");
  let releaseSave;
  const held = new Promise((resolve) => { releaseSave = resolve; });
  await page.route("**/api/cloud-v1/sheets", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  const saving = page.waitForRequest((r) => r.method() === "POST");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await saving;
  await page.goBack({ waitUntil: "commit" });
  await page.waitForTimeout(300);
  if (await page.getByRole("dialog", { name: "Discard unsaved changes?" }).count()) throw new Error("offered to discard during a save");
  if (new URL(page.url()).pathname !== "/") throw new Error(`left during a save, now on ${page.url()}`);
  releaseSave();
  await page.getByText("Daily Sheet saved successfully").filter({ visible: true }).first().waitFor();
  await page.unroute("**/api/cloud-v1/sheets");
  await expectStored(page, "cash 7800, tng 0, costs ");
  await page.goBack({ waitUntil: "commit" });
  await page.waitForURL("**/dashboard");
}
async function doubleTapIsOneStepBack(page) {
  await tapLink(page, "Daily Sheet");
  await page.getByRole("button", { name: "Prev Day" }).evaluate(async (prevDay) => {
    prevDay.click();
    for (let i = 0; i < 1000 && !location.search; i++) await null;
    if (!location.search) throw new Error("the address did not change");
    prevDay.click();
  });
  await page.locator('button[title="Next Day"]:enabled').waitFor();
  await page.goBack({ waitUntil: "commit" });
  await page.waitForURL((url) => url.pathname === "/" && !url.search);
  await page.locator('button[title="Next Day"]:disabled').waitFor();
}
const expectFocused = async (field, what) => {
  for (let i = 0; i < 20; i++) {
    if (await field.evaluate((el) => el === document.activeElement)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} is not focused`);
};
async function savingTwiceFocusesTheFieldWithTheError(page, field, message) {
  for (const attempt of ["first", "second"]) {
    await page.getByRole("button", { name: "Save Sheet" }).click();
    await costs(page).getByRole("alert").filter({ hasText: message }).waitFor();
    await expectFocused(field, `the field with the error, ${attempt} save,`);
    await field.blur();
  }
}
async function discardKeepsTheSameLineOpen(page, shot) {
  await costs(page).getByRole("button", { name: /^Delete.*Restock/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expectRows(page, "RM12.50");
  await costRows(page).first().click();
  await expectValue(costs(page).getByPlaceholder("Describe this cost (required)"), "ice");
  await page.getByRole("button", { name: "Discard changes" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard Changes" }).click();
  await expectRows(page, "RM90.00 RM12.50");
  const open = await costRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-expanded")).join(" "));
  if (open !== "false true") throw new Error(`open rows after Discard: ${open}, want the second`);
  await shot("discard-keeps-line-open");
  await costRows(page).nth(1).click();
}
async function costPaidFromTodaysCashIsAddedBackOnce(page, shot) {
  const cash = page.locator("#cash-input");
  const addedBack = page.locator("#cash-input-added-back");
  const tick = costs(page).getByRole("checkbox", { name: "Paid from today's cash" });
  const addRestock = async (amount) => {
    await page.getByRole("button", { name: "Add Cost Line" }).click();
    await costs(page).locator('input[inputmode="decimal"]').fill(amount);
  };
  const expectAddedBack = async (want) => {
    const got = (await addedBack.innerText()).replace(/\s+/g, " ");
    if (got !== want) throw new Error(`added back "${got}", want "${want}"`);
  };
  await cash.fill("");
  await addRestock("80");
  if (await addedBack.count()) throw new Error("added-back figures shown before the tick");
  await tick.check();
  await expectAddedBack("Paid from today's cash +RM 80.00 Cash Revenue RM 80.00");
  await save(page);
  await expectStored(page, "cash 8000, tng 0, costs restock:8000::cash");
  await page.reload();
  await addedBack.waitFor();
  await expectValue(cash, "");

  await cash.fill("420");
  await addRestock("20");
  await expectAddedBack("Paid from today's cash +RM 80.00 Cash Revenue RM 500.00");
  await shot("paid-from-cash-added-back");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("dialog").getByText("Includes costs paid from today's cash").waitFor();
  await shot("paid-from-cash-confirm");
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await page.getByText("Daily Sheet saved successfully").filter({ visible: true }).first().waitFor();
  await expectStored(page, "cash 50000, tng 0, costs restock:2000:,restock:8000::cash");

  await page.reload();
  await addedBack.waitFor();
  await expectValue(cash, "420");
  await expectRows(page, "RM80.00 RM20.00");
  await shot("paid-from-cash-reloaded");
  await page.locator("#tng-input").fill("200");
  await save(page);
  await expectStored(page, "cash 50000, tng 20000, costs restock:2000:,restock:8000::cash");

  await costRows(page).first().click();
  await tick.uncheck();
  await addedBack.waitFor({ state: "detached" });
  await save(page);
  await expectStored(page, "cash 42000, tng 20000, costs restock:10000:");
}

async function typingAtKeyboardHeightIsNotCovered(page, input) {
  const size = page.viewportSize();
  if (!size || size.width >= 640) return;
  const meta = await page.locator('meta[name="viewport"]').getAttribute("content");
  if (!meta.includes("interactive-widget=resizes-content")) throw new Error(`the keyboard would leave a gap under the tab bar: viewport "${meta}"`);
  await input.focus();
  for (const [held, left] of [["upright", { width: 360, height: 420 }], ["sideways", { width: 740, height: 100 }]]) {
    await page.setViewportSize(left);
    const covered = await input.evaluate(async (el) => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      el.scrollIntoView({ block: "nearest" });
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const { left: x, width, top, bottom } = el.getBoundingClientRect();
      return [top + 3, bottom - 3].some((y) => !el.parentElement.contains(document.elementFromPoint(x + width / 2, y)));
    });
    if (covered) throw new Error(`the amount being typed is covered with the phone ${held} and the keyboard open`);
  }
  await page.setViewportSize({ width: 740, height: 260 });
  if (!(await page.locator("[data-bottom-nav]").isVisible())) throw new Error("no tab bar with the phone sideways and the keyboard closed");
  await page.setViewportSize(size);
}

export default async function flow({ page, shot, openAs }) {
  await setLanguage(page, "en");
  await page.goto("/");
  const firstRead = sheetDatesRead(page);
  let today = await openCalendar(page);
  const todayDate = await today.getAttribute("data-calendar-day");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(todayDate ?? "")) throw new Error(`today's date ${todayDate}`);
  await expectRead(firstRead, todayDate, false);
  await expectSavedDot(page, today, false);
  await page.keyboard.press("Escape");
  await page.locator("#cash-input").fill("450.00");
  await page.locator("#tng-input").fill("120.50");
  await page.getByRole("button", { name: "Add Cost Line" }).click();
  await page.locator('input[inputmode="decimal"]').nth(2).fill("80");
  await shot("draft");
  await typingAtKeyboardHeightIsNotCovered(page, page.locator('input[inputmode="decimal"]').nth(2));
  const refreshed = page.waitForResponse((r) => r.url().endsWith("/api/cloud-v1/sheets") && r.request().method() === "GET");
  await save(page);
  await (await refreshed).finished();
  await page.waitForTimeout(500);
  if ((await costRows(page).first().getAttribute("aria-expanded")) !== "false") throw new Error("the saved Cost Line reopened by itself");
  await expectStored(page, "cash 45000, tng 12050, costs restock:8000:");
  await shot("added");
  today = await openCalendar(page);
  await expectSavedDot(page, today, true);
  await page.waitForTimeout(800);
  await shot("calendar-saved-dot");
  const viewport = page.viewportSize();
  if (viewport && viewport.width < 640) {
    await page.setViewportSize({ width: 320, height: viewport.height });
    await page.waitForTimeout(800);
    await shot("calendar-saved-dot-320");
    await page.setViewportSize(viewport);
  }
  await page.keyboard.press("Escape");

  await page.reload();
  await expectValue(page.locator("#cash-input"), "450");
  await expectValue(page.locator("#tng-input"), "120.50");
  await page.getByText(/RM\s?80\.00/).filter({ visible: true }).first().waitFor();

  await page.locator("#cash-input").fill("500.00");
  await page.getByRole("button", { name: "Add Cost Line" }).click();
  await page.getByRole("button", { name: "Other", exact: true }).click();
  const newAmount = page.locator('input[inputmode="decimal"]').last();
  await savingTwiceFocusesTheFieldWithTheError(page, newAmount, "Please enter a valid amount");
  await shot("zero-amount-focused");
  await newAmount.fill("12.50");
  await savingTwiceFocusesTheFieldWithTheError(page, page.getByPlaceholder("Describe this cost (required)"), "Note is required when category is 'Other'");
  if (await page.getByRole("button", { name: "Confirm & Save" }).count()) throw new Error("confirm dialog opened without the note");
  await expectStored(page, "cash 45000, tng 12050, costs restock:8000:");
  await shot("other-needs-note");
  await page.getByPlaceholder("Describe this cost (required)").fill("ice");
  await save(page);
  await expectStored(page, "cash 50000, tng 12050, costs other:1250:ice,restock:8000:");
  await page.reload();
  await expectValue(page.locator("#cash-input"), "500");
  await page.getByText(/RM\s?12\.50/).filter({ visible: true }).first().waitFor();
  await shot("edited");

  await expectRows(page, "RM80.00 RM12.50");
  await page.getByRole("button", { name: "Add Cost Line" }).click();
  await categoryFocusedAfterAdd(page);
  const amount = costs(page).locator('input[inputmode="decimal"]');
  await amount.pressSequentially("1");
  await expectRows(page, "RM80.00 RM12.50 RM1.00");
  await amount.pressSequentially("0");
  await expectRows(page, "RM80.00 RM12.50 RM10.00");
  await expectValue(amount, "10");
  await amount.blur();
  await expectRows(page, "RM80.00 RM12.50 RM10.00");
  await shot("typed-not-merged");
  await costRows(page).first().click();
  await expectRows(page, "RM90.00 RM12.50");
  await shot("merged-on-open");
  await save(page);
  await expectStored(page, "cash 50000, tng 12050, costs other:1250:ice,restock:9000:");
  await page.reload();
  await expectRows(page, "RM90.00 RM12.50");
  await discardKeepsTheSameLineOpen(page, shot);

  const other = await openAs("mom");
  await setLanguage(other, "en");
  await page.locator("#cash-input").fill("100");
  await save(page);
  await refusedDeleteShowsOtherDevice(page, other, "250", shot);
  await page.getByRole("link", { name: "Expenses" }).filter({ visible: true }).first().click();
  await page.waitForURL("**/expenses*");
  await page.goto("/");
  await expectValue(page.locator("#cash-input"), "250");
  await costRows(page).first().click();
  await refusedDeleteShowsOtherDevice(page, other, "300", shot);

  let releaseRefresh;
  const held = new Promise((resolve) => { releaseRefresh = resolve; });
  await page.route("**/api/cloud-v1/sheets", async (route) => {
    if (route.request().method() === "GET") await held;
    await route.continue();
  });
  await page.locator("#cash-input").fill("310");
  await save(page);
  await other.goto("/");
  await expectValue(other.locator("#cash-input"), "310");
  await costs(other).getByRole("button", { name: /^Delete.*Restock/ }).click();
  await other.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await save(other);
  await costs(page).getByRole("button", { name: /^Delete.*Restock/ }).click();
  await page.getByRole("dialog").waitFor();
  releaseRefresh();
  await expectRows(page, "RM12.50");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.unroute("**/api/cloud-v1/sheets");

  await savingAgainAfterLostReplyKeepsOtherDevice(page, other, shot);
  await outdatedScreenCannotSaveEvenAfterARefresh(page, other, shot);
  await correctionAfterLostReplyAndRefusedDeleteSaves(page, shot);

  // This page load knows the month (today has its dot) before the delete...
  today = await openCalendar(page);
  await expectSavedDot(page, today, true);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  await shot("delete-confirm");
  const afterDelete = sheetDatesRead(page);
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByText("Daily Sheet deleted").filter({ visible: true }).first().waitFor();
  await expectStored(page, "none");
  // ...so only the delete itself reads it again, with the picker closed. Then the dot is gone.
  await expectRead(afterDelete, todayDate, false);
  today = await openCalendar(page);
  await expectSavedDot(page, today, false);
  await page.waitForTimeout(800);
  await shot("calendar-dot-gone");
  await page.keyboard.press("Escape");
  await page.reload();
  await expectValue(page.locator("#cash-input"), "");
  if (await page.getByRole("button", { name: "Delete Daily Sheet" }).count()) throw new Error("sheet still there");
  await shot("deleted");
  await emptyScreenCannotReplaceOtherDevicesDay(page, other, shot);
  await todayLinkKeepsTypingOnTodaysSheet(page, todayDate);
  await leavingAfterStayingGoesToTheNewPlace(page);
  await backWaitsForASave(page);
  await doubleTapIsOneStepBack(page);
  await costPaidFromTodaysCashIsAddedBackOnce(page, shot);
};
