import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DailySheetForm as TypedDailySheetForm } from "./DailySheetForm";
import { ExpensesView as TypedExpensesView } from "./ExpensesView";
import { MonthCloseView as TypedMonthCloseView } from "./MonthCloseView";
import { amountAfter } from "./render-in-router";
import { DICTIONARY } from "@/lib/i18n";
import { plainSen } from "@/lib/plain-sen";
import DailySheetPage from "@/pages/DailySheetPage";
import MonthClosePage from "@/pages/MonthClosePage";

const DailySheetForm = plainSen(TypedDailySheetForm);
const ExpensesView = plainSen(TypedExpensesView);
const MonthCloseView = plainSen(TypedMonthCloseView);

const t = DICTIONARY.zh;
let requests: { sent: string; body: unknown }[];

beforeEach(() => {
  requests = [];
  vi.stubGlobal("fetch", async (input: string | Request) => {
    if (typeof input === "string") return Response.json({ id: 7, role: "Operator" });
    requests.push({ sent: `${input.method} ${new URL(input.url).pathname}`, body: await input.json() });
    return Response.json({ error: "Forbidden", code: "forbidden" }, { status: 403 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(element: React.ReactElement) {
  const router = createMemoryRouter([{ path: "*", element }]);
  render(React.createElement(RouterProvider, { router }));
  return router;
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const dialog = (name: string) => screen.getByRole("dialog", { name });
const type = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });

describe("each Daily Sheet dialog shows its own figures", () => {
  beforeEach(() => {
    open(
      React.createElement(DailySheetForm, {
        date: "2026-05-15",
        todayKl: "2026-05-15",
        initialCashSen: 45000,
        initialTngSen: 12050,
        initialCostLines: [
          { category: "restock", amountSen: 8000, paidFromCash: true },
          { category: "gas", amountSen: 1250, paidFromCash: true },
          { category: "transport", amountSen: 500 },
        ],
        savedSheet: { id: 1, updatedAt: "2026-05-15 10:00:00" },
        isClosed: false,
        onRefresh: () => {},
      })
    );
  });

  const deleteGasLine = () => click(`${t.delete} ${t.catGas} RM 12.50`);
  const changeTheDay = () => {
    type("cash-input", "500");
    deleteGasLine();
    fireEvent.click(within(dialog(t.confirmDeleteCostLineTitle)).getByRole("button", { name: t.confirmDeleteBtn }));
  };

  it("saving: the amounts on screen now", () => {
    changeTheDay();
    click(t.saveSheet);
    const text = dialog(t.confirmSaveTitle).textContent!;
    expect({
      revenue: amountAfter(text, t.totalRevenue),
      paidFromCash: amountAfter(text, t.addedBackIncluded),
      dailyCosts: amountAfter(text, t.totalCosts),
      grossProfit: amountAfter(text, t.grossProfit),
    }).toEqual({
      revenue: "RM700.50",
      paidFromCash: "RM80.00",
      dailyCosts: "\u2212RM85.00",
      grossProfit: "RM615.50",
    });
  });

  it("deleting the Daily Sheet: the amounts saved before", () => {
    changeTheDay();
    click(t.deleteSheetBtn);
    const text = dialog(t.confirmDeleteSheetTitle).textContent!;
    expect({
      revenue: amountAfter(text, t.savedTotalRevenue),
      dailyCosts: amountAfter(text, t.savedTotalCosts),
    }).toEqual({ revenue: "RM570.50", dailyCosts: "\u2212RM97.50" });
  });

  it("deleting a Cost Line: that line's amount", () => {
    deleteGasLine();
    expect(amountAfter(dialog(t.confirmDeleteCostLineTitle).textContent!, t.catGas)).toBe("RM12.50");
  });
});

it("says a refused Daily Sheet save saved nothing, not that nothing was deleted, and sends no more until a reload", async () => {
  let sends = 0;
  vi.stubGlobal("fetch", async (input: string | Request) => {
    if (typeof input === "string") return Response.json({ id: 7, role: "Operator" });
    sends++;
    return Response.json({ code: "sheetChanged" }, { status: 409 });
  });
  open(
    React.createElement(DailySheetForm, {
      date: "2026-05-14",
      todayKl: "2026-05-15",
      initialCashSen: 45000,
      initialTngSen: 0,
      initialCostLines: [],
      savedSheet: { id: 1, updatedAt: "2026-05-14 10:00:00" },
      isClosed: false,
      onRefresh: () => {},
    })
  );
  type("cash-input", "500");
  click(t.saveSheet);
  fireEvent.click(within(dialog(t.confirmSaveTitle)).getByRole("button", { name: t.confirmSaveBtn }));
  await screen.findByText(t.sheetChangedSaveError);
  expect(screen.queryByText(t.sheetChangedError)).toBeNull();
  click(t.saveSheet);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sends).toBe(1);
});

it("refuses an Operating Expense of RM 0 without sending it", async () => {
  open(
    React.createElement(ExpensesView, {
      currentMonth: "2026-05",
      monthOptions: [{ month: "2026-05", status: "open" }],
      initialExpenses: [],
      summary: null,
      isClosed: false,
      initialIsDraftOpen: true,
      onRefresh: () => {},
    })
  );
  type("expense-amount-input", "0");
  await act(async () => click(t.addExpense));
  expect(screen.getByRole("alert").textContent).toBe(t.invalidAmount);
  expect(requests).toEqual([]);

  type("expense-amount-input", "0.01");
  click(t.addExpense);
  await screen.findByText(t.forbiddenError);
  expect(requests).toEqual([
    { sent: "POST /api/cloud-v1/expenses", body: { month: "2026-05", type: "rental", amountSen: 1 } },
  ]);
});

it("warns before leaving Month Close with only a Close Note typed", async () => {
  const router = open(
    React.createElement(MonthCloseView, {
      currentMonth: "2026-05",
      monthOptions: [{ month: "2026-05", status: "open" }],
      financials: { revenueSen: 100000, dailyCostSen: 40000, grossSen: 60000, operatingSen: 10000, netSen: 50000 },
      hasSheetsInMonth: true,
      onRefresh: () => {},
    })
  );
  type("close-note-input", "Extra float");
  await act(() => router.navigate("/settings"));
  const warning = dialog(t.discardUnsavedTitle);
  expect(warning.textContent).toContain(t.discardUnsavedCloseDesc);
  expect(router.state.location.pathname).toBe("/");

  fireEvent.click(within(warning).getByRole("button", { name: t.keepEditingBtn }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((document.getElementById("close-note-input") as HTMLInputElement).value).toBe("Extra float");
  expect(router.state.location.pathname).toBe("/");
});

describe("the success message hides by itself", () => {
  const month = { currentMonth: "2026-05" as const, monthOptions: [{ month: "2026-05" as const, status: "open" as const }], onRefresh: () => {} };
  const screens = [
    {
      screen: "Daily Sheet",
      afterMs: 3500,
      text: t.deleteSheetSuccess,
      element: React.createElement(DailySheetForm, {
        date: "2026-05-15",
        todayKl: "2026-05-15",
        initialCashSen: 45000,
        initialTngSen: 0,
        initialCostLines: [],
        savedSheet: { id: 1, updatedAt: "2026-05-15 10:00:00" },
        isClosed: false,
        onRefresh: () => {},
      }),
      succeed: () => {
        click(t.deleteSheetBtn);
        fireEvent.click(within(dialog(t.confirmDeleteSheetTitle)).getByRole("button", { name: t.confirmDeleteBtn }));
      },
    },
    {
      screen: "Operating Expenses",
      afterMs: 3000,
      text: t.addExpenseSuccess,
      element: React.createElement(ExpensesView, {
        ...month,
        initialExpenses: [],
        summary: null,
        isClosed: false,
        initialIsDraftOpen: true,
      }),
      succeed: () => {
        type("expense-amount-input", "5");
        click(t.addExpense);
      },
    },
    {
      screen: "Month Close",
      afterMs: 3500,
      text: t.closeSuccess,
      element: React.createElement(MonthCloseView, {
        ...month,
        financials: { revenueSen: 0, dailyCostSen: 0, grossSen: 0, operatingSen: 0, netSen: 0 },
        hasSheetsInMonth: true,
      }),
      succeed: () => {
        type("close-cash-input", "0");
        type("close-tng-input", "0");
        click(t.btnPerformClose);
      },
    },
  ];
  const shown = (text: string) => screen.queryAllByText(text).some((el) => !el.classList.contains("sr-only"));
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", async (input: string | Request) =>
      Response.json(typeof input === "string" ? { id: 7, role: "Operator" } : { expense: { id: 1, month: "2026-05", type: "rental", amountSen: 500, note: null } }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(screens)("$screen: after $afterMs ms", async ({ element, succeed, text, afterMs }) => {
    open(element);
    succeed();
    for (let i = 0; i < 100 && !shown(text); i++) await act(() => new Promise((done) => setImmediate(done)));
    expect(shown(text)).toBe(true);
    await wait(afterMs - 100);
    expect(shown(text)).toBe(true);
    await wait(100);
    expect(shown(text)).toBe(false);
  });
});

describe("Cash and TnG are not swapped between the Worker's reply, the screen and the save", () => {
  const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
  const typeInto = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
  const reads = (page: string, reply: unknown) =>
    vi.stubGlobal("fetch", async (input: string | Request) => {
      if (typeof input === "string") return Response.json(input.includes(page) ? reply : { id: 7, role: "Operator" });
      requests.push({ sent: `${input.method} ${new URL(input.url).pathname}`, body: await input.json() });
      return Response.json({ error: "Forbidden", code: "forbidden" }, { status: 403 });
    });

  it("on the Daily Sheet", async () => {
    reads("/sheets", {
      date: "2026-05-15",
      todayKl: "2026-05-15",
      isClosed: false,
      data: { sheet: { id: 1, cashSen: 45000, tngSen: 12050, updatedAt: "2026-05-15 10:00:00" }, costLines: [] },
    });
    open(React.createElement(DailySheetPage));
    await screen.findByLabelText(t.cashRevenue);
    expect({ cash: input(t.cashRevenue).value, tng: input(t.tngRevenue).value }).toEqual({ cash: "450", tng: "120.50" });

    typeInto(t.cashRevenue, "500");
    typeInto(t.tngRevenue, "130.50");
    click(t.saveSheet);
    fireEvent.click(within(dialog(t.confirmSaveTitle)).getByRole("button", { name: t.confirmSaveBtn }));
    await screen.findByText(t.forbiddenError);
    expect(requests).toMatchObject([{ sent: "POST /api/cloud-v1/sheets", body: { cashSen: 50000, tngSen: 13050 } }]);
  });

  const figures = { revenueSen: 45500, dailyCostSen: 0, grossSen: 45500, operatingSen: 0, netSen: 45500 };

  it("on an open Month Close", async () => {
    reads("/close", {
      activeMonth: "2026-05",
      monthOptions: [{ month: "2026-05", status: "open" }],
      financials: figures,
      hasSheetsInMonth: true,
      userRole: "Operator",
      closeRecord: null,
    });
    Element.prototype.scrollIntoView = () => {};
    open(React.createElement(MonthClosePage));
    await screen.findByLabelText(t.cashOnHand);
    typeInto(t.cashOnHand, "300");
    typeInto(t.tngOnHand, "155");
    expect({ cash: input(t.cashOnHand).value, tng: input(t.tngOnHand).value }).toEqual({ cash: "300", tng: "155" });

    click(t.btnPerformClose);
    await screen.findByText(t.forbiddenError);
    expect(requests).toMatchObject([{ sent: "POST /api/cloud-v1/close", body: { cashOnHandSen: 30000, tngOnHandSen: 15500 } }]);
  });

  it("on a closed Month Close", async () => {
    reads("/close", {
      activeMonth: "2026-05",
      monthOptions: [{ month: "2026-05", status: "closed" }],
      financials: figures,
      hasSheetsInMonth: true,
      userRole: "Operator",
      closeRecord: {
        ...figures, closedAt: "2026-06-01T01:00:00.000Z", reopenedAt: null, reopenReason: null, note: null,
        cashOnHandSen: 30000, tngOnHandSen: 15500, expectedSen: 45500, actualSen: 45500, differenceSen: 0, balanced: true,
      },
    });
    open(React.createElement(MonthClosePage));
    await screen.findByText(t.cashOnHand);
    const text = document.body.textContent!;
    expect({ cash: amountAfter(text, t.cashOnHand), tng: amountAfter(text, t.tngOnHand) }).toEqual({ cash: "RM300.00", tng: "RM155.00" });
  });
});
