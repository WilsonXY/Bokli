import { sql, type SQL } from "drizzle-orm";
import { computeProfit, sumSen } from "../src/lib/money";

/** A month's raw totals as D1 returns them: SQL INTEGER sums as decimal text. */
export interface MonthTotals { month: string; cash: string; tng: string; cost: string; operating: string; sheetCount: string }

/**
 * The month's totals that Month Close and its previews share. Month Close snapshots it (and re-checks it at commit),
 * and the Month Close and Operating Expenses pages preview it, so the figures shown are the ones closed.
 * `month` is a YYYY-MM value or SQL expression. Always returns exactly one row.
 */
export function monthTotalsQuery(month: SQL): SQL {
  // The month is bound once: as a subquery expression it may carry several parameters of its own.
  return sql`WITH m AS (SELECT ${month} AS month) SELECT m.month AS month,
    (SELECT CAST(COALESCE(SUM(cash_sen),0) AS TEXT) FROM daily_sheets, m WHERE substr(date,1,7)=m.month) AS cash,
    (SELECT CAST(COALESCE(SUM(tng_sen),0) AS TEXT) FROM daily_sheets, m WHERE substr(date,1,7)=m.month) AS tng,
    (SELECT CAST(COALESCE(SUM(l.amount_sen),0) AS TEXT) FROM cost_lines l JOIN daily_sheets s ON s.id=l.daily_sheet_id, m WHERE substr(s.date,1,7)=m.month) AS cost,
    (SELECT CAST(COALESCE(SUM(e.amount_sen),0) AS TEXT) FROM operating_expenses e, m WHERE e.month=m.month) AS operating,
    (SELECT CAST(COUNT(*) AS TEXT) FROM daily_sheets, m WHERE substr(date,1,7)=m.month) AS sheetCount FROM m`;
}

/** Revenue, Daily Costs, Operating Expenses, Gross and Net Profit in sen; throws MoneyRangeError past safe integers. */
export function monthFigures(totals: MonthTotals) {
  const cashSen = sumSen([BigInt(totals.cash)]), tngSen = sumSen([BigInt(totals.tng)]);
  const revenueSen = sumSen([cashSen, tngSen]), dailyCostSen = sumSen([BigInt(totals.cost)]), operatingSen = sumSen([BigInt(totals.operating)]);
  return { month: totals.month, revenueSen, dailyCostSen, operatingSen, ...computeProfit({ revenueSen, dailyCostSen, operatingSen }) };
}
