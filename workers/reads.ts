import { sql } from "drizzle-orm";
import { createD1Adapter,runD1SqlBatch } from "./d1";
import { monthFigures, monthTotalsQuery, type MonthTotals } from "./month-figures";
import { getTodayInKualaLumpur } from "../src/lib/datetime";
import { isValidDateStr, isValidMonthStr, sumSen, subSen, computeProfit, evaluateReconciliation } from "../src/lib/money";
import { resolveActiveMonthView } from "../src/lib/months";
import { COST_CATEGORIES, type CostCategory } from "../src/lib/vocab";
import type { CloudReads, MonthCloseWithReconciliation, MonthTile, Wire } from "../src/lib/cloud-contract";
import type { MonthClose } from "../src/db/schema";
import { ApiError, type CloudIdentity } from "./auth";
type Db = ReturnType<typeof createD1Adapter>;

function sen(value: string): bigint {
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw new ApiError(503,"invalidRecord");
  return sumSen([BigInt(value)]);
}
function id(value: string): number {
  const result = Number(sen(value));
  if (result <= 0) throw new ApiError(503,"invalidRecord");
  return result;
}
export async function readDailySheet(db: Db, requestedDate?: string): Promise<CloudReads["sheets"]> {
  const todayKl = getTodayInKualaLumpur();
  const date = requestedDate && isValidDateStr(requestedDate) && requestedDate <= todayKl ? requestedDate : todayKl;
  const rows = await db.all<{id:string|null;date:string;cashSen:string;tngSen:string;note:string|null;createdAt:string;updatedAt:string;isClosed:number;
    lineId:string|null;lineSheetId:string;lineAmount:string;lineCategory:string;lineNote:string|null;lineCreatedAt:string;linePaidFromCash:number}>(sql`
    SELECT CAST(s.id AS TEXT) AS id,s.date,CAST(s.cash_sen AS TEXT) AS cashSen,CAST(s.tng_sen AS TEXT) AS tngSen,
      s.note,s.created_at AS createdAt,s.updated_at AS updatedAt,
      CASE WHEN c.id IS NOT NULL AND (c.reopened_at IS NULL OR c.reopened_at='') THEN 1 ELSE 0 END AS isClosed,
      CAST(l.id AS TEXT) AS lineId,CAST(l.daily_sheet_id AS TEXT) AS lineSheetId,CAST(l.amount_sen AS TEXT) AS lineAmount,
      l.category AS lineCategory,l.note AS lineNote,l.created_at AS lineCreatedAt,l.paid_from_cash AS linePaidFromCash
    FROM (SELECT ${date} AS date) target LEFT JOIN daily_sheets s ON s.date=target.date
    LEFT JOIN month_closes c ON c.month=substr(target.date,1,7)
    LEFT JOIN cost_lines l ON l.daily_sheet_id=s.id ORDER BY l.id`);
  const [row] = rows;
  const isClosed = Boolean(row.isClosed);
  if (row.id === null) return {date,todayKl,isClosed,data:null};
  const sheet = {id:id(row.id),date:row.date,cashSen:Number(sen(row.cashSen)),tngSen:Number(sen(row.tngSen)),note:row.note,createdAt:row.createdAt,updatedAt:row.updatedAt};
  const costLines = rows.filter(r=>r.lineId!==null).map(r=>({id:id(r.lineId!),dailySheetId:id(r.lineSheetId),amountSen:Number(sen(r.lineAmount)),
    category:r.lineCategory,note:r.lineNote,createdAt:r.lineCreatedAt,paidFromCash:Boolean(r.linePaidFromCash)}));
  const totalCostSen = sumSen(costLines.map(r=>BigInt(r.amountSen)));
  const totalRevenueSen = sumSen([BigInt(sheet.cashSen),BigInt(sheet.tngSen)]);
  const grossProfitSen = subSen(totalRevenueSen,totalCostSen);
  return {date,todayKl,isClosed,data:{sheet,costLines,totalCostSen:Number(totalCostSen),totalRevenueSen:Number(totalRevenueSen),grossProfitSen:Number(grossProfitSen)}};
}

type RawClose = { [K in keyof MonthClose]: NonNullable<MonthClose[K]> extends number ? string | Extract<MonthClose[K],null> : MonthClose[K] };
const closeJson = sql`json_object('id',CAST(c.id AS TEXT),'month',c.month,
  'revenueSen',CAST(c.revenue_sen AS TEXT),'dailyCostSen',CAST(c.daily_cost_sen AS TEXT),
  'grossSen',CAST(c.gross_sen AS TEXT),'operatingSen',CAST(c.operating_sen AS TEXT),'netSen',CAST(c.net_sen AS TEXT),
  'cashOnHandSen',CAST(c.cash_on_hand_sen AS TEXT),'tngOnHandSen',CAST(c.tng_on_hand_sen AS TEXT),
  'note',c.note,'closedAt',c.closed_at,'reopenedAt',c.reopened_at,'reopenReason',c.reopen_reason)`;

