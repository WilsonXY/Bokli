import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DailySheetForm as TypedDailySheetForm } from "./DailySheetForm";
import { ExpensesView as TypedExpensesView } from "./ExpensesView";
import { MonthCloseView as TypedMonthCloseView } from "./MonthCloseView";
import { SettingsView } from "./SettingsView";
import { DICTIONARY } from "@/lib/i18n";
import { plainSen } from "@/lib/plain-sen";

const DailySheetForm = plainSen(TypedDailySheetForm);
const ExpensesView = plainSen(TypedExpensesView);
const MonthCloseView = plainSen(TypedMonthCloseView);

const t = DICTIONARY.zh;
const month = { currentMonth: "2026-05" as const, monthOptions: [{ month: "2026-05" as const, status: "open" as const }], onRefresh: () => {} };
const sheet = () =>
  React.createElement(DailySheetForm, {
    date: "2026-05-15",
    todayKl: "2026-05-15",
    initialCashSen: 45000,
    initialTngSen: 12050,
    initialCostLines: [
      { category: "restock", amountSen: 8000 },
      { category: "gas", amountSen: 1250 },
    ],
    savedSheet: { id: 1, updatedAt: "2026-05-15 10:00:00" },
    isClosed: false,
    onRefresh: () => {},
  });
const expenses = () =>
  React.createElement(ExpensesView, {
    ...month,
    initialExpenses: [{ id: 3, month: "2026-05", type: "rental", amountSen: 80000, note: null, createdAt: "2026-05-01 10:00:00" }],
    summary: null,
    isClosed: false,
    initialIsDraftOpen: true,
  });
const monthClose = () =>
  React.createElement(MonthCloseView, {
    ...month,
    financials: { revenueSen: 0, dailyCostSen: 0, grossSen: 0, operatingSen: 0, netSen: 0 },
    hasSheetsInMonth: true,
  });

let router: ReturnType<typeof createMemoryRouter>;
let answer: () => Promise<Response>;

