import { sql, type SQL } from "drizzle-orm";
import type { BusinessMonth } from "../src/lib/datetime";
import { computeProfit, sumSen } from "../src/lib/money";
import { bigInteger, integer, rowReader, text } from "./rows";

export const monthTotals = rowReader({month:text<BusinessMonth>,cash:bigInteger,tng:bigInteger,cost:bigInteger,operating:bigInteger,sheetCount:integer});

export const monthClosedSql = sql`reopened_at IS NULL`;

export function monthTotalsQuery(month: SQL): SQL {
  // The month is bound once: as a subquery expression it may carry several parameters of its own.
  return sql`WITH m AS MATERIALIZED (SELECT ${month} AS month),
    s AS MATERIALIZED (SELECT id,cash_sen,tng_sen FROM m CROSS JOIN daily_sheets ON date BETWEEN m.month AND (m.month || char(0x10FFFF)) AND substr(date,1,7)=m.month)
    SELECT m.month AS month,st.cash AS cash,st.tng AS tng,
      (SELECT CAST(COALESCE(SUM(l.amount_sen),0) AS TEXT) FROM s CROSS JOIN cost_lines l ON l.daily_sheet_id=s.id) AS cost,
      (SELECT CAST(COALESCE(SUM(e.amount_sen),0) AS TEXT) FROM m CROSS JOIN operating_expenses e ON e.month=m.month) AS operating,
      st.sheetCount AS sheetCount
    FROM m,(SELECT CAST(COALESCE(SUM(cash_sen),0) AS TEXT) AS cash,CAST(COALESCE(SUM(tng_sen),0) AS TEXT) AS tng,CAST(COUNT(*) AS TEXT) AS sheetCount FROM s) st`;
}

export function monthFigures(totals: ReturnType<typeof monthTotals>) {
  const revenueSen = sumSen([totals.cash, totals.tng]), dailyCostSen = totals.cost, operatingSen = totals.operating;
  return { month: totals.month, revenueSen, dailyCostSen, operatingSen, ...computeProfit({ revenueSen, dailyCostSen, operatingSen }) };
}
