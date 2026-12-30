import { sql } from "drizzle-orm";
import { createD1Adapter,runD1SqlBatch } from "./d1";
import { monthClosedSql, monthFigures, monthTotals, monthTotalsQuery } from "./month-figures";
import { getTodayInKualaLumpur, type BusinessDate, type BusinessMonth } from "../src/lib/datetime";
import { isValidDateStr, isValidMonthStr, sumSen, subSen, computeProfit, evaluateReconciliation } from "../src/lib/money";
import { resolveActiveMonthView } from "../src/lib/months";
import { COST_CATEGORIES, type CostCategory, type OperatingExpenseType } from "../src/lib/vocab";
import type { CloudReads, MonthCloseWithReconciliation, MonthTile, Wire } from "../src/lib/cloud-contract";
import { ApiError } from "./api-error";
import type { CloudIdentity } from "./auth";
import { bigInteger, flag, id, integer, nullable, oneOf, rowReader, text } from "./rows";
type Db = ReturnType<typeof createD1Adapter>;

const sheetRow = rowReader({id,date:text<BusinessDate>,cashSen:integer,tngSen:integer,note:nullable(text),createdAt:text,updatedAt:text});
const lineRow = rowReader({lineId:id,lineSheetId:id,lineAmount:integer,lineCategory:text<CostCategory>,lineNote:nullable(text),lineCreatedAt:text,linePaidFromCash:flag});
const sheetStateRow = rowReader({id:nullable(id),isClosed:flag});
const closeRow = rowReader({id,month:text<BusinessMonth>,revenueSen:integer,dailyCostSen:integer,grossSen:integer,operatingSen:integer,netSen:integer,
  cashOnHandSen:nullable(integer),tngOnHandSen:nullable(integer),note:nullable(text),closedAt:text,reopenedAt:nullable(text),reopenReason:nullable(text)});
const monthListRow = rowReader({month:text<BusinessMonth>,closeJson:nullable(text)});
const monthRow = rowReader({month:text<BusinessMonth>,closeJson:nullable(text),cash:bigInteger,tng:bigInteger,cost:bigInteger,operating:bigInteger});
const expenseRow = rowReader({id,month:text<BusinessMonth>,type:text<OperatingExpenseType>,amountSen:integer,note:nullable(text),createdAt:text,updatedAt:text});
const trendRow = rowReader({date:text<BusinessDate>,cash:bigInteger,tng:bigInteger,cost:bigInteger});
const categoryRow = rowReader({category:oneOf(COST_CATEGORIES),amount:bigInteger});
const historyRow = rowReader({closeJson:text});
const sheetDateRow = rowReader({date:text<BusinessDate>});

export async function readDailySheet(db: Db, requestedDate?: string): Promise<CloudReads["sheets"]> {
  const todayKl = getTodayInKualaLumpur();
  const date = requestedDate && isValidDateStr(requestedDate) && requestedDate <= todayKl ? requestedDate : todayKl;
  const rows = await db.all(sql`
    SELECT CAST(s.id AS TEXT) AS id,s.date,CAST(s.cash_sen AS TEXT) AS cashSen,CAST(s.tng_sen AS TEXT) AS tngSen,
      s.note,s.created_at AS createdAt,s.updated_at AS updatedAt,
      CASE WHEN c.id IS NOT NULL AND ${monthClosedSql} THEN 1 ELSE 0 END AS isClosed,
      CAST(l.id AS TEXT) AS lineId,CAST(l.daily_sheet_id AS TEXT) AS lineSheetId,CAST(l.amount_sen AS TEXT) AS lineAmount,
      l.category AS lineCategory,l.note AS lineNote,l.created_at AS lineCreatedAt,l.paid_from_cash AS linePaidFromCash
    FROM (SELECT ${date} AS date) target LEFT JOIN daily_sheets s ON s.date=target.date
    LEFT JOIN month_closes c ON c.month=substr(target.date,1,7)
    LEFT JOIN cost_lines l ON l.daily_sheet_id=s.id ORDER BY l.id`);
  const state = sheetStateRow(rows[0]);
  if (state.id === null) return {date,todayKl,isClosed:state.isClosed,data:null};
  const sheet = sheetRow(rows[0]);
  const costLines = rows.filter(row=>(row as {lineId:unknown}).lineId!==null).map(lineRow).map(r=>({id:r.lineId,dailySheetId:r.lineSheetId,amountSen:r.lineAmount,
    category:r.lineCategory,note:r.lineNote,createdAt:r.lineCreatedAt,paidFromCash:r.linePaidFromCash}));
  const totalCostSen = sumSen(costLines.map(r=>BigInt(r.amountSen)));
  const totalRevenueSen = sumSen([BigInt(sheet.cashSen),BigInt(sheet.tngSen)]);
  const grossProfitSen = subSen(totalRevenueSen,totalCostSen);
  return {date,todayKl,isClosed:state.isClosed,data:{sheet,costLines,totalCostSen:Number(totalCostSen),totalRevenueSen:Number(totalRevenueSen),grossProfitSen:Number(grossProfitSen)}};
}

