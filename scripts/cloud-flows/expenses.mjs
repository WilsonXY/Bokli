import { setLanguage } from "./settings-helpers.mjs";
// Operating Expenses on the cloud build: "Other" needs a note; a double click and
// a lost reply both still add exactly one expense; deleting a card removes only it.
const month = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7); // KL month
const stored = (page) => page.evaluate(async (m) => {
  const res = await fetch(`/api/cloud-v1/expenses?month=${m}`);
  if (!res.ok) throw new Error(`expenses read ${res.status}`);
  return (await res.json()).expenses.map((e) => `${e.type}:${e.amountSen}:${e.note ?? ""}`).sort().join(",");
}, month);
// The success banner pushes the form down when it auto-dismisses: wait it out before the next click.
// (Visible only: the redesign also announces it in a screen-reader status line.)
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

export default async function flow({ page, shot }) {
  await setLanguage(page, "en");
  await page.goto(`/expenses?month=${month}`);

  // "Other" without a note: refused next to the note field, nothing stored.
  await (await draft(page, "Other", "7")).click();
  await page.locator("#expense-note-error").waitFor();
  await expectStored(page, "");
  await page.locator("form").getByPlaceholder("Describe this cost (required)").fill("tape");
  await page.locator("form").getByRole("button", { name: "Add Operating Expense" }).click();
  await added(page);
  await expectStored(page, "other:700:tape");
  await shot("other-needs-note");

  // Double click on Save.
  await (await draft(page, "Utilities", "12.34")).dblclick();
  await added(page);
  await expectStored(page, "other:700:tape,utilities:1234:");
  await shot("double-click-one-row");

  // Reply lost after the server saved, and the status check fails too.
  let lost = 0;
  await page.route("**/api/cloud-v1/{expenses,operations/status}*", async (route) => {
    if (route.request().method() === "GET" && !route.request().url().includes("operations/status")) return route.continue();
    lost++;
    if (route.request().method() === "POST") await route.fetch(); // reaches the server, reply dropped
    await route.abort("failed");
  });
  await (await draft(page, "Stall Rent", "50")).click();
  await page.getByText("Not sure it saved").filter({ visible: true }).first().waitFor();
  await shot("lost-reply");
  await page.unrouteAll({ behavior: "wait" });
  if (lost < 2) throw new Error(`only ${lost} requests were dropped`);
  await expectStored(page, "other:700:tape,rental:5000:,utilities:1234:");

  // Save again: asks the server first, finds it saved, adds nothing.
  await page.locator("form").getByRole("button", { name: "Add Operating Expense" }).click();
  await added(page);
  await expectStored(page, "other:700:tape,rental:5000:,utilities:1234:");
  await page.reload();
  await page.getByText(/RM\s?50\.00/).filter({ visible: true }).first().waitFor();
  await shot("retried-one-row");

  // Delete the Stall Rent card: only that expense goes.
  await page.getByRole("button", { name: /^Delete Stall Rent RM\s?50\.00/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByText("Expense deleted").filter({ visible: true }).first().waitFor();
  await expectStored(page, "other:700:tape,utilities:1234:");
  await page.reload();
  await page.getByText(/RM\s?12\.34/).filter({ visible: true }).first().waitFor();
  if (await page.getByText(/RM\s?50\.00/).filter({ visible: true }).count()) throw new Error("Stall Rent still shown");
  await shot("deleted-one-card");
};
