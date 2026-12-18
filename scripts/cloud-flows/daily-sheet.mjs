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

const sheetRead = (page) => page.waitForResponse((r) => r.request().method() === "GET" && r.url().includes("/api/cloud-v1/sheets"));
async function expectOpenRowStays(page, want) {
  for (let i = 0; i < 10; i++) {
    const open = await costRows(page).evaluateAll((rows) => rows.findIndex((r) => r.getAttribute("aria-expanded") === "true"));
    if (open !== want) throw new Error(`open Cost Line ${open}, want ${want}`);
    await page.waitForTimeout(100);
  }
}
async function refusedDeleteShowsOtherDevicesSave({ page, openAs, shot }) {
  await page.locator("#cash-input").fill("100");
  const refreshed = sheetRead(page);
  await save(page);
  await refreshed;
  await costRows(page).nth(1).click();
  await expectOpenRowStays(page, 1);
  await shot("conflict-1-saved-100");

  const other = await openAs("katte");
  await setLanguage(other, "en");
  await other.goto("/");
  await expectValue(other.locator("#cash-input"), "100");
  await other.locator("#cash-input").fill("250");
  await save(other);
  await expectStored(page, "cash 25000, tng 12050, costs other:1250:ice,restock:9000:");

  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await dialog.getByText("changed elsewhere, so nothing was deleted").waitFor();
  await dialog.getByText(/RM\s?370\.50/).waitFor();
  await shot("conflict-2-refused");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await shot("conflict-3-after-cancel");
  await expectValue(page.locator("#cash-input"), "250");
  if (await page.getByText(/^Unsaved/).filter({ visible: true }).count()) throw new Error("marked unsaved after the refused delete");
  if (await page.getByRole("button", { name: "Save Sheet" }).isEnabled()) throw new Error("Save Sheet enabled with nothing to save");
  await page.getByRole("button", { name: "Prev Day" }).click();
  await page.getByRole("button", { name: "Jump to Today" }).click();
  await expectValue(page.locator("#cash-input"), "250");
  return other;
}
async function refreshClosesCostLineDeleteDialog({ page, other }) {
  await other.locator("#cash-input").fill("260");
  await save(other);
  await expectStored(page, "cash 26000, tng 12050, costs other:1250:ice,restock:9000:");

  let releaseRefresh;
  const released = new Promise((resolve) => { releaseRefresh = resolve; });
  const isSheetRead = (url) => url.pathname === "/api/cloud-v1/sheets";
  await page.route(isSheetRead, async (route) => {
    if (route.request().method() === "GET") await released;
    await route.continue();
  });
  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await dialog.getByText("changed elsewhere, so nothing was deleted").waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await costs(page).getByRole("button", { name: /^Delete Other/ }).click();
  const costLineDialog = page.getByRole("dialog", { name: "Delete this Cost Line?" });
  await costLineDialog.waitFor();
  releaseRefresh();
  await expectValue(page.locator("#cash-input"), "260");
  await costLineDialog.waitFor({ state: "hidden" });
  await page.unroute(isSheetRead);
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
  const refreshed = sheetRead(page);
  await save(page);
  await refreshed;
  await expectOpenRowStays(page, -1);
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

  const other = await refusedDeleteShowsOtherDevicesSave({ page, openAs, shot });
  await refreshClosesCostLineDeleteDialog({ page, other });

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
