import { describe, it, expect, expectTypeOf, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { amountAfter, bareText, renderInRouter } from "./render-in-router";

import {
  MonthCloseView,
  computeReconciliationGating,
  submitMonthClose,
  type ReconciliationGatingResult,
} from "./MonthCloseView";
import { DICTIONARY } from "@/lib/i18n";
import { tryParseSen } from "@/lib/money";

const t = DICTIONARY.zh;

const mockFinancials = {
  revenueSen: 100000,
  dailyCostSen: 40000,
  grossSen: 60000,
  operatingSen: 10000,
  netSen: 50000,
};

const varianceRow = (html: string) => {
  const at = html.lastIndexOf(t.reconciliationDiff);
  return html.slice(at, html.indexOf("</div>", at));
};

describe("variance colours: short of the books in red, over in blue", () => {
  const open = (cash: string) =>
    renderInRouter(
      React.createElement(MonthCloseView, {
        currentMonth: "2026-05",
        monthOptions: [{ month: "2026-05", status: "open" }],
        onRefresh: () => {},
        financials: mockFinancials,
        hasSheetsInMonth: true,
        initialCashOnHandInput: cash,
        initialTngOnHandInput: "",
      })
    );
  const closed = (differenceSen: number) =>
    renderInRouter(
      React.createElement(MonthCloseView, {
        currentMonth: "2026-05",
        monthOptions: [{ month: "2026-05", status: "closed" }],
        onRefresh: () => {},
        financials: mockFinancials,
        hasSheetsInMonth: true,
        closeRecord: {
          isClosed: true,
          isReopened: false,
          cashOnHandSen: 50000 + differenceSen,
          tngOnHandSen: 0,
          expectedSen: 50000,
          actualSen: 50000 + differenceSen,
          differenceSen,
          balanced: false,
          note: "x",
        },
      })
    );
  const closedVariance = (html: string) => {
    const at = html.indexOf(t.reconciliationDiff);
    return html.slice(at, html.indexOf("</div>", at));
  };

  it("open form: short in red", () => {
    const row = varianceRow(open("400.00"));
    expect(row).toContain(t.reconciliationShortBy);
    expect(row).toContain("text-finance-loss");
    expect(row).not.toContain("text-status-open");
  });

  it("closed month: over in blue, short in red", () => {
    expect(closedVariance(closed(10000))).toContain("text-status-open");
    expect(closedVariance(closed(10000))).not.toContain("text-finance-loss");
    expect(closedVariance(closed(-10000))).toContain("text-finance-loss");
    expect(closedVariance(closed(-10000))).not.toContain("text-status-open");
  });
});

describe("MonthCloseView variance-gating", () => {
  it("a passed check always has both amounts", () => {
    type Passed = Extract<ReconciliationGatingResult, { validationError: null }>;
    expectTypeOf<Passed["cashOnHandSen"]>().toEqualTypeOf<bigint>();
    expectTypeOf<Passed["tngOnHandSen"]>().toEqualTypeOf<bigint>();
  });
  describe("variance != 0 requires note (blocks submit and requires explanation)", () => {
    it("pure gating: blocks close when variance is non-zero and note is empty", () => {
      const gating = computeReconciliationGating({
        cashInput: "600.00",
        tngInput: "0.00",
        expectedNetSen: 50000n,
        closeNote: "",
        hasSheetsInMonth: true,
        confirmEmpty: false,
      });

      expect(gating.isBalanced).toBe(false);
      expect(gating.varianceSen).toBe(10000n);
      expect(gating.canClose).toBe(false);
      expect(gating.validationError).toBe("varianceNoteRequired");
    });

    it("pure gating: allows close when variance is non-zero but valid note is provided", () => {
      const gating = computeReconciliationGating({
        cashInput: "450.00",
        tngInput: "0.00",
        expectedNetSen: 50000n,
        closeNote: "Shortage due to till cash float correction",
        hasSheetsInMonth: true,
        confirmEmpty: false,
      });

      expect(gating.isBalanced).toBe(false);
      expect(gating.varianceSen).toBe(-5000n);
      expect(gating.canClose).toBe(true);
      expect(gating.validationError).toBeNull();
    });

    it("renders required badge and the over/short variance in markup when variance != 0 without note", () => {
      const html = renderInRouter(
        React.createElement(MonthCloseView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          financials: mockFinancials,
          hasSheetsInMonth: true,
          initialCashOnHandInput: "600.00",
          initialTngOnHandInput: "0.00",
          initialCloseNote: "",
          initialErrorMessage: t.varianceNoteRequired,
        })
      );

      const row = varianceRow(html);
      expect(row).toContain(t.reconciliationOverBy);
      expect(row).toContain("text-status-open");
      expect(row).not.toContain("text-finance-loss");
      expect(html).not.toContain(t.reconciliationBalanced);

      expect(html).toContain(t.noteRequiredBadge);

      expect(html).toContain(t.varianceNoteRequired);
    });
  });

  describe("variance == 0 allows close", () => {
    it("pure gating: allows close when variance is zero without requiring note", () => {
      const gating = computeReconciliationGating({
        cashInput: "300.00",
        tngInput: "200.00",
        expectedNetSen: 50000n,
        closeNote: "",
        hasSheetsInMonth: true,
        confirmEmpty: false,
      });

      expect(gating.isBalanced).toBe(true);
      expect(gating.varianceSen).toBe(0n);
      expect(gating.canClose).toBe(true);
      expect(gating.validationError).toBeNull();
    });

    it("renders a zero variance and marks note as optional in markup when variance == 0", () => {
      const html = renderInRouter(
        React.createElement(MonthCloseView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          financials: mockFinancials,
          hasSheetsInMonth: true,
          initialCashOnHandInput: "300.00",
          initialTngOnHandInput: "200.00",
          initialCloseNote: "",
        })
      );

      const row = varianceRow(html);
      expect(row).toContain("text-finance-profit");
      expect(row).not.toMatch(new RegExp(`${t.reconciliationOverBy}|${t.reconciliationShortBy}`));

      expect(html).not.toContain(`(${t.noteRequiredBadge})`);

      expect(html).toContain(t.closeNoteOptional);
    });
  });

  describe("invalid (unparseable) cash input shows inline error and blocks submit rather than counting RM0", () => {
    it("pure gating: invalid cash string returns null rather than 0n, blocks close with invalidAmount error", () => {
      expect(tryParseSen("abc")).toBeNull();
      expect(tryParseSen("12.34.56")).toBeNull();
      expect(tryParseSen("--50")).toBeNull();
      expect(tryParseSen("invalid-input")).toBeNull();

      const gating = computeReconciliationGating({
        cashInput: "invalid-cash",
        tngInput: "100.00",
        expectedNetSen: 50000n,
        closeNote: "",
        hasSheetsInMonth: true,
        confirmEmpty: false,
      });

      expect(gating.cashError).toBe(true);
      expect(gating.hasParseError).toBe(true);
      expect(gating.cashOnHandSen).toBeNull();

      expect(gating.actualCountedSen).toBeNull();
      expect(gating.varianceSen).toBeNull();

      expect(gating.canClose).toBe(false);
      expect(gating.validationError).toBe("invalidAmount");
    });

    it("renders inline error message, error border, and dash preview rather than RM 0.00 in markup", () => {
      const html = renderInRouter(
        React.createElement(MonthCloseView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          financials: mockFinancials,
          hasSheetsInMonth: true,
          initialCashOnHandInput: "abc",
          initialTngOnHandInput: "0.00",
        })
      );

      expect(html).toContain(t.invalidAmount);

      expect(html).toContain("border-finance-loss");

      expect(html).toContain("—");
      expect(html).not.toContain("RM0.00");
    });
  });

  describe("Chinese UI label verification for month close", () => {
    it("renders updated labels for 现金实际余额, TnG 实际余额, and 实际总金额", () => {
      const html = renderInRouter(
        React.createElement(MonthCloseView, {
          currentMonth: "2026-05",
          monthOptions: [{ month: "2026-05", status: "open" }],
          onRefresh: () => {},
          financials: mockFinancials,
          hasSheetsInMonth: true,
          initialCashOnHandInput: "300.00",
          initialTngOnHandInput: "200.00",
          initialCloseNote: "",
        })
      );

      expect(html).toContain("现金实际余额");
      expect(html).not.toContain("实际现金盘点");

      expect(html).toContain("TnG 实际余额");
      expect(html).not.toContain("Touch &#x27;n Go 期末余额");

      expect(html).toContain("实际总金额");
      expect(html).not.toContain("实点总金额");
    });
  });
});

