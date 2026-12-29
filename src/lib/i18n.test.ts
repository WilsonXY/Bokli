import { expect, it } from "vitest";

import { DICTIONARY } from "./i18n";

it("names each figure in Chinese, written out because other tests look labels up by key", () => {
  expect(DICTIONARY.zh).toMatchObject({
    cashRevenue: "现金收入",
    cashLeft: "剩余现金",
    tngRevenue: "TnG 收入",
    totalRevenue: "营业总额",
    revenueShort: "收入",
    costsShort: "开销",
    costsTitle: "日常开销",
    totalCosts: "日常开销",
    grossProfit: "当日毛利润",
    grossProfitShort: "当日毛利润",
    monthGrossProfit: "本月毛利润",
    operatingExpenses: "固定支出",
    expenseTotal: "固定支出总计",
    netProfit: "本月净利润",
    profitMargin: "净利率",
    sheetRevCol: "营业总额",
    sheetCostCol: "日常开销",
    sheetProfitCol: "毛利润",
    savedTotalRevenue: "已保存的营业总额",
    savedTotalCosts: "已保存的开销总额",
    cashOnHand: "现金实际余额",
    tngOnHand: "TnG 实际余额",
    actualTotal: "实际总金额",
    expectedNet: "账面净利润",
    reconciliationDiff: "对账差异",
    reconciliationShortBy: "少于账面",
    reconciliationOverBy: "多于账面",
  });
});
