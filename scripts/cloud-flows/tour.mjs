import { setLanguage } from "./settings-helpers.mjs";
const pages = {
  "/": "Cash Revenue",
  "/dashboard": "Cash vs TnG Revenue",
  "/expenses": "Stall Rent",
  "/close": "Close Month",
  "/settings": "Appearance",
};


export default async function flow({ page, shot }) {
  for (const lang of ["中文", "EN"]) {
    await setLanguage(page, lang === "EN" ? "en" : "zh");
    for (const [path, englishText] of Object.entries(pages)) {
      await page.goto(path);
      if (lang === "EN") await page.getByText(englishText).first().waitFor();
      else await page.locator("[aria-busy]").waitFor({ state: "detached" }).catch((err) => console.warn(`${path} still shows its loading state:`, err?.message ?? err));
      await shot(`${lang === "EN" ? "en" : "zh"}${path.replace("/", "-") || "-"}`.replace(/-$/, "-sheet"));
    }
  }

  await page.goto("/settings");
  await page.locator('input[name="bokli-theme"][value="dark"]').check({ force: true });
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
  await shot("en-settings-dark");
  await page.locator('input[name="bokli-theme"][value="light"]').check({ force: true });
  await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));

  await page.getByRole("button", { name: "Sign Out" }).last().click();
  await Promise.all([
    page.waitForRequest("**/cdn-cgi/access/logout"),
    page.getByRole("dialog").getByRole("button", { name: "Sign Out" }).click(),
  ]);
};