describe("every figure of a closed month sits next to its own label", () => {
  const html = renderInRouter(
    React.createElement(MonthCloseView, {
      currentMonth: "2026-05",
      monthOptions: [{ month: "2026-05", status: "closed" }],
      onRefresh: () => {},
      financials: { ...mockFinancials, operatingSen: 10500, netSen: 49500 },
      hasSheetsInMonth: true,
      closeRecord: {
        isClosed: true,
        isReopened: false,
        cashOnHandSen: 30000,
        tngOnHandSen: 15500,
        expectedSen: 49500,
        actualSen: 45500,
        differenceSen: -4000,
        balanced: false,
        note: "x",
      },
    })
  );

  it("in the book summary", () => {
    expect({
      revenue: amountAfter(html, t.totalRevenue),
      dailyCosts: amountAfter(html, t.costsTitle),
      grossProfit: amountAfter(html, t.monthGrossProfit),
      operatingExpenses: amountAfter(html, t.operatingExpenses),
      netProfit: amountAfter(html, t.expectedNet),
    }).toEqual({
      revenue: "RM1,000.00",
      dailyCosts: "\u2212RM400.00",
      grossProfit: "RM600.00",
      operatingExpenses: "\u2212RM105.00",
      netProfit: "RM495.00",
    });
    expect(bareText(html), "Net Margin").toContain(`${t.profitMargin}49.5%`);
  });

  it("in the Reconciliation", () => {
    expect({
      cashOnHand: amountAfter(html, t.cashOnHand),
      tngOnHand: amountAfter(html, t.tngOnHand),
      totalCounted: amountAfter(html, t.actualTotal),
      variance: amountAfter(html, t.reconciliationDiff),
    }).toEqual({
      cashOnHand: "RM300.00",
      tngOnHand: "RM155.00",
      totalCounted: "RM455.00",
      variance: "\u2212RM40.00",
    });
  });
});

