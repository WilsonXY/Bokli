import { setLanguage } from "./settings-helpers.mjs";
const month = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
const stored = (page) => page.evaluate(async (m) => {
  const res = await fetch(`/api/cloud-v1/expenses?month=${m}`);
  if (!res.ok) throw new Error(`expenses read ${res.status}`);
  return (await res.json()).expenses.map((e) => `${e.type}:${e.amountSen}:${e.note ?? ""}`).sort().join(",");
}, month);
async function added(page) {
  const banner = page.getByText("Expense added successfully").filter({ visible: true }).first();
  await banner.waitFor();
  await banner.waitFor({ state: "detached" });
}
async function draft(page, category, amount) {
  await page.getByRole("button", { name: "Add Operating Expense" }).click();
  const form = page.locator("form");
  await form.getByRole("button", { name: category }).click();
  await form.getByPlaceholder("0.00").fill(amount);
  return form.getByRole("button", { name: "Add Operating Expense" });
}
const expectStored = async (page, want) => {
  let got;
  for (let i = 0; i < 50 && (got = await stored(page)) !== want; i++) await new Promise((r) => setTimeout(r, 100));
  if (got !== want) throw new Error(`stored ${got}, want ${want}`);
};

export default async function flow({ page, shot, openAs }) {
  await setLanguage(page, "en");
  await page.goto(`/expenses?month=${month}`);

  await (await draft(page, "Other", "7")).click();
  await page.locator("#expense-note-error").waitFor();
  await expectStored(page, "");
  await page.locator("form").getByPlaceholder("Describe this cost (required)").fill("tape");
  await page.locator("form").getByRole("button", { name: "Add Operating Expense" }).click();
  await added(page);
  await expectStored(page, "other:700:tape");
  await shot("other-needs-note");

  await (await draft(page, "Utilities", "12.34")).dblclick();
  await added(page);
  await expectStored(page, "other:700:tape,utilities:1234:");
  await shot("double-click-one-row");

  let lost = 0;
  await page.route("**/api/cloud-v1/{expenses,operations/status}*", async (route) => {
    if (route.request().method() === "GET" && !route.request().url().includes("operations/status")) return route.continue();
    lost++;
    if (route.request().method() === "POST") await route.fetch();
    await route.abort("failed");
  });
  await (await draft(page, "Stall Rent", "50")).click();
  await page.getByText("Not sure it saved").filter({ visible: true }).first().waitFor();
  await shot("lost-reply");
  await page.unrouteAll({ behavior: "wait" });
  if (lost < 2) throw new Error(`only ${lost} requests were dropped`);
  await expectStored(page, "other:700:tape,rental:5000:,utilities:1234:");

  await page.locator("form").getByRole("button", { name: "Add Operating Expense" }).click();
  await added(page);
  await expectStored(page, "other:700:tape,rental:5000:,utilities:1234:");
  await page.reload();
  await page.getByText(/RM\s?50\.00/).filter({ visible: true }).first().waitFor();
  await shot("retried-one-row");

  await page.getByRole("button", { name: /^Delete Stall Rent RM\s?50\.00/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByText("Expense deleted").filter({ visible: true }).first().waitFor();
  await expectStored(page, "other:700:tape,utilities:1234:");
  await page.reload();
  await page.getByText(/RM\s?12\.34/).filter({ visible: true }).first().waitFor();
  if (await page.getByText(/RM\s?50\.00/).filter({ visible: true }).count()) throw new Error("Stall Rent still shown");
  await shot("deleted-one-card");

  const other = await openAs("mom");
  await setLanguage(other, "en");
  await other.goto(`/expenses?month=${month}`);
  await (await draft(other, "Utilities", "5")).click();
  await added(other);
  await page.getByRole("button", { name: /^Delete Utilities RM\s?12\.34/ }).click();
  const dialog = page.getByRole("dialog");
  for (let press = 0; press < 2; press++) {
    const reply = page.waitForResponse((r) => r.request().method() === "DELETE");
    await dialog.getByRole("button", { name: "Delete" }).click();
    if ((await reply).status() !== 409) throw new Error(`delete of an outdated amount answered ${(await reply).status()}`);
    await dialog.getByRole("alert").filter({ hasText: "changed elsewhere" }).waitFor();
  }
  await expectStored(page, "other:700:tape,utilities:1734:");
  await shot("outdated-delete-refused");
  await page.reload();
  await page.getByRole("button", { name: /^Delete Utilities RM\s?17\.34/ }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await page.getByText("Expense deleted").filter({ visible: true }).first().waitFor();
  await expectStored(page, "other:700:tape");
  await shot("deleted-after-reload");

  await draft(page, "Utilities", "9");
  await page.locator('button[aria-haspopup="listbox"]').click();
  await page.getByRole("option").last().click();
  const warning = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await warning.getByText("Switching months will discard them.").waitFor();
  await shot("month-switch-warning");
  await warning.getByRole("button", { name: "Discard & Switch" }).click();
  await page.waitForURL((url) => url.searchParams.get("month") < month);
  await expectStored(page, "other:700:tape");
};