const closeJson = sql`json_object('id',CAST(c.id AS TEXT),'month',c.month,
  'revenueSen',CAST(c.revenue_sen AS TEXT),'dailyCostSen',CAST(c.daily_cost_sen AS TEXT),
  'grossSen',CAST(c.gross_sen AS TEXT),'operatingSen',CAST(c.operating_sen AS TEXT),'netSen',CAST(c.net_sen AS TEXT),
  'cashOnHandSen',CAST(c.cash_on_hand_sen AS TEXT),'tngOnHandSen',CAST(c.tng_on_hand_sen AS TEXT),
  'note',c.note,'closedAt',c.closed_at,'reopenedAt',c.reopened_at,'reopenReason',c.reopen_reason)`;

function closeRecord(json: string): Wire<MonthCloseWithReconciliation> {
  const row = closeRow(JSON.parse(json));
  const reconciliation = evaluateReconciliation({expectedSen:BigInt(row.netSen),cashOnHandSen:BigInt(row.cashOnHandSen??0),tngOnHandSen:BigInt(row.tngOnHandSen??0)});
  return {...row,...wire(reconciliation),...(reconciliation.balanced?{}:{warning:`Reconciliation mismatch: expected ${reconciliation.expectedSen} sen, actual ${reconciliation.actualSen} sen (difference: ${reconciliation.differenceSen} sen)`})};
}
function wire<T>(value: T): Wire<T> {
  return JSON.parse(JSON.stringify(value,(_,v)=>typeof v === "bigint"?Number(sumSen([v])):v));
}
function monthsQuery(current: string) {
  return sql`
    WITH closed AS MATERIALIZED (
      SELECT month FROM month_closes WHERE month<=${current} AND ${monthClosedSql}
    ),
    open_sheets AS MATERIALIZED (
      SELECT id,substr(date,1,7) AS month FROM daily_sheets
      WHERE date<=${`${current}-31`} AND substr(date,1,7) NOT IN (SELECT month FROM closed)
    ),
    sheets AS (SELECT o.month,SUM(s.cash_sen) AS cash,SUM(s.tng_sen) AS tng FROM open_sheets o CROSS JOIN daily_sheets s ON s.id=o.id GROUP BY o.month),
    costs AS (SELECT o.month,SUM(l.amount_sen) AS cost FROM open_sheets o CROSS JOIN cost_lines l ON l.daily_sheet_id=o.id GROUP BY o.month),
    expenses AS (
      SELECT month,SUM(amount_sen) AS operating FROM operating_expenses
      WHERE month<=${current} AND month NOT IN (SELECT month FROM closed) GROUP BY month
    ),
    available AS (SELECT month FROM sheets UNION SELECT month FROM expenses UNION SELECT month FROM month_closes WHERE month<=${current})
    SELECT a.month,COALESCE(CAST(s.cash AS TEXT),'0') AS cash,COALESCE(CAST(s.tng AS TEXT),'0') AS tng,
      COALESCE(CAST(k.cost AS TEXT),'0') AS cost,COALESCE(CAST(e.operating AS TEXT),'0') AS operating,
      CASE WHEN c.id IS NULL THEN NULL ELSE ${closeJson} END AS closeJson
    FROM available a LEFT JOIN sheets s ON s.month=a.month LEFT JOIN costs k ON k.month=a.month
      LEFT JOIN expenses e ON e.month=a.month LEFT JOIN month_closes c ON c.month=a.month ORDER BY a.month DESC`;
}
function monthListQuery(current: string) {
  return sql`
    WITH available AS (
      SELECT substr(date,1,7) AS month FROM daily_sheets WHERE date<=${`${current}-31`}
      UNION SELECT month FROM operating_expenses WHERE month<=${current}
      UNION SELECT month FROM month_closes WHERE month<=${current}
    )
    SELECT a.month,CASE WHEN c.id IS NULL THEN NULL ELSE ${closeJson} END AS closeJson
    FROM available a LEFT JOIN month_closes c ON c.month=a.month ORDER BY a.month DESC`;
}
function months(rows: ReturnType<typeof monthRow>[]) {
  return rows.map(row=> {
    const close=row.closeJson===null?null:closeRecord(row.closeJson);
    const closed=close!==null&&!close.reopenedAt;
    if (closed) {
      const tile: MonthTile={
        month:row.month,revenueSen:BigInt(close.revenueSen),dailyCostSen:BigInt(close.dailyCostSen),grossSen:BigInt(close.grossSen),
        operatingSen:BigInt(close.operatingSen),netSen:BigInt(close.netSen),status:"closed",balanced:close.balanced,
      };
      return {month:row.month,tile,close};
    }
    const revenueSen=sumSen([row.cash,row.tng]),dailyCostSen=row.cost,operatingSen=row.operating;
    const tile: MonthTile={month:row.month,revenueSen,dailyCostSen,operatingSen,...computeProfit({revenueSen,dailyCostSen,operatingSen}),status:close?.reopenedAt?"reopened":"open"};
    return {month:row.month,tile,close};
  });
}
function monthList(rows: ReturnType<typeof monthListRow>[]) {
  return rows.map(row=> {
    const close=row.closeJson===null?null:closeRecord(row.closeJson);
    const status=close===null?"open":close.reopenedAt?"reopened":"closed";
    const tile: MonthTile={month:row.month,revenueSen:0n,dailyCostSen:0n,grossSen:0n,operatingSen:0n,netSen:0n,status};
    return {month:row.month,tile,close};
  });
}

