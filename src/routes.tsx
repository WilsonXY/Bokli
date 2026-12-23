import { useLayoutEffect } from "react";
import { Outlet, useLocation, useNavigationType, type RouteObject } from "react-router";
import { AppShell } from "@/components/AppShell";
import { I18nProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import DailySheetPage from "@/pages/DailySheetPage";
import DashboardPage from "@/pages/DashboardPage";
import ExpensesPage from "@/pages/ExpensesPage";
import MonthClosePage from "@/pages/MonthClosePage";
import SettingsPage from "@/pages/SettingsPage";

function Layout() {
  const { key } = useLocation();
  const openedByBackOrForward = useNavigationType() === "POP";
  useLayoutEffect(() => {
    const content = document.querySelector("main > *");
    const startsOffScreen = content !== null && content.getBoundingClientRect().top < 0;
    if (!openedByBackOrForward && startsOffScreen) window.scrollTo(0, 0);
  }, [key, openedByBackOrForward]);

  return (
    <ThemeProvider>
      <I18nProvider>
        <AppShell>
          <Outlet />
        </AppShell>
      </I18nProvider>
    </ThemeProvider>
  );
}

export const pages = {
  "/": <DailySheetPage />,
  "/dashboard": <DashboardPage />,
  "/expenses": <ExpensesPage />,
  "/close": <MonthClosePage />,
  "/settings": <SettingsPage />,
};

const crashed = (
  <p className="p-6">
    出错了 · Something went wrong. <a className="underline" href="/">重新打开 · Reopen Bokli</a>
  </p>
);

export const routes: RouteObject[] = [
  { element: <Layout />, errorElement: crashed, children: Object.entries(pages).map(([path, element]) => ({ path, element })) },
];
