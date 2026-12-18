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
  const lines = data.costLines.map((l) => `${l.category}:${l.amountSen}:${l.note ?? ""}`).sort().join(",");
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

async function expectRowsStayClosed(page) {
  for (let i = 0; i < 10; i++) {
    if (await costs(page).locator('[aria-expanded="true"]').count()) throw new Error("a cost row opened by itself after the save");
    await page.waitForTimeout(100);
  }
}
const savedTng = 120.5;
async function refusedDeleteShowsNewFigures({ page, other, shot, cash, newCash, name, afterSave }) {
  await page.locator("#cash-input").fill(cash);
  const reread = page.waitForResponse((r) => r.url().includes("/api/cloud-v1/sheets") && r.request().method() === "GET");
  await save(page);
  await reread;
  await afterSave?.();
  await other.goto("/");
  await expectValue(other.locator("#cash-input"), cash);
  await other.locator("#cash-input").fill(newCash);
  await save(other);

  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("alert").waitFor();
  await dialog.getByText((Number(newCash) + savedTng).toFixed(2)).waitFor();
  await shot(`${name}-refused`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  await shot(`${name}-cancelled`);
  await expectValue(page.locator("#cash-input"), newCash);
  if (await page.getByRole("button", { name: "Save Sheet" }).isEnabled()) throw new Error("Save Sheet enabled with nothing typed");
  const today = page.url();
  await page.getByRole("button", { name: "Prev Day" }).click();
  await page.waitForURL(/\?date=/);
  await page.goto(today);
  await expectValue(page.locator("#cash-input"), newCash);
}
async function newFiguresCloseCostLineDelete({ page, other }) {
  const removeIce = (p) => p.getByRole("button", { name: /^Delete Other .*\(ice\)$/ });
  await other.goto("/");
  await removeIce(other).click();
  await other.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await other.locator("#cash-input").fill("270");
  await save(other);

  let release;
  const held = new Promise((r) => { release = r; });
  const sheetReads = (url) => url.pathname === "/api/cloud-v1/sheets";
  await page.route(sheetReads, async (route) => {
    if (route.request().method() === "GET") await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  const deleteSheet = page.getByRole("dialog", { name: "Delete this Daily Sheet?" });
  await deleteSheet.getByRole("button", { name: "Delete" }).click();
  await deleteSheet.getByRole("alert").waitFor();
  await deleteSheet.getByRole("button", { name: "Cancel" }).click();
  await removeIce(page).click();
  await page.getByRole("dialog", { name: "Delete this Cost Line?" }).waitFor();
  release();
  await expectValue(page.locator("#cash-input"), "270");
  await page.unroute(sheetReads);
  if (await page.getByRole("dialog").count()) throw new Error("Cost Line delete still open on the other device's rows");
  if (await page.getByRole("button", { name: "Delete Daily Sheet" }).isDisabled()) throw new Error("Delete Daily Sheet stuck disabled");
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
  const reread = page.waitForResponse((r) => r.url().includes("/api/cloud-v1/sheets") && r.request().method() === "GET");
  await save(page);
  await reread;
  await expectRowsStayClosed(page);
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
  await page.locator('input[inputmode="decimal"]').last().fill("12.50");
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByText("Note is required when category is 'Other'").filter({ visible: true }).first().waitFor();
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

  const other = await openAs("mom");
  await setLanguage(other, "en");
  await refusedDeleteShowsNewFigures({ page, other, shot, cash: "100", newCash: "250", name: "conflict" });
  await refusedDeleteShowsNewFigures({
    page, other, shot, cash: "110", newCash: "260", name: "conflict-row-opened",
    afterSave: () => costRows(page).first().click(),
  });
  await newFiguresCloseCostLineDelete({ page, other });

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
};