describe("submitMonthClose (Month Close submit handler)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(overrides: {
    cashInput: string;
    tngInput: string;
    closeNote?: string;
    hasSheetsInMonth?: boolean;
    confirmEmpty?: boolean;
    submitting?: boolean;
    reply?: { saved: true; result: never } | { saved: false; error: { error?: string; code: string } };
  }) {
    const closeNote = overrides.closeNote ?? "";
    const confirmEmpty = overrides.confirmEmpty ?? false;
    const gating = computeReconciliationGating({
      cashInput: overrides.cashInput,
      tngInput: overrides.tngInput,
      expectedNetSen: BigInt(mockFinancials.netSen),
      closeNote,
      hasSheetsInMonth: overrides.hasSheetsInMonth ?? true,
      confirmEmpty,
    });
    const reply = overrides.reply ?? { saved: true, result: {} as never };
    const saveImpl = vi.fn(async () => reply) as unknown as typeof import("@/lib/cloud-client").save & ReturnType<typeof vi.fn>;
    const deps = {
      submitting: overrides.submitting ?? false,
      gating,
      currentMonth: "2026-05",
      closeNote,
      confirmEmpty,
      t,
      setErrorMessage: vi.fn(),
      setSubmitting: vi.fn(),
      setSuccessMessage: vi.fn(),
      onClosed: vi.fn(),
      saveImpl,
    };
    return deps;
  }

  function expectBlocked(deps: ReturnType<typeof setup>, message: string) {
    expect(deps.saveImpl).not.toHaveBeenCalled();
    expect(deps.setSubmitting).not.toHaveBeenCalled();
    expect(deps.onClosed).not.toHaveBeenCalled();
    expect(deps.setErrorMessage).toHaveBeenNthCalledWith(1, null);
    expect(deps.setErrorMessage).toHaveBeenLastCalledWith(message);
  }

  it("blocks submit with invalidAmount when an amount is unparseable", async () => {
    const deps = setup({ cashInput: "abc", tngInput: "0.00" });
    await submitMonthClose(deps);
    expectBlocked(deps, t.invalidAmount);
  });

  it("invalidAmount takes priority over empty-month and missing-note errors", async () => {
    const deps = setup({
      cashInput: "12.34.56",
      tngInput: "0.00",
      hasSheetsInMonth: false,
      confirmEmpty: false,
      closeNote: "",
    });
    await submitMonthClose(deps);
    expectBlocked(deps, t.invalidAmount);
  });

  it("blocks submit with emptyMonthError for an empty month without confirmation", async () => {
    const deps = setup({
      cashInput: "600.00",
      tngInput: "0.00",
      hasSheetsInMonth: false,
      confirmEmpty: false,
      closeNote: "",
    });
    await submitMonthClose(deps);
    expectBlocked(deps, t.emptyMonthError);
  });

  it("blocks submit with varianceNoteRequired for a mismatched Reconciliation without a note", async () => {
    const deps = setup({ cashInput: "600.00", tngInput: "0.00", closeNote: "   " });
    await submitMonthClose(deps);
    expectBlocked(deps, t.varianceNoteRequired);
  });

  it("does nothing while a submission is already in flight", async () => {
    const deps = setup({ cashInput: "300.00", tngInput: "200.00", submitting: true });
    await submitMonthClose(deps);
    expect(deps.saveImpl).not.toHaveBeenCalled();
    expect(deps.setErrorMessage).not.toHaveBeenCalled();
    expect(deps.setSubmitting).not.toHaveBeenCalled();
  });

  it("submits a balanced Reconciliation with parsed amounts from gating", async () => {
    const deps = setup({ cashInput: "300.00", tngInput: "200.00" });
    await submitMonthClose(deps);

    expect(deps.saveImpl).toHaveBeenCalledTimes(1);
    const [operation, input] = (deps.saveImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(operation).toBe("month.close");
    expect(JSON.parse(JSON.stringify(input))).toEqual({
      month: "2026-05",
      cashOnHandSen: 30000,
      tngOnHandSen: 20000,
      confirmEmpty: false,
    });
    expect(deps.setSubmitting.mock.calls).toEqual([[true], [false]]);
    expect(deps.setErrorMessage.mock.calls).toEqual([[null]]);
    expect(deps.setSuccessMessage).toHaveBeenCalledWith(t.closeSuccess);
    expect(deps.onClosed).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(3500);
    expect(deps.setSuccessMessage).toHaveBeenLastCalledWith(null);
  });

  it("submits a mismatched Reconciliation with a trimmed note and empty-month confirmation", async () => {
    const deps = setup({
      cashInput: "450.00",
      tngInput: "0.00",
      closeNote: "  Till float correction  ",
      hasSheetsInMonth: false,
      confirmEmpty: true,
    });
    await submitMonthClose(deps);

    expect(deps.saveImpl).toHaveBeenCalledTimes(1);
    const [, input] = (deps.saveImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(input).toEqual({
      month: "2026-05",
      cashOnHandSen: 45000,
      tngOnHandSen: 0,
      note: "Till float correction",
      confirmEmpty: true,
    });
    expect(deps.onClosed).toHaveBeenCalledTimes(1);
  });

  it("surfaces a translated server error and resets submitting", async () => {
    const deps = setup({
      cashInput: "300.00",
      tngInput: "200.00",
      reply: { saved: false, error: { code: "closeChanged" } },
    });
    await submitMonthClose(deps);

    expect(deps.saveImpl).toHaveBeenCalledTimes(1);
    expect(deps.setErrorMessage).toHaveBeenLastCalledWith(t.closeChangedError);
    expect(deps.setSuccessMessage).not.toHaveBeenCalled();
    expect(deps.onClosed).not.toHaveBeenCalled();
    expect(deps.setSubmitting.mock.calls).toEqual([[true], [false]]);
  });
});
