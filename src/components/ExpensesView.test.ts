import { describe, it, expect, vi } from "vitest";
import React from "react";
import ReactDOMServer from "react-dom/server";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

import {
  ExpensesView,
  formatDeleteModalRecordCount,
  mergeOperatingExpenses,
  resolveExpenseDraftAfterAdd,
  type ExpenseDraftField,
  type OperatingExpenseItem,
} from "./ExpensesView";

describe("ExpensesView frontend review fixes", () => {
  describe("mergeOperatingExpenses & formatDeleteModalRecordCount", () => {
    it("groups duplicate items and aggregates ids and amounts", () => {
      const items: OperatingExpenseItem[] = [
        {
          id: 101,
          month: "2026-05",
          type: "rental",
          amountSen: 5000,
          note: "Main Stall",
          createdAt: "2026-05-01 10:00:00",
        },
        {
          id: 102,
          month: "2026-05",
          type: "rental",
          amountSen: 3000,
          note: "Main Stall",
          createdAt: "2026-05-02 10:00:00",
        },
        {
          id: 103,
          month: "2026-05",
          type: "rental",
          amountSen: 2000,
          note: "Main Stall",
          createdAt: "2026-05-03 10:00:00",
        },
        {
          id: 104,
          month: "2026-05",
          type: "utilities",
          amountSen: 1500,
          note: "Water",
          createdAt: "2026-05-01 10:00:00",
        },
      ];

      const merged = mergeOperatingExpenses(items);
      expect(merged).toHaveLength(2);

      const rentalMerged = merged.find((m) => m.type === "rental");
      expect(rentalMerged).toBeDefined();
      expect(rentalMerged?.ids).toEqual([101, 102, 103]);
      expect(rentalMerged?.amountSen).toBe(10000);

      const utilsMerged = merged.find((m) => m.type === "utilities");
      expect(utilsMerged).toBeDefined();
      expect(utilsMerged?.ids).toEqual([104]);
      expect(utilsMerged?.amountSen).toBe(1500);
    });

    it("formats delete modal record count correctly for single and plural counts", () => {
      expect(formatDeleteModalRecordCount(1)).toBe("removes 1 record");
      expect(formatDeleteModalRecordCount(2)).toBe("removes 2 records");
      expect(formatDeleteModalRecordCount(3)).toBe("removes 3 records");
      expect(formatDeleteModalRecordCount(5)).toBe("removes 5 records");
    });
  });

  describe("Delete confirmation modal rendering", () => {
    it("renders clean confirmation modal without redundant records count row", () => {
      const pendingDelete = {
        key: "rental_Main Stall_101",
        type: "rental" as const,
        note: "Main Stall",
        amountSen: 10000,
        ids: [101, 102, 103],
      };

      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [],
          summary: null,
          isClosed: false,
          initialPendingDeleteExpense: pendingDelete,
        }),
      );

      // Verify modal is rendered
      expect(html).toContain('role="dialog"');
      expect(html).toContain('id="confirm-delete-expense-desc"');

      // Verify redundant record count is omitted from description and details table
      expect(html).not.toContain("removes 3 records</span> — ");
      expect(html).not.toContain('data-testid="modal-record-count"');
      expect(html).not.toContain("Records:");

      // Verify item snapshot details still show note and amount
      expect(html).toContain("Main Stall");
      expect(html).toContain("100.00");
    });

    it("renders simplified headers, 本月毛利润, and omits the total count badge from list header", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [
            {
              id: 1,
              month: "2026-05",
              type: "rental",
              amountSen: 5000,
              note: "Main Stall",
              createdAt: "2026-05-01 10:00:00",
            },
          ],
          summary: {
            grossSen: 10500,
            operatingSen: 5000,
            netSen: 5500,
          },
          isClosed: false,
        }),
      );

      // P4: 固定支出 instead of 固定运营支出
      expect(html).toContain("固定支出");
      expect(html).not.toContain("固定运营支出");

      // P5: Removed counter/expenseTotal row from list header
      expect(html).not.toContain("固定支出总计");

      // P6: Financial impact card renders 本月毛利润 instead of 当日毛利润
      expect(html).toContain("本月毛利润");
      expect(html).not.toContain("当日毛利润");
    });

    it("has no share-of-gross-profit bar, even when expenses exceed Gross Profit (owner removed it)", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [
            {
              id: 1,
              month: "2026-05",
              type: "rental",
              amountSen: 10001, // RM 100.01
              note: "Rent",
              createdAt: "2026-05-01 10:00:00",
            },
          ],
          summary: {
            grossSen: 10000, // RM 100.00
            operatingSen: 10001,
            netSen: -1,
          },
          isClosed: false,
        }),
      );

      expect(html).not.toContain("占本月毛利润");
      expect(html).not.toContain("超出毛利润");
      expect(html).not.toContain("无毛利润可覆盖");
      // The ledger below still carries the result, with the loss in red
      expect(html).toContain("本月毛利润");
      expect(html).toContain("text-finance-loss");
    });
  });
  describe("Invalid amount error inline parity", () => {
    it("renders inline amount error under input without top banner when amountError is true", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [],
          isClosed: false,
          initialIsDraftOpen: true,
          initialAmountError: true,
        }),
      );

      // Verify inline error under input is present with boxed styling
      expect(html).toContain("请输入有效金额");
      expect(html).toContain("bg-finance-loss-light");
      expect(html).toContain("border-finance-loss-border");

      // Verify top inlineError banner is NOT present
      expect(html).not.toContain("animate-slide-down");
      expect(html).not.toContain('aria-label="关闭"');
    });

    it("renders top banner when inlineError is present (e.g. API error or other errors)", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [],
          isClosed: false,
          initialIsDraftOpen: true,
          initialInlineError: "Network connection failed",
        }),
      );

      // Verify top banner is rendered
      expect(html).toContain("Network connection failed");
      expect(html).toContain('aria-label="关闭"');
    });

    it("renders inline note-required error under note input with boxed styling and no top banner when other category has empty note", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [],
          isClosed: false,
          initialIsDraftOpen: true,
          initialNewType: "other",
          initialNoteInput: "",
          initialNoteError: true,
        }),
      );

      // Verify inline error under note input is present with boxed styling
      expect(html).toContain('id="expense-note-error"');
      expect(html).toContain('role="alert"');
      expect(html).toContain("必须填写备注说明");
      expect(html).toContain("类别为&#x27;其他&#x27;时");
      expect(html).toContain("bg-finance-loss-light");
      expect(html).toContain("border-finance-loss-border");
      expect(html).toContain("rounded-lg");
      expect(html).toContain("text-finance-loss");
      expect(html).toContain("font-medium");

      // Verify note input has error border and accessibility attributes
      const noteInput = html.match(/<input[^>]*aria-describedby="expense-note-error"[^>]*>/)?.[0] ?? "";
      expect(noteInput).toContain('aria-invalid="true"');
      expect(noteInput).toMatch(/class="(?:[^"]* )?border-finance-loss[ "]/);

      // Verify top inlineError banner is NOT present
      expect(html).not.toContain("animate-slide-down");
      expect(html).not.toContain('aria-label="关闭"');
    });
  });

  describe("long amount dynamic sizing", () => {
    it("applies dynamic shrink classes on long money amounts > 11 chars", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [
            {
              id: 1,
              month: "2026-05",
              type: "rental",
              amountSen: 120000000, // RM1200000.00 -> 12 chars
              note: "Warehouse",
              createdAt: "2026-05-01 10:00:00",
            },
          ],
          summary: {
            grossSen: 100568612, // RM1005686.12 -> 12 chars
            operatingSen: 120000000, // RM1200000.00 -> 12 chars
            netSen: -19431388, // -RM194313.88 -> 13 chars
          },
          isClosed: false,
          initialPendingDeleteExpense: {
            key: "rental_Warehouse_1",
            type: "rental",
            note: "Warehouse",
            amountSen: 120000000,
            ids: [1],
          },
        }),
      );

      // Summary hero Operating Expenses: RM 1,200,000.00 (>11 chars) -> text-2xl instead of text-3xl
      expect(html).toContain("1,200,000");
      expect(html).toMatch(/class="[^"]*text-2xl sm:text-4xl font-bold tracking-tight text-ink-primary"/);

      // Summary ruled Gross Profit: RM 1,005,686.12 (>11 chars) -> replaces text-base with text-xs
      expect(html).toContain("RM 1,005,686.12");
      expect(html).toMatch(/class="[^"]*text-xs sm:text-base font-bold text-ink-primary"[^>]*><span[^>]*>RM 1,005,686\.12/);
      expect(html).not.toMatch(/class="[^"]*text-base sm:text-base font-bold text-ink-primary"[^>]*><span[^>]*>RM 1,005,686\.12/);

      // Summary ruled Operating Expenses: RM 1,200,000.00 (>11 chars) -> replaces text-base with text-xs and highlights subtracted outflow in red
      expect(html).toContain("RM 1,200,000.00");
      expect(html).toMatch(/class="[^"]*text-xs sm:text-base font-semibold num-tabular text-finance-loss"/);

      // Summary ruled Net Profit: −RM 194,313.88 (>11 chars) -> text-base instead of text-xl
      expect(html).toContain("194,313");
      expect(html).toMatch(/class="[^"]*text-base sm:text-2xl font-bold tracking-tight text-finance-loss"/);

      // Merged expense item: RM 1,200,000.00 (>11 chars) -> replaces text-base with text-xs
      expect(html).toMatch(/class="[^"]*text-xs font-bold text-ink-primary whitespace-nowrap"[^>]*><span[^>]*>RM 1,200,000\.00/);

      // Delete modal snapshot: RM 1,200,000.00 (>11 chars) -> replaces text-base with text-xs
      expect(html).toMatch(/class="[^"]*text-xs font-bold text-finance-loss whitespace-nowrap"[^>]*><span[^>]*>RM 1,200,000\.00/);
    });

    it("keeps standard base classes on money amounts <= 11 chars", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(ExpensesView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          initialExpenses: [
            {
              id: 1,
              month: "2026-05",
              type: "rental",
              amountSen: 500000, // RM 5,000.00 -> 11 chars
              note: "Main Stall",
              createdAt: "2026-05-01 10:00:00",
            },
          ],
          summary: {
            grossSen: 500000, // RM 5,000.00 -> 11 chars
            operatingSen: 500000, // RM 5,000.00 -> 11 chars
            netSen: 0, // RM 0.00 -> 7 chars
          },
          isClosed: false,
        }),
      );

      // Summary hero Operating Expenses: RM 5,000.00 (11 chars) -> text-3xl sm:text-4xl
      expect(html).toMatch(/class="[^"]*text-3xl sm:text-4xl font-bold tracking-tight text-ink-primary"/);

      // Summary ruled Gross Profit: RM 5,000.00 (11 chars) -> keeps text-base sm:text-base (no text-xs)
      expect(html).toMatch(/class="[^"]*text-base sm:text-base font-bold text-ink-primary"[^>]*><span[^>]*>RM 5,000\.00/);
      expect(html).not.toMatch(/class="[^"]*text-xs[^"]*"[^>]*><span[^>]*>RM 5,000\.00/);

      // Summary ruled Net Profit: RM 0.00 (7 chars) -> text-xl sm:text-2xl
      expect(html).toMatch(/class="[^"]*text-xl sm:text-2xl font-bold tracking-tight text-finance-profit"/);

      // Merged expense item: RM 5,000.00 (11 chars) -> keeps text-base (no text-xs)
      expect(html).toMatch(/class="[^"]*text-base font-bold text-ink-primary whitespace-nowrap"[^>]*><span[^>]*>RM 5,000\.00/);
    });
  });
});

describe("in-flight edit rebase (resolveExpenseDraftAfterAdd)", () => {
  const touched = (...fields: ExpenseDraftField[]) => new Set<ExpenseDraftField>(fields);

  it("clears the whole draft and closes the card when nothing was typed during the flight", () => {
    expect(resolveExpenseDraftAfterAdd(touched())).toEqual({
      clearAmount: true,
      clearNote: true,
      closeDraft: true,
    });
  });

  it("keeps a half-typed amount started during the add and leaves the card open", () => {
    expect(resolveExpenseDraftAfterAdd(touched("amount"))).toEqual({
      clearAmount: false,
      clearNote: true,
      closeDraft: false,
    });
  });

  it("keeps a note typed during the add and leaves the card open", () => {
    expect(resolveExpenseDraftAfterAdd(touched("note"))).toEqual({
      clearAmount: true,
      clearNote: false,
      closeDraft: false,
    });
  });

  it("keeps both fields when the Operator retyped the whole draft mid-flight", () => {
    expect(resolveExpenseDraftAfterAdd(touched("amount", "note"))).toEqual({
      clearAmount: false,
      clearNote: false,
      closeDraft: false,
    });
  });
});
