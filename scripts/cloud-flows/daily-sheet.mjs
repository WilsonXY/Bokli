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
// The amount on each Cost Line row, top to bottom.
const expectRows = async (page, want) => {
  const rows = page.getByRole("region", { name: "Daily Costs Entry" }).locator("[aria-expanded]");
  let got;
  for (let i = 0; i < 50; i++) {
    got = (await rows.allInnerTexts()).map((t) => t.match(/RM[\d,.]+/)?.[0]).join(" ");
    if (got === want) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`rows ${got}, want ${want}`);
};
async function confirmSave(page) {
  await page.getByRole("button", { name: "Save Sheet" }).click();
  await page.getByRole("button", { name: "Confirm & Save" }).click();
}
async function save(page) {
  await confirmSave(page);
  await page.getByText("Daily sheet saved successfully").waitFor();
}

export default async function flow({ page, shot }) {
  await page.goto("/");
  await page.getByRole("button", { name: "Switch to English" }).click();
  await page.locator("#cash-input").fill("450.00");
  await page.locator("#tng-input").fill("120.50");
  await page.getByRole("button", { name: "Add Cost" }).click();
  await page.locator('input[inputmode="decimal"]').nth(2).fill("80");
  await shot("draft");
  await save(page);
  await expectStored(page, "cash 45000, tng 12050, costs restock:8000:");
  await shot("added");

  await page.reload();
  await expectValue(page.locator("#cash-input"), "450");
  await expectValue(page.locator("#tng-input"), "120.50");
  await page.getByText("RM80.00").first().waitFor();

  // An "Other" Cost Line needs a note: refused on screen, nothing new stored.
  await page.locator("#cash-input").fill("500.00");
  await page.getByRole("button", { name: "Add Cost" }).click();
  await page.getByRole("button", { name: "Other", exact: true }).click();
  await page.locator('input[inputmode="decimal"]').last().fill("12.50");
  await confirmSave(page);
  await page.getByRole("alert").filter({ hasText: "Note is required when category is 'Other'" }).waitFor();
  await expectStored(page, "cash 45000, tng 12050, costs restock:8000:");
  await shot("other-needs-note");
  await page.getByPlaceholder("Please specify description (Required)").fill("ice");
  await save(page);
  await expectStored(page, "cash 50000, tng 12050, costs other:1250:ice,restock:8000:");
  await page.reload();
  await expectValue(page.locator("#cash-input"), "500");
  await page.getByText("RM12.50").first().waitFor();
  await shot("edited");

  // A second Restock line stays its own row while she types into it, key by key;
  // opening another row merges it, and the save stores one Restock record.
  await expectRows(page, "RM80.00 RM12.50");
  await page.getByRole("button", { name: "Add Cost" }).click();
  const amount = page.locator('input[inputmode="decimal"]').last();
  await amount.pressSequentially("1");
  await expectRows(page, "RM80.00 RM12.50 RM1.00");
  await amount.pressSequentially("0");
  await expectRows(page, "RM80.00 RM12.50 RM10.00");
  await expectValue(amount, "10");
  await shot("typed-not-merged");
  await page.getByRole("region", { name: "Daily Costs Entry" }).locator("[aria-expanded]").first().click();
  await expectRows(page, "RM90.00 RM12.50");
  await shot("merged-on-open");
  await save(page);
  await expectStored(page, "cash 50000, tng 12050, costs other:1250:ice,restock:9000:");

  await page.getByRole("button", { name: "Delete this Daily Sheet" }).click();
  await shot("delete-confirm");
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByText("Daily Sheet deleted").waitFor();
  await expectStored(page, "none");
  await page.reload();
  await expectValue(page.locator("#cash-input"), "");
  if (await page.getByRole("button", { name: "Delete this Daily Sheet" }).count()) throw new Error("sheet still there");
  await shot("deleted");
};
