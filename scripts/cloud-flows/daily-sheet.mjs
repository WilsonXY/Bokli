import { setLanguage } from "./settings-helpers.mjs";
// Daily Sheet on the cloud build: add, edit, delete; each save is checked against
// what the Worker stored, and the form after a reload. The date picker's saved
// dot appears after the first save and goes after the delete.
const expectValue = async (input, value) => {
  for (let i = 0; i < 50 && (await input.inputValue()) !== value; i++) await new Promise((r) => setTimeout(r, 100));
  if ((await input.inputValue()) !== value) throw new Error(`expected ${value}, got ${await input.inputValue()}`);
};
// Today's sheet as the Worker stored it: cash, TnG and each Cost Line.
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
const costRows = (page) => costs(page).locator("[aria-expanded]");
// The amount on each Cost Line row, top to bottom (the amount ends the row;
// spaces dropped, as the redesign renders "RM 80.00").
const expectRows = async (page, want) => {
  let got;
  for (let i = 0; i < 50; i++) {
    got = (await costRows(page).allInnerTexts()).map((t) => t.replace(/\s+/g, "").match(/RM[\d,.]+$/)?.[0]).join(" ");
    if (got === want) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`rows ${got}, want ${want}`);
};
// Opens the date picker and returns today's day button in it.
async function openCalendar(page) {
  await page.getByTitle("Pick a date").click();
  return page.getByRole("dialog", { name: "Pick a date" }).locator('button[aria-current="date"]');
}
// Today's button in the open date picker has the saved dot, and screen readers hear "Saved".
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
// The Worker's saved dates in that read must agree with the dot.
async function expectRead(response, date, saved) {
  const { dates } = await (await response).json();
  if (dates.includes(date) !== saved) throw new Error(`sheet-dates ${JSON.stringify(dates)}, want ${date} saved=${saved}`);
}
async function save(page) {
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await page.getByText("Daily Sheet saved successfully").filter({ visible: true }).first().waitFor();
}

export default async function flow({ page, shot }) {
  await setLanguage(page, "en");
  await page.goto("/");
  // Nothing saved yet: today has no dot in the date picker.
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
  await save(page);
  await expectStored(page, "cash 45000, tng 12050, costs restock:8000:");
  await shot("added");
  // The save refreshed this month's saved dates: today now has a dot, without a reload.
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

  // An "Other" Cost Line needs a note: refused on screen, nothing new stored.
  await page.locator("#cash-input").fill("500.00");
  await page.getByRole("button", { name: "Add Cost Line" }).click();
  await page.getByRole("button", { name: "Other", exact: true }).click();
  await page.locator('input[inputmode="decimal"]').last().fill("12.50");
  // Save stops at the empty note, before the confirm dialog opens.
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

  // A second Restock Cost Line stays its own row while she types into it, key by
  // key, and after the field loses focus; opening another row merges the two.
  // (The Worker merges again on save, so the stored check proves the save only.)
  await expectRows(page, "RM80.00 RM12.50");
  await page.getByRole("button", { name: "Add Cost Line" }).click();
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