export async function readMonthPage(db: Db, page: "dashboard"|"expenses"|"close", identity: CloudIdentity, requestedMonth?: string): Promise<CloudReads[typeof page]> {
  const current = getTodayInKualaLumpur().slice(0,7);
  const active = requestedMonth && isValidMonthStr(requestedMonth) ? sql`${requestedMonth>current?current:requestedMonth}` : sql`
    COALESCE((SELECT MAX(month) FROM (
      SELECT substr(MAX(date),1,7) AS month FROM daily_sheets WHERE date<=${`${current}-31`}
      UNION ALL SELECT MAX(month) FROM operating_expenses WHERE month<=${current}
      UNION ALL SELECT MAX(month) FROM month_closes WHERE month<=${current})),${current})`;
  const queries = [page==="dashboard"?monthsQuery(current):monthListQuery(current)];
  if (page==="expenses") queries.push(sql`
    SELECT CAST(id AS TEXT) AS id,month,type,CAST(amount_sen AS TEXT) AS amountSen,note,created_at AS createdAt,updated_at AS updatedAt
    FROM operating_expenses WHERE month=${active} ORDER BY operating_expenses.id`);
  if (page!=="dashboard") queries.push(monthTotalsQuery(active));
  if (page==="dashboard") queries.push(sql`
    WITH m AS (SELECT ${active} AS month)
    SELECT s.date,CAST(s.cash_sen AS TEXT) AS cash,CAST(s.tng_sen AS TEXT) AS tng,
      COALESCE(CAST(SUM(l.amount_sen) AS TEXT),'0') AS cost
    FROM m CROSS JOIN daily_sheets s ON s.date BETWEEN (m.month || '-01') AND (m.month || '-31')
      LEFT JOIN cost_lines l ON l.daily_sheet_id=s.id
    GROUP BY s.id ORDER BY s.date`,sql`
    WITH m AS (SELECT ${active} AS month)
    SELECT l.category,CAST(SUM(l.amount_sen) AS TEXT) AS amount
    FROM m CROSS JOIN daily_sheets s ON s.date BETWEEN (m.month || '-01') AND (m.month || '-31')
      CROSS JOIN cost_lines l ON l.daily_sheet_id=s.id
    GROUP BY l.category`);
  const results = await runD1SqlBatch(db,queries);
  const recorded=page==="dashboard"?months(results[0].results.map(monthRow)):monthList(results[0].results.map(monthListRow));
  const tiles=recorded.map(r=>r.tile);
  const view=resolveActiveMonthView(requestedMonth,tiles,current);
  const month=view.activeMonth;
  const selected=recorded.find(r=>r.month===month);
  const tile=selected?.tile??{month,revenueSen:0n,dailyCostSen:0n,grossSen:0n,operatingSen:0n,netSen:0n,status:"open" as const};
  if (page!=="dashboard") {
    const totals=monthTotals(results[results.length-1].results[0]);
    const figures=wire(monthFigures(totals));
    if (page==="close") return {...view,financials:figures,closeRecord:selected?.close??null,hasSheetsInMonth:totals.sheetCount>0,userRole:identity.role};
    return {...view,expenses:results[1].results.map(expenseRow),summary:figures,isClosed:tile.status==="closed"};
  }
  const trend=results[1].results.map(trendRow).map(r=>({date:r.date,cashSen:r.cash,tngSen:r.tng,totalSen:sumSen([r.cash,r.tng]),costSen:r.cost}));
  const costByCategory=Object.fromEntries(COST_CATEGORIES.map(c=>[c,0n])) as Record<CostCategory,bigint>;
  for(const row of results[2].results.map(categoryRow)) costByCategory[row.category]=row.amount;
  const cashSen=sumSen(trend.map(r=>r.cashSen)),tngSen=sumSen(trend.map(r=>r.tngSen));
  return wire({activeMonth:month,tiles:selected?tiles:[tile,...tiles],tile,trend,split:{cashSen,tngSen,totalSen:sumSen([cashSen,tngSen])},costByCategory});
}
export async function readHistory(db: Db): Promise<CloudReads["history"]> {
  const rows=(await db.all(sql`SELECT ${closeJson} AS closeJson FROM month_closes c ORDER BY c.month DESC`)).map(historyRow);
  return rows.map(row=>{
    const {warning: _warning,...close}=closeRecord(row.closeJson);
    void _warning;
    return close;
  });
}
export async function readSheetDates(db: Db, month: string): Promise<CloudReads["sheet-dates"]> {
  if (!isValidMonthStr(month)) throw new ApiError(400,"invalidQuery");
  const rows = (await db.all(sql`SELECT date FROM daily_sheets WHERE date BETWEEN ${`${month}-01`} AND ${`${month}-31`} ORDER BY date`)).map(sheetDateRow);
  return {month,dates:rows.map(r=>r.date)};
}
