import { setLanguage } from "./settings-helpers.mjs";

const kl = new Date(Date.now() + 8 * 3600e3);
const lastMonth = new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const dates = Array.from({ length: 31 }, (_, i) => `${lastMonth}-${String(i + 1).padStart(2, "0")}`)
  .filter((date) => new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date);

const everyDayRecorded = dates.map((date, i) => {
  const cashSen = 60000 + ((i * 7919) % 60000);
  const tngSen = 10000 + ((i * 3571) % 20000);
  return { date, cashSen, tngSen, totalSen: cashSen + tngSen, costSen: i === 2 ? 0 : 2000 + ((i * 4657) % 5000) };
});

const fewDaysOneHuge = everyDayRecorded
  .filter((_, i) => i < 5 || i === 27)
  .map((row, i) => (i === 5 ? { ...row, totalSen: 12_000_000 } : row));

function check(ok, message) {
  if (!ok) throw new Error(message);
}

const boxes = (page) => page.getByRole("tablist").evaluate((tablist) => {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10);
  };
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  return {
    card: box(tablist.parentElement),
    tabs: tabs.map(box),
    labels: tabs.map((tab) => box(tab.querySelector("span:last-child"))),
    firstDay: box(tablist.parentElement.querySelector("[data-chart-day]")),
  };
});

async function wholeMonthFits(page) {
  const { days, outside, scrolls } = await page.getByRole("tabpanel").evaluate((panel) => {
    const edge = panel.getBoundingClientRect();
    const bars = [...panel.querySelectorAll("[data-chart-day]")].map((el) => el.getBoundingClientRect());
    return {
      days: bars.length,
      outside: bars.filter((r) => r.left < edge.left || r.right > edge.right).length,
      scrolls: [...panel.querySelectorAll("*")].filter((el) => getComputedStyle(el).overflowX === "auto").length,
    };
  });
  check(days === dates.length, `chart shows ${days} days, want ${dates.length}`);
  check(outside === 0 && scrolls === 0, `chart hides part of the month: ${outside} days outside the card, ${scrolls} scrolling boxes`);
}

async function switchingTabsMovesNothing(page) {
  const size = page.viewportSize();
  const widths = size.width < 640 ? [360, 375, 390, 405, 420, 430] : [size.width];
  for (const width of widths) {
    await page.setViewportSize({ ...size, width });
    await switchingTabsMovesNothingHere(page, width);
  }
  await page.setViewportSize(size);
}

async function switchingTabsMovesNothingHere(page, width) {
  const before = JSON.stringify(await boxes(page));
  for (const name of ["每日开销趋势", "每日收入趋势"]) {
    const fading = await page.getByRole("tab", { name }).evaluate(async (tab) => {
      tab.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const card = tab.closest("section");
      return card.getAnimations({ subtree: true }).length;
    });
    const after = JSON.stringify(await boxes(page));
    check(after === before, `${name} at ${width}px: switching moved the chart card\nbefore ${before}\nafter  ${after}`);
    check(fading === 0, `${name} at ${width}px: ${fading} animations run on a switch, want 0`);
  }
}

async function slidingAFingerPicksDays(page) {
  const popover = page.getByTestId("chart-day-popover");
  const middle = async (date) => {
    const r = await page.locator(`[data-chart-day="${date}"]`).boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const shows = (date) => popover.filter({ hasText: date }).waitFor();
  await page.getByRole("tablist").evaluate((el) => el.scrollIntoView({ block: "center" }));
  const [first, next, last] = [await middle(dates[0]), await middle(dates[1]), await middle(dates.at(-1))];
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const restSoTheLiftIsNoFlick = () => page.waitForTimeout(300);
  const send = (type, point) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });

  await send("touchStart", first);
  await send("touchMove", { x: first.x + 1, y: first.y });
  await send("touchEnd");
  await shows(dates[0]);

  await send("touchStart", first);
  for (let i = 1; i <= 8; i++) await send("touchMove", { x: first.x + ((last.x - first.x) * i) / 8, y: first.y });
  await shows(dates.at(-1));
  await restSoTheLiftIsNoFlick();
  await send("touchEnd");
  await shows(dates.at(-1));

  await send("touchStart", next);
  await send("touchEnd");
  await shows(dates[1]);
  await send("touchStart", next);
  await send("touchEnd");
  await popover.waitFor({ state: "detached" });

  const startScroll = await page.evaluate(() => {
    window["popoverSeen"] = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="chart-day-popover"]')) window["popoverSeen"] = true;
    }).observe(document.body, { childList: true, subtree: true });
    return window.scrollY;
  });
  const oneDay = next.x - first.x;
  await send("touchStart", next);
  for (let i = 1; i <= 6; i++) await send("touchMove", { x: next.x + oneDay * i, y: next.y - oneDay * i * 2 });
  await send("touchEnd");
  await page.waitForTimeout(300);
  const { seen, scrolled } = await page.evaluate((from) => ({ seen: window["popoverSeen"], scrolled: window.scrollY !== from }), startScroll);
  check(scrolled, "a slanted swipe on the chart did not scroll the page");
  check(!seen, "scrolling the page from the chart showed a day");
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await touch.detach();
}

async function dayLabelsDoNotOverlap(page) {
  const size = page.viewportSize();
  if (size.width < 640) await page.setViewportSize({ ...size, width: 360 });
  const overlaps = await page.getByRole("tabpanel").evaluate((panel) => {
    const labels = [...panel.querySelectorAll("span")].filter((el) => /^\d\d$/.test(el.textContent)).map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect();
    });
    return labels.slice(1).filter((r, i) => r.left < labels[i].right + 2).length;
  });
  await page.setViewportSize(size);
  check(overlaps === 0, `${overlaps} day labels run into the next one`);
}

async function weekdayPlacement(page) {
  const row = page.locator(`main a[href="/?date=${dates[0]}"]`);
  const weekday = new Date(`${dates[0]}T00:00:00Z`).toLocaleDateString("zh-CN", { weekday: "short", timeZone: "UTC" });
  const date = await row.getByText(dates[0], { exact: true }).boundingBox();
  const day = await row.getByText(weekday, { exact: true }).boundingBox();
  if (page.viewportSize().width < 640) {
    check(day.y >= date.y + date.height - 1 && Math.abs(day.x - date.x) < 1, "weekday is not on its own row under the date");
  } else {
    check(day.x > date.x + date.width, "weekday is not beside the date");
  }
}

export default async function flow({ page, shot }) {
  await setLanguage(page, "zh");
  let trend;
  await page.route("**/api/cloud-v1/dashboard*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.trend = trend;
    await route.fulfill({ response, json: body });
  });
  const failures = [];
  const run = async (name, rows, steps) => {
    trend = rows;
    await page.goto(`/dashboard?month=${lastMonth}`);
    await page.locator("[data-chart-day]").first().waitFor();
    await page.mouse.move(0, 0);
    await shot(name);
    for (const step of steps) {
      await step(page).catch((err) => failures.push(`${name}, ${step.name}: ${err.message}`));
    }
  };

  await run("few-days", fewDaysOneHuge, [dayLabelsDoNotOverlap, switchingTabsMovesNothing]);
  await run("whole-month", everyDayRecorded, [wholeMonthFits, dayLabelsDoNotOverlap, switchingTabsMovesNothing, weekdayPlacement, slidingAFingerPicksDays]);

  await page.locator(`[data-chart-day="${dates[14]}"]`).click();
  await shot("whole-month-day-picked");
  check(failures.length === 0, failures.join("\n"));
}