beforeEach(() => {
  answer = () => new Promise(() => {});
  vi.stubGlobal("fetch", async (input: string | Request) =>
    typeof input === "string" ? Response.json({ id: 7, role: "Operator" }) : answer());
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const byId = (id: string) => document.getElementById(id)!;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const opened = () => screen.queryAllByRole("dialog");
const leaveFrom = (id: string) => async () => {
  byId(id).focus();
  await act(() => router.navigate("/elsewhere"));
};

interface DialogCase {
  dialog: string;
  screen: () => React.ReactElement;
  prepare?: () => void;
  open: () => void | Promise<void>;
  title: string;
  focus: string;
  stay: string;
  backTo: () => HTMLElement;
  confirm?: string;
}
const dialogs: DialogCase[] = [
  { dialog: "save the Daily Sheet", screen: sheet, prepare: () => type("cash-input", "500"), open: () => void fireEvent.click(button(t.saveSheet)),
    title: t.confirmSaveTitle, focus: t.cancel, stay: t.cancel, backTo: () => button(t.saveSheet), confirm: t.confirmSaveBtn },
  { dialog: "delete the Daily Sheet", screen: sheet, open: () => void fireEvent.click(button(t.deleteSheetBtn)),
    title: t.confirmDeleteSheetTitle, focus: t.cancel, stay: t.cancel, backTo: () => button(t.deleteSheetBtn), confirm: t.confirmDeleteBtn },
  { dialog: "delete a Cost Line", screen: sheet, open: () => void fireEvent.click(button(`${t.delete} ${t.catGas} RM 12.50`)),
    title: t.confirmDeleteCostLineTitle, focus: t.cancel, stay: t.cancel, backTo: () => button(`${t.delete} ${t.catGas} RM 12.50`) },
  { dialog: "discard the Daily Sheet's changes", screen: sheet, prepare: () => type("cash-input", "500"), open: () => void fireEvent.click(button(t.discardChanges)),
    title: t.discardUnsavedTitle, focus: t.keepEditingBtn, stay: t.keepEditingBtn, backTo: () => button(t.discardChanges) },
  { dialog: "leave the Daily Sheet", screen: sheet, prepare: () => type("cash-input", "500"), open: leaveFrom("tng-input"),
    title: t.discardUnsavedTitle, focus: t.keepEditingBtn, stay: t.keepEditingBtn, backTo: () => byId("tng-input") },
  { dialog: "delete an Operating Expense", screen: expenses, open: () => void fireEvent.click(button(new RegExp(`^${t.delete} ${t.catRental}`))),
    title: t.confirmDeleteItemTitle, focus: t.cancel, stay: t.cancel, backTo: () => button(new RegExp(`^${t.delete} ${t.catRental}`)), confirm: t.confirmDeleteBtn },
  { dialog: "leave Operating Expenses", screen: expenses, prepare: () => type("expense-amount-input", "5"), open: leaveFrom("expense-amount-input"),
    title: t.discardUnsavedTitle, focus: t.keepEditingBtn, stay: t.keepEditingBtn, backTo: () => byId("expense-amount-input") },
  { dialog: "leave Month Close", screen: monthClose, prepare: () => type("close-cash-input", "5"), open: leaveFrom("close-cash-input"),
    title: t.discardUnsavedTitle, focus: t.keepEditingBtn, stay: t.keepEditingBtn, backTo: () => byId("close-cash-input") },
  { dialog: "sign out", screen: () => React.createElement(SettingsView), open: () => void fireEvent.click(button(t.signOut)),
    title: t.confirmSignOutTitle, focus: t.cancel, stay: t.cancel, backTo: () => button(t.signOut) },
];

const show = (element: React.ReactElement) => {
  router = createMemoryRouter([{ path: "*", element }]);
  render(React.createElement(RouterProvider, { router }));
};
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const settled = () => act(() => new Promise((done) => setImmediate(done)));

describe.each(dialogs)("the dialog to $dialog", ({ screen: element, prepare, open, title, focus, stay, backTo, confirm }) => {
  const openIt = async () => {
    await open();
    const box = screen.getByRole("dialog", { name: title });
    expect(opened()).toEqual([box]);
    return box;
  };
  beforeEach(async () => {
    show(element());
    await settled();
    prepare?.();
  });

  it("is a modal with its own title and description, and starts on the safe button", async () => {
    const box = await openIt();
    expect(box.getAttribute("aria-modal")).toBe("true");
    expect(byId(box.getAttribute("aria-describedby")!).textContent).not.toBe("");
    expect(document.activeElement).toBe(within(box).getByRole("button", { name: focus }));
    expect(document.documentElement.style.overflow).toBe("hidden");
  });

  it("keeps Tab inside", async () => {
    const buttons = within(await openIt()).getAllByRole("button");
    buttons.at(-1)!.focus();
    press("Tab");
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0], { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(buttons.at(-1));
  });

  it("closes on Escape, on the backdrop and on its safe button, and gives focus back", async () => {
    const waysOut = [
      () => press("Escape"),
      () => fireEvent.click(opened()[0]),
      () => fireEvent.click(within(opened()[0]).getByRole("button", { name: stay })),
    ];
    for (const wayOut of waysOut) {
      const box = await openIt();
      fireEvent.click(byId(box.getAttribute("aria-labelledby")!));
      expect(opened()).toEqual([box]);
      wayOut();
      expect(opened()).toEqual([]);
      expect(document.activeElement).toBe(backTo());
      expect(document.documentElement.style.overflow).toBe("");
    }
  });

  it.runIf(confirm)("stays open while its request runs, then says why it was refused", async () => {
    const box = await openIt();
    const { promise, resolve: refuse } = Promise.withResolvers<Response>();
    answer = () => promise;
    fireEvent.click(within(box).getByRole("button", { name: confirm }));
    await settled();
    press("Escape");
    fireEvent.click(box);
    expect(opened()).toEqual([box]);
    expect(within(box).getByRole("status").textContent).not.toBe("");
    for (const each of within(box).getAllByRole("button")) expect((each as HTMLButtonElement).disabled).toBe(true);

    refuse(Response.json({ error: "Forbidden", code: "forbidden" }, { status: 403 }));
    for (let i = 0; i < 100 && !within(box).queryByRole("alert"); i++) await settled();
    expect(within(box).getByRole("alert").textContent).toBe(t.forbiddenError);
    expect(within(box).getByRole("status").textContent).toBe("");
    press("Escape");
    expect(opened()).toEqual([]);
  });
});

describe("leaving the Daily Sheet with a dialog open", () => {
  it.each(dialogs.filter(({ screen: element, dialog }) => element === sheet && !dialog.startsWith("leave")))(
    "replaces the dialog to $dialog, and staying returns to its button",
    async ({ open, backTo }) => {
      show(sheet());
      await settled();
      type("cash-input", "500");
      await open();
      const warning = () => screen.getByRole("dialog", { name: t.discardUnsavedTitle });
      await act(() => router.navigate("/elsewhere"));
      expect(opened()).toEqual([warning()]);
      expect(warning().textContent).toContain(t.discardUnsavedDesc);
      fireEvent.click(within(warning()).getByRole("button", { name: t.keepEditingBtn }));
      expect(opened()).toEqual([]);
      expect(document.activeElement).toBe(backTo());
    },
  );
});

it.each(dialogs.filter(({ dialog }) => ["save the Daily Sheet", "delete a Cost Line"].includes(dialog)))(
  "keeps Delete Daily Sheet from replacing the open dialog to $dialog",
  async ({ prepare, open }) => {
    show(sheet());
    await settled();
    prepare?.();
    const deleteSheet = button(t.deleteSheetBtn) as HTMLButtonElement;
    expect(deleteSheet.disabled).toBe(false);
    await open();
    const [box] = opened();
    expect(deleteSheet.disabled).toBe(true);
    fireEvent.click(deleteSheet);
    expect(opened()).toEqual([box]);
  },
);

describe("focus after a dialog whose button is gone", () => {
  const confirm = async (reply: unknown) => {
    answer = async () => Response.json(reply);
    const box = opened()[0];
    fireEvent.click(within(box).getAllByRole("button").at(-1)!);
    for (let i = 0; i < 100 && opened().length; i++) await settled();
    expect(opened()).toEqual([]);
  };

  it("after a save, goes to the day's result, never to a number field that opens the keyboard", async () => {
    show(sheet());
    type("cash-input", "500");
    fireEvent.click(button(t.saveSheet));
    await confirm({ sheet: { id: 1, date: "2026-05-15", cashSen: 50000, tngSen: 12050, updatedAt: "2026-05-15 11:00:00" }, costLines: [] });
    expect((button(t.saveSheet) as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement!.tagName).toBe("DIV");
    expect(document.activeElement!.textContent).toContain(t.grossProfit);
  });

  it("after deleting the Daily Sheet, goes to Cash Revenue", async () => {
    show(sheet());
    fireEvent.click(button(t.deleteSheetBtn));
    await confirm({ deleted: true });
    expect(document.activeElement).toBe(byId("cash-input"));
  });

  it("after deleting a Cost Line, goes to the button that adds one", async () => {
    show(sheet());
    fireEvent.click(button(`${t.delete} ${t.catGas} RM 12.50`));
    await confirm({});
    expect(document.activeElement).toBe(button(t.addCostLine));
  });

  it("after deleting an Operating Expense with the add form open, goes to the form's amount, as the add button is not there", async () => {
    show(expenses());
    fireEvent.click(button(new RegExp(`^${t.delete} ${t.catRental}`)));
    await confirm({ deleted: 1 });
    expect(document.activeElement).toBe(byId("expense-amount-input"));
  });
});
