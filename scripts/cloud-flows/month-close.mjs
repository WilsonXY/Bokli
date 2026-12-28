import { expectShown, setLanguage } from "./settings-helpers.mjs";
const kl = new Date(Date.now() + 8 * 3600e3);
const month = new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const reopenButton = (page) => page.getByRole("button", { name: "Reopen Month (Admin Only)" });
const stored = (page) => page.evaluate(async (m) => {
  const res = await fetch(`/api/cloud-v1/close?month=${m}`);
  if (!res.ok) throw new Error(`close read ${res.status}`);
  const { closeRecord: c } = await res.json();
  return c && `cash ${c.cashOnHandSen}, tng ${c.tngOnHandSen}, ${c.reopenedAt ? "reopened" : "closed"}`;
}, month);
const expectStored = async (page, want) => {
  let got;
  for (let i = 0; i < 50 && (got = await stored(page)) !== want; i++) await new Promise((r) => setTimeout(r, 100));
  if (got !== want) throw new Error(`stored ${got}, want ${want}`);
};
async function expectTile(page, status) {
  await page.goto(`/dashboard?month=${month}`);
  // In the loaded month picker: the loading skeleton shows every status at once.
  await page.locator('button[aria-haspopup="listbox"]').getByText(status, { exact: true }).waitFor();
}
async function closedMonthIsReadOnly(page, shot) {
  await page.goto(`/expenses?month=${month}`);
  await page.getByText("RM 800.00").first().waitFor();
  const change = page.getByRole("button", { name: /^(Add Operating Expense|Delete )/ });
  if (await change.count()) throw new Error(`Operating Expenses of a closed month still offer ${await change.count()} add or delete buttons`);
  await page.getByText("Month closed and locked").waitFor();
  await shot("closed-month-expenses");

  await page.goto(`/?date=${month}-03`);
  await page.getByText("Month closed and locked").waitFor();
  if (await page.getByRole("button", { name: "Save Sheet" }).count()) throw new Error("a closed Daily Sheet still offers Save");
}

export default async function flow({ page, shot, openAs }) {
  await setLanguage(page, "en");
  await page.goto(`/close?month=${month}`);
  await page.getByPlaceholder("0.00").nth(0).fill("300");
  await page.getByPlaceholder("0.00").nth(1).fill("15");
  const variance = page.locator("form").filter({ hasText: "Reconciliation Variance" });
  await expectShown(variance, "315.00 counted against 305.00 Net Profit", "Reconciliation Variance Over by RM 10.00");
  const note = page.getByLabel("Close Note");
  await note.fill("Extra float");
  if ((await note.inputValue()) !== "Extra float") throw new Error(`typed a Close Note, the box shows "${await note.inputValue()}"`);
  await shot("operator-before-close");
  await page.locator('button[aria-haspopup="listbox"]').click();
  await page.getByRole("option").first().click();
  const warning = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await warning.getByText("Switching months will discard them.").waitFor();
  await warning.getByRole("button", { name: "Keep Editing" }).click();
  await page.getByRole("button", { name: "Close Month" }).click();
  await page.getByText("Month Close complete").filter({ visible: true }).first().waitFor();
  await expectStored(page, "cash 30000, tng 1500, closed");
  await page.reload();
  await page.getByText("Closed At").filter({ visible: true }).first().waitFor();
  const reconciliation = page.getByRole("region", { name: "Reconciliation" });
  await expectShown(reconciliation, "closed month, 10.00 over", "Reconciliation Variance +RM 10.00");
  await expectShown(reconciliation, "closed month", "Close Note Extra float");
  if (await reopenButton(page).count()) throw new Error("Operator sees Reopen");
  const refused = await page.evaluate(async (m) => (await fetch("/api/cloud-v1/close/reopen", {
    method: "POST", body: JSON.stringify({ month: m, reason: "operator try" }),
    headers: { "Content-Type": "application/json", "X-Bokli-Api-Generation": "cloud-v1", "Idempotency-Key": "operator-reopen" },
  })).text(), month);
  if (!refused.includes("Admin role required")) throw new Error(`Operator reopen returned ${refused}`);
  await shot("operator-closed-no-reopen");
  await expectTile(page, "Closed");
  await closedMonthIsReadOnly(page, shot);

  const admin = await openAs("katte");
  await setLanguage(admin, "en");
  await admin.goto(`/close?month=${month}`);
  await reopenButton(admin).click();
  await admin.getByPlaceholder("Explain why this month must be reopened").fill("Fix a typo in a sheet");
  await shot("admin-reopen-reason", admin);
  await admin.getByRole("button", { name: "Confirm Reopen" }).click();
  await admin.getByText("Month reopened successfully").filter({ visible: true }).first().waitFor();
  await admin.reload();
  await admin.getByText("Fix a typo in a sheet").waitFor();
  await admin.getByRole("button", { name: "Close Month" }).waitFor();
  await expectStored(admin, "cash 30000, tng 1500, reopened");
  await shot("admin-reopened", admin);
  await expectTile(admin, "Reopened");
};
