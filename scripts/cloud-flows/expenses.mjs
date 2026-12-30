import { expectShown, setLanguage } from "./settings-helpers.mjs";
const month = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
const lastMonth = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 2, 1)).toISOString().slice(0, 7);
const stored = (page) => page.evaluate(async (m) => {
  const res = await fetch(`/api/cloud-v1/expenses?month=${m}`);
  if (!res.ok) throw new Error(`expenses read ${res.status}`);
  return (await res.json()).expenses.map((e) => `${e.type}:${e.amountSen}:${e.note ?? ""}`).sort().join(",");
}, month);
async function added(page) {
  const banner = page.getByText("Expense added successfully").filter({ visible: true }).first();
  await banner.waitFor();
}
async function messageLeavesFormAlone(page, category) {
  const message = page.locator("[data-save-message]");
  await message.waitFor();
  const problem = await message.evaluate(async (box) => {
    await Promise.all(box.getAnimations().map((animation) => animation.finished));
    const topBar = document.querySelector("header");
    const topBarShows = topBar.offsetHeight > 0;
    const misplaced = () => {
      const { left, top, right, bottom } = box.getBoundingClientRect();
      if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return "is partly off screen";
      if (topBarShows && [topBar, ...topBar.querySelectorAll("a")].some((el) => top <= el.getBoundingClientRect().bottom)) return "touches the top bar";
      if ([box, ...box.querySelectorAll("span")].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline")) return "is cut off";
      const insideCorner = parseFloat(getComputedStyle(box).borderTopLeftRadius) * 0.3 + 1;
      for (let x = left + insideCorner; x < right - insideCorner; x += 4) {
        for (let y = top + insideCorner; y < bottom - insideCorner; y += 4) {
          const stack = document.elementsFromPoint(x, y);
          if (!box.contains(stack[0])) return "lets a tap through to the page";
          const under = !topBarShows && stack.find((el) => !box.contains(el))?.closest("button, a, input");
          if (under) return `covers ${under.getAttribute("aria-label") ?? under.textContent}`;
        }
      }
    };
    const start = scrollY;
    try {
      let found = misplaced();
      if (found || !topBarShows) return found;
      for (const y of [0, document.body.scrollHeight]) {
        scrollTo(0, y);
        found = misplaced();
        if (found) return `${found} when scrolled to ${scrollY}`;
      }
      document.documentElement.style.fontSize = "32px";
      found = misplaced();
      if (found) return `${found} with large text`;
    } finally {
      document.documentElement.style.fontSize = "";
      scrollTo(0, start);
    }
  });
  if (problem) throw new Error(`the message ${problem}`);
  await page.locator("section button").last().click();
  const field = page.locator("form").getByRole("button", { name: category });
  await field.waitFor();
  const top = () => field.evaluate((el) => el.getBoundingClientRect().top + scrollY);
  const before = await top();
  if (!(await message.isVisible())) throw new Error("the message left before the form was measured");
  await message.waitFor({ state: "detached" });
  if (Math.abs((await top()) - before) > 0.5) throw new Error(`the form moved from ${before} to ${await top()} when the message left`);
}
async function draft(page, category, amount) {
  await page.getByRole("button", { name: "Add Operating Expense" }).click();
  const form = page.locator("form");
  await form.getByRole("button", { name: category }).click();
  await form.getByPlaceholder("0.00").fill(amount);
  return form.getByRole("button", { name: "Add Operating Expense" });
}
async function addWithLostReply(page, category, amount, whileUnsure = () => {}) {
  let lost = 0;
  await page.route("**/api/cloud-v1/{expenses,operations/status}*", async (route) => {
    if (route.request().method() === "GET" && !route.request().url().includes("operations/status")) return route.continue();
    lost++;
    if (route.request().method() === "POST") await route.fetch();
    await route.abort("failed");
  });
  await (await draft(page, category, amount)).click();
  await page.getByText("Not sure it saved").filter({ visible: true }).first().waitFor();
  await whileUnsure();
  await page.unrouteAll({ behavior: "wait" });
  if (lost < 2) throw new Error(`only ${lost} requests were dropped`);
}
async function unconfirmedAddsAreCheckedOncePerLoad(page, shot) {
  const lastAdd = page.locator("[data-save-message]").getByText("Last add was saved");
  const cancel = () => page.locator("form").getByRole("button", { name: "Cancel" }).click();
  let checks = 0;
  const countChecks = (request) => { if (request.url().includes("operations/status")) checks++; };

  await addWithLostReply(page, "Utilities", "8");
  await cancel();
  page.on("request", countChecks);
  await page.reload();
  await lastAdd.getByText(/Utilities RM\s?8\.00/).waitFor();
  await new Promise((r) => setTimeout(r, 3500));
  if (!(await lastAdd.isVisible())) throw new Error("the last add message hid itself");
  if (checks !== 1) throw new Error(`the unconfirmed add was checked ${checks} times in one page load`);
  await shot("last-add-was-saved");
  page.off("request", countChecks);

  await addWithLostReply(page, "Utilities", "4");
  await cancel();
  const { promise: held, resolve: release } = Promise.withResolvers();
  await page.route("**/api/cloud-v1/operations/status*", async (route) => { await held; await route.continue(); });
  await page.reload();
  await (await draft(page, "Monthly Wages", "6")).click();
  await added(page);
  const answered = page.waitForResponse((r) => r.url().includes("operations/status"));
  release();
  await answered;
  await page.locator("[data-save-message]").waitFor({ state: "detached" });
  await page.unrouteAll({ behavior: "wait" });
  await page.reload();
  await lastAdd.getByText(/Utilities RM\s?4\.00/).waitFor();
}
const expectStored = async (page, want) => {
  let got;
  for (let i = 0; i < 50 && (got = await stored(page)) !== want; i++) await new Promise((r) => setTimeout(r, 100));
  if (got !== want) throw new Error(`stored ${got}, want ${want}`);
};
const seededLastMonth = [
  "Total Revenue RM 1,700.00",
  "Daily Costs \u2212RM 475.00",
  "Gross Profit RM 1,225.00",
  "Operating Expenses \u2212RM 920.00",
  "Net Margin 17.9%",
  "RM 305.00",
];
async function overviewShowsTheChosenMonth(page, shot) {
  await page.goto("/dashboard");
  const picker = page.locator('button[aria-haspopup="listbox"]');
  await expectShown(picker, "the newest month on the Overview", month);
  await page.route("**/api/cloud-v1/dashboard?month=*", (route) => route.abort(), { times: 1 });
  await picker.click();
  await page.getByRole("option", { name: lastMonth }).click();
  const loadError = page.getByRole("alert").filter({ hasText: `Couldn't load ${lastMonth}` });
  await loadError.waitFor();
  await loadError.getByRole("button", { name: "Retry" }).click();
  await loadError.waitFor({ state: "hidden" }).catch(() => { throw new Error("Retry did not load the month"); });

  const summary = page.getByRole("region", { name: "Monthly Summary" });
  for (const figure of seededLastMonth) await expectShown(summary, `Overview of ${lastMonth}`, figure);

  const chart = page.getByRole("tabpanel");
  await expectShown(chart, "Daily Revenue chart", "Logged-day avg: RM 566.67");
  await expectShown(chart, "Daily Revenue chart", `Peak day: ${lastMonth.slice(5)}-10 \u00b7 RM 600.00`);
  await page.getByRole("tab", { name: "Daily Costs" }).click();
  await expectShown(chart, "Daily Costs chart", "Logged-day avg: RM 158.33");
  await expectShown(chart, "Daily Costs chart", `Peak day: ${lastMonth.slice(5)}-03 \u00b7 RM 175.00`);
  await shot("overview-chosen-month");
}

export default async function flow({ page, shot, openAs }) {
  await setLanguage(page, "en");
  await page.goto(`/expenses?month=${month}`);

  await (await draft(page, "Other", "7")).click();
  await page.locator("#expense-note-error").waitFor();
  await expectStored(page, "");
  await page.locator("form").getByPlaceholder("Describe this cost (required)").fill("tape");
  await page.locator("form").getByRole("button", { name: "Add Operating Expense" }).click();
  await added(page);
  await shot("other-needs-note");
  await messageLeavesFormAlone(page, "Utilities");
  await page.locator("form").getByRole("button", { name: "Cancel" }).click();
  await expectStored(page, "other:700:tape");

  await (await draft(page, "Utilities", "12.34")).dblclick();
  await added(page);
  await shot("double-click-one-row");
  const message = page.locator("[data-save-message]");
  await message.getByText("Expense added successfully").click();
  if (!(await message.isVisible())) throw new Error("a tap on the message text closed it");
  await message.getByRole("button", { name: "Close" }).click();
  await message.waitFor({ state: "detached", timeout: 1000 });
  await expectStored(page, "other:700:tape,utilities:1234:");

  await addWithLostReply(page, "Stall Rent", "50", () => shot("lost-reply"));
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

  await page.goto(`/expenses?month=${month}`);
  await unconfirmedAddsAreCheckedOncePerLoad(page, shot);
  await expectStored(page, "other:700:tape,utilities:1200:,wages:600:");
  await overviewShowsTheChosenMonth(page, shot);

  await setLanguage(page, "zh");
  await page.goto(`/expenses?month=${month}`);
  await page.getByRole("button", { name: "添加支出" }).click();
  await page.locator('form button[aria-pressed="true"]:focus').waitFor();
  await page.locator("form").getByPlaceholder("0.00").fill("3");
  await page.locator("form").getByRole("button", { name: "添加支出" }).click();
  await page.locator("[data-save-message]").getByText("固定支出记录添加成功").waitFor();
  await shot("message-in-chinese");
  await messageLeavesFormAlone(page, "水电杂费");
  await expectStored(page, "other:700:tape,rental:300:,utilities:1200:,wages:600:");
};