function closeRecord(raw: RawClose): Wire<MonthCloseWithReconciliation> {
  const row = {...raw,id:id(raw.id),
    revenueSen:Number(sen(raw.revenueSen)),dailyCostSen:Number(sen(raw.dailyCostSen)),grossSen:Number(sen(raw.grossSen)),
    operatingSen:Number(sen(raw.operatingSen)),netSen:Number(sen(raw.netSen)),
    cashOnHandSen:raw.cashOnHandSen===null?null:Number(sen(raw.cashOnHandSen)),tngOnHandSen:raw.tngOnHandSen===null?null:Number(sen(raw.tngOnHandSen))};
  const reconciliation = evaluateReconciliation({expectedSen:BigInt(row.netSen),cashOnHandSen:BigInt(row.cashOnHandSen??0),tngOnHandSen:BigInt(row.tngOnHandSen??0)});
  return {...row,...wire(reconciliation),...(reconciliation.balanced?{}:{warning:`Reconciliation mismatch: expected ${reconciliation.expectedSen} sen, actual ${reconciliation.actualSen} sen (difference: ${reconciliation.differenceSen} sen)`})};
}
function wire<T>(value: T): Wire<T> {
  return JSON.parse(JSON.stringify(value,(_,v)=>typeof v === "bigint"?Number(sumSen([v])):v));
}
interface MonthListRow { month:string;closeJson:string|null }
interface MonthRow extends MonthListRow { cash:string;tng:string;cost:string;operating:string }
function monthsQuery(current: string) {
  return sql`
    WITH closed AS MATERIALIZED (
      SELECT month FROM month_closes WHERE month<=${current} AND (reopened_at IS NULL OR reopened_at='')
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
function months(rows: MonthRow[]) {
  return rows.map(row=> {
    const close=row.closeJson===null?null:closeRecord(JSON.parse(row.closeJson) as RawClose);
    const closed=close!==null&&!close.reopenedAt;
    if (closed) {
      const tile: MonthTile={
        month:row.month,revenueSen:BigInt(close.revenueSen),dailyCostSen:BigInt(close.dailyCostSen),grossSen:BigInt(close.grossSen),
        operatingSen:BigInt(close.operatingSen),netSen:BigInt(close.netSen),status:"closed",balanced:close.balanced,
      };
      return {month:row.month,tile,close};
    }
    const cashSen=sen(row.cash),tngSen=sen(row.tng),revenueSen=sumSen([cashSen,tngSen]),dailyCostSen=sen(row.cost),operatingSen=sen(row.operating);
    const tile: MonthTile={month:row.month,revenueSen,dailyCostSen,operatingSen,...computeProfit({revenueSen,dailyCostSen,operatingSen}),status:close?.reopenedAt?"reopened":"open"};
    return {month:row.month,tile,close};
  });
}
function monthList(rows: MonthListRow[]) {
  return rows.map(row=> {
    const close=row.closeJson===null?null:closeRecord(JSON.parse(row.closeJson) as RawClose);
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
  const recorded=page==="dashboard"?months(results[0].results as MonthRow[]):monthList(results[0].results as MonthListRow[]);
  const tiles=recorded.map(r=>r.tile);
  const view=resolveActiveMonthView(requestedMonth,tiles,current);
  const month=view.activeMonth;
  const selected=recorded.find(r=>r.month===month);
  const tile=selected?.tile??{month,revenueSen:0n,dailyCostSen:0n,grossSen:0n,operatingSen:0n,netSen:0n,status:"open" as const};
  if (page!=="dashboard") {
    const totals=results[results.length-1].results[0] as MonthTotals;
    const figures=wire(monthFigures(totals));
    if (page==="close") return {...view,financials:figures,closeRecord:selected?.close??null,hasSheetsInMonth:Number(totals.sheetCount)>0,userRole:identity.role};
    const rows=results[1].results as {id:string;month:string;type:string;amountSen:string;note:string|null;createdAt:string;updatedAt:string}[];
    return {...view,expenses:rows.map(r=>({...r,id:id(r.id),amountSen:Number(sen(r.amountSen))})),summary:figures,isClosed:tile.status==="closed"};
  }
  const trendRows=results[1].results as {date:string;cash:string;tng:string;cost:string}[];
  const trend=trendRows.map(r=>({date:r.date,cashSen:sen(r.cash),tngSen:sen(r.tng),totalSen:sumSen([sen(r.cash),sen(r.tng)]),costSen:sen(r.cost)}));
  const categoryRows=results[2].results as {category:CostCategory;amount:string}[];
  const costByCategory=Object.fromEntries(COST_CATEGORIES.map(c=>[c,0n])) as Record<CostCategory,bigint>;
  for(const row of categoryRows) costByCategory[row.category]=sen(row.amount);
  const cashSen=sumSen(trend.map(r=>r.cashSen)),tngSen=sumSen(trend.map(r=>r.tngSen));
  return wire({activeMonth:month,tiles:selected?tiles:[tile,...tiles],tile,trend,split:{cashSen,tngSen,totalSen:sumSen([cashSen,tngSen])},costByCategory});
}
export async function readHistory(db: Db): Promise<CloudReads["history"]> {
  const rows=await db.all<{closeJson:string}>(sql`SELECT ${closeJson} AS closeJson FROM month_closes c ORDER BY c.month DESC`);
  return rows.map(row=>{
    const {warning: _warning,...close}=closeRecord(JSON.parse(row.closeJson) as RawClose);
    void _warning;
    return close;
  });
}
export async function readSheetDates(db: Db, month: string): Promise<CloudReads["sheet-dates"]> {
  if (!isValidMonthStr(month)) throw new ApiError(400,"invalidQuery");
  const rows = await db.all<{date:string}>(sql`SELECT date FROM daily_sheets WHERE date BETWEEN ${`${month}-01`} AND ${`${month}-31`} ORDER BY date`);
  return {month,dates:rows.map(r=>r.date)};
}
