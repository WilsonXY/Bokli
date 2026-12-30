import type { CostCategory, OperatingExpenseType } from "./vocab";
import type * as Rows from "../db/schema";
import type { UserRole } from "../db/schema";
import type { Sen } from "./money";
import type { BusinessDate, BusinessMonth } from "./datetime";
import type { MonthOption } from "./months";

export type { UserRole } from "../db/schema";
type SenColumns<Row> = { [K in keyof Row]: K extends `${string}Sen` ? Sen | Extract<Row[K], null> : Row[K] };
export type DailySheet = SenColumns<Rows.DailySheet>;
export type CostLine = SenColumns<Rows.CostLine>;
export type OperatingExpense = SenColumns<Rows.OperatingExpense>;
export type MonthClose = SenColumns<Rows.MonthClose>;

export type MonthStatus = "open" | "closed" | "reopened";
export interface MonthTile {
  month: BusinessMonth; revenueSen: bigint; dailyCostSen: bigint; grossSen: bigint; operatingSen: bigint; netSen: bigint;
  status: MonthStatus; balanced?: boolean;
}
export interface DailyTrendRow { date: BusinessDate; cashSen: bigint; tngSen: bigint; totalSen: bigint; costSen: bigint }
export interface DashboardMonthData {
  tile: MonthTile; trend: DailyTrendRow[]; split: { cashSen: bigint; tngSen: bigint; totalSen: bigint };
  costByCategory: Record<CostCategory, bigint>;
}
export interface DailySheetWithCosts { sheet: DailySheet; costLines: CostLine[]; totalCostSen: bigint; totalRevenueSen: bigint; grossProfitSen: bigint }
export interface MonthPreview { month: BusinessMonth; revenueSen: bigint; dailyCostSen: bigint; grossSen: bigint; operatingSen: bigint; netSen: bigint }
export interface MonthCloseHistoryItem extends MonthClose { expectedSen: bigint; actualSen: bigint; differenceSen: bigint; balanced: boolean }
export interface MonthCloseWithReconciliation extends MonthCloseHistoryItem { warning?: string }
export type AddOperatingExpenseResult = OperatingExpense & { merged: boolean; alreadySaved: boolean };

export const CLOUD_API_PREFIX = "/api/cloud-v1";
export type Wire<T> = T extends bigint | Sen ? Sen : T extends readonly (infer U)[] ? Wire<U>[] : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
export interface CloudReads {
  identity: { id: number; role: UserRole };
  dashboard: Wire<DashboardMonthData> & { activeMonth: BusinessMonth; tiles: Wire<MonthTile>[] };
  sheets: { date: BusinessDate; todayKl: BusinessDate; isClosed: boolean; data: Wire<DailySheetWithCosts> | null };
  expenses: { activeMonth: BusinessMonth; availableMonths: BusinessMonth[]; monthOptions: MonthOption[]; expenses: OperatingExpense[]; summary: Wire<MonthPreview>; isClosed: boolean };
  close: { activeMonth: BusinessMonth; availableMonths: BusinessMonth[]; monthOptions: MonthOption[]; financials: Wire<MonthPreview>; closeRecord: Wire<MonthCloseWithReconciliation> | null; hasSheetsInMonth: boolean; userRole: UserRole };
  history: Wire<MonthCloseHistoryItem>[];
  "sheet-dates": { month: BusinessMonth; dates: BusinessDate[] };
}
export interface CloudFailure { code: string }
export type ApiErrorCode =
  | "closeChanged" | "expenseChanged" | "forbidden" | "futureDate" | "identityChanged" | "identityUnavailable" | "invalidAmount"
  | "invalidConfiguration" | "invalidIdentity" | "invalidQuery" | "invalidRecord" | "legacyReceiptUnscoped" | "maintenance"
  | "monthClosed" | "moneyRange" | "mutationNotSupported" | "notFound" | "operationConflict" | "otherNoteRequired"
  | "outcomeUnknown" | "readUnavailable" | "reopenReasonRequired" | "saveError" | "sheetChanged" | "unknownIdentity"
  | "varianceNoteRequired";
export type CloudMutation =
  | { method: "POST"; path: "/api/cloud-v1/sheets"; body: { date: BusinessDate; updatedAt: string | null; cashSen?: Sen; tngSen?: Sen; costLines: { amountSen: Sen; category: CostCategory; note?: string | null; paidFromCash?: boolean }[] }; result: Wire<DailySheetWithCosts> }
  | { method: "DELETE"; path: "/api/cloud-v1/sheets"; query: { date: BusinessDate; id: number; updatedAt: string }; result: { deleted: true; date: BusinessDate } }
  | { method: "POST"; path: "/api/cloud-v1/expenses"; body: { month: BusinessMonth; type: OperatingExpenseType; amountSen: Sen; note?: string | null }; result: { expense: AddOperatingExpenseResult; merged: boolean; alreadySaved: boolean } }
  | { method: "DELETE"; path: "/api/cloud-v1/expenses"; body: { expenses: { id: number; amountSen: Sen }[] }; result: { deleted: number } }
  | { method: "POST"; path: "/api/cloud-v1/close"; body: { month: BusinessMonth; cashOnHandSen: Sen; tngOnHandSen: Sen; note?: string | null; confirmEmpty?: boolean }; result: { close: MonthClose; balanced: boolean; differenceSen: Sen; expectedSen: Sen; actualSen: Sen; warning?: string } }
  | { method: "POST"; path: "/api/cloud-v1/close/reopen"; body: { month: BusinessMonth; reason: string }; result: { close: MonthClose; message: string } };
export interface CloudMutationHeaders {
  "X-Bokli-Actor-Id"?: string;
  "Idempotency-Key": string;
  "X-Bokli-Api-Generation": "cloud-v1";
}
export type CloudOperation = "sheet.save" | "sheet.delete" | "expense.add" | "expense.delete" | "month.close" | "month.reopen";
export const cloudOperations: Record<string,CloudOperation> = {
  "POST sheets":"sheet.save", "DELETE sheets":"sheet.delete", "POST expenses":"expense.add", "DELETE expenses":"expense.delete",
  "POST close":"month.close", "POST close/reopen":"month.reopen",
};
export type CloudOperationStatus<T = unknown> = {saved:false} | {saved:true;status:200|201;result:T};
