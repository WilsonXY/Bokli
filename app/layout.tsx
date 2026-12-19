import type { Metadata, Viewport } from "next";
import { preload } from "react-dom";
import { AppShell } from "@/components/AppShell";
import { I18nProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import { UnsavedGuardProvider } from "@/lib/unsaved-guard";
import "@fontsource-variable/noto-sans-sc";
import "./globals.css";

const LATIN_FONT = new URL(
  "@fontsource-variable/noto-sans-sc/files/noto-sans-sc-latin-wght-normal.woff2",
  import.meta.url,
).toString();

export const metadata: Metadata = {
  title: "Bokli 簿里 — 家庭摊位记账",
  description: "Bookkeeping for the family food stall: daily sheets, operating expenses, and month close",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f7f6f2",
};

const THEME_INIT_SCRIPT = `(function(){try{if(localStorage.getItem("bokli_theme")==="dark"){document.documentElement.classList.add("dark");document.documentElement.style.colorScheme="dark";}}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  preload(LATIN_FONT, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  return (
    <html lang="zh-Hans" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="font-sans font-medium bg-surface-canvas text-ink-primary antialiased selection:bg-brand-broccoli-light selection:text-brand-broccoli-dark">
        <ThemeProvider>
          <I18nProvider>
            <UnsavedGuardProvider>
              <AppShell>{children}</AppShell>
            </UnsavedGuardProvider>
          </I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
