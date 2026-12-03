import { sql, type SQL } from "drizzle-orm";
import { computeProfit, sumSen } from "../src/lib/money";

/** A month's raw totals as D1 returns them: SQL INTEGER sums as decimal text. */
export interface MonthTotals { cash: string; tng: string; cost: string; operating: string; sheetCount: string }

/**
 * The one definition of a month's totals. Month Close snapshots it (and re-checks it at commit),
 * and the Month Close and Operating Expenses pages preview it, so the figures shown are the ones closed.
 * `month` is a YYYY-MM value or SQL expression. Always returns exactly one row.
 */
export function monthTotalsQuery(month: SQL): SQL {
  // The month is bound once: as a subquery expression it may carry several parameters of its own.
  return sql`WITH m AS (SELECT ${month} AS month) SELECT
    (SELECT CAST(COALESCE(SUM(cash_sen),0) AS TEXT) FROM daily_sheets, m WHERE date LIKE (m.month || '-%')) AS cash,
    (SELECT CAST(COALESCE(SUM(tng_sen),0) AS TEXT) FROM daily_sheets, m WHERE date LIKE (m.month || '-%')) AS tng,
    (SELECT CAST(COALESCE(SUM(l.amount_sen),0) AS TEXT) FROM cost_lines l JOIN daily_sheets s ON s.id=l.daily_sheet_id, m WHERE s.date LIKE (m.month || '-%')) AS cost,
    (SELECT CAST(COALESCE(SUM(e.amount_sen),0) AS TEXT) FROM operating_expenses e, m WHERE e.month=m.month) AS operating,
    (SELECT CAST(COUNT(*) AS TEXT) FROM daily_sheets, m WHERE date LIKE (m.month || '-%')) AS sheetCount`;
}

/** Revenue, Daily Costs, Operating Expenses, Gross and Net Profit in sen; throws MoneyRangeError past safe integers. */
export function monthFigures(month: string, totals: MonthTotals) {
  const cashSen = sumSen([BigInt(totals.cash)]), tngSen = sumSen([BigInt(totals.tng)]);
  const revenueSen = sumSen([cashSen, tngSen]), dailyCostSen = sumSen([BigInt(totals.cost)]), operatingSen = sumSen([BigInt(totals.operating)]);
  return { month, revenueSen, dailyCostSen, operatingSen, ...computeProfit({ revenueSen, dailyCostSen, operatingSen }) };
}
