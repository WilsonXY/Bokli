import { setLanguage } from "./settings-helpers.mjs";
// Daily Sheet on the cloud build: add, edit, delete; each save is checked against
// what the Worker stored, and the form after a reload.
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
async function save(page) {
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
  await page.getByText("Daily Sheet saved successfully").filter({ visible: true }).first().waitFor();
}

export default async function flow({ page, shot }) {
  await setLanguage(page, "en");
  await page.goto("/");
  await page.locator("#cash-input").fill("450.00");
  await page.locator("#tng-input").fill("120.50");
  await page.getByRole("button", { name: "Add Cost Line" }).click();
  await page.locator('input[inputmode="decimal"]').nth(2).fill("80");
  await shot("draft");
  await save(page);
  await expectStored(page, "cash 45000, tng 12050, costs restock:8000:");
  await shot("added");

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

  await page.getByRole("button", { name: "Delete Daily Sheet" }).click();
  await shot("delete-confirm");
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByText("Daily Sheet deleted").filter({ visible: true }).first().waitFor();
  await expectStored(page, "none");
  await page.reload();
  await expectValue(page.locator("#cash-input"), "");
  if (await page.getByRole("button", { name: "Delete Daily Sheet" }).count()) throw new Error("sheet still there");
  await shot("deleted");
};
