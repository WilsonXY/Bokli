import type { CostCategory } from "./vocab";
import type { CostLine, DailySheet, MonthClose, OperatingExpense, UserRole } from "../db/schema";
import type { MonthOption } from "./months";

export type MonthStatus = "open" | "closed" | "reopened";
/** One month's summary on the dashboard; a closed month shows its Month Close snapshot. */
export interface MonthTile {
  month: string; revenueSen: bigint; dailyCostSen: bigint; grossSen: bigint; operatingSen: bigint; netSen: bigint;
  status: MonthStatus; balanced?: boolean;
}
export interface DailyTrendRow { date: string; cashSen: bigint; tngSen: bigint; totalSen: bigint; costSen: bigint }
export interface DashboardMonthData {
  tile: MonthTile; trend: DailyTrendRow[]; split: { cashSen: bigint; tngSen: bigint; totalSen: bigint };
  costByCategory: Record<CostCategory, bigint>;
}
export interface DailySheetWithCosts { sheet: DailySheet; costLines: CostLine[]; totalCostSen: bigint; totalRevenueSen: bigint; grossProfitSen: bigint }
export interface MonthPreview { month: string; revenueSen: bigint; dailyCostSen: bigint; grossSen: bigint; operatingSen: bigint; netSen: bigint }
export interface MonthCloseHistoryItem extends MonthClose { expectedSen: bigint; actualSen: bigint; differenceSen: bigint; balanced: boolean }
export interface MonthCloseWithReconciliation extends MonthCloseHistoryItem { warning?: string }
export type AddOperatingExpenseResult = OperatingExpense & { merged: boolean; alreadySaved: boolean };

/** Cloud generations always use this path, including on rollback. Never fall back to /api/*. */
export const CLOUD_API_PREFIX = "/api/cloud-v1";
export type Wire<T> = T extends bigint ? number : T extends readonly (infer U)[] ? Wire<U>[] : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
export interface CloudReads {
  identity: { id: number; role: UserRole };
  dashboard: Wire<DashboardMonthData> & { activeMonth: string; tiles: Wire<MonthTile>[] };
  sheets: { date: string; todayKl: string; isClosed: boolean; data: Wire<DailySheetWithCosts> | null };
  expenses: { activeMonth: string; availableMonths: string[]; monthOptions: MonthOption[]; expenses: OperatingExpense[]; summary: Wire<MonthPreview>; isClosed: boolean };
  close: { activeMonth: string; availableMonths: string[]; monthOptions: MonthOption[]; financials: Wire<MonthPreview>; closeRecord: Wire<MonthCloseWithReconciliation> | null; hasSheetsInMonth: boolean; userRole: UserRole };
  history: Wire<MonthCloseHistoryItem>[];
  /** Dates (YYYY-MM-DD) in `month` that have a saved Daily Sheet. */
  "sheet-dates": { month: string; dates: string[] };
}
export interface CloudFailure { code: string }
/** Every error code the Worker can answer with. i18n.tsx must say how each one is shown. */
export type ApiErrorCode =
  | "closeChanged" | "forbidden" | "futureDate" | "identityChanged" | "identityUnavailable" | "invalidAmount"
  | "invalidConfiguration" | "invalidIdentity" | "invalidQuery" | "invalidRecord" | "legacyReceiptUnscoped" | "maintenance"
  | "monthClosed" | "moneyRange" | "mutationNotSupported" | "notFound" | "operationConflict" | "otherNoteRequired"
  | "outcomeUnknown" | "readUnavailable" | "reopenReasonRequired" | "saveError" | "sheetChanged" | "unknownIdentity"
  | "varianceNoteRequired";
/** Implemented cloud consumers. Persist operation ID/body before sending; never use laptop fallback. */
export type CloudMutation =
  | { method: "POST"; path: "/api/cloud-v1/sheets"; body: { date: string; cashSen?: number; tngSen?: number; costLines: { amountSen: number; category: string; note?: string | null }[] }; result: Wire<DailySheetWithCosts> }
  | { method: "DELETE"; path: "/api/cloud-v1/sheets"; query: { date: string; id: number; updatedAt: string }; result: { deleted: true; date: string } }
  | { method: "POST"; path: "/api/cloud-v1/expenses"; body: { month: string; type: string; amountSen: number; note?: string | null }; result: { expense: AddOperatingExpenseResult; merged: boolean; alreadySaved: boolean } }
  | { method: "DELETE"; path: "/api/cloud-v1/expenses"; body: { ids: number[] }; result: { deleted: number } }
  | { method: "POST"; path: "/api/cloud-v1/close"; body: { month: string; cashOnHandSen: number; tngOnHandSen: number; note?: string | null; confirmEmpty?: boolean }; result: { close: MonthClose; balanced: boolean; differenceSen: number; expectedSen: number; actualSen: number; warning?: string } }
  | { method: "POST"; path: "/api/cloud-v1/close/reopen"; body: { month: string; reason: string }; result: { close: MonthClose; message: string } };
export interface CloudMutationHeaders {
  /** Persist identity.id with the operation; the server compares the signed mapped caller. Required by the retry consumer. */
  "X-Bokli-Actor-Id"?: string;
  /** Same durable random key/body on retries; scoped to the signed mapped identity and operation. */
  "Idempotency-Key": string;
  /** Compatibility marker, never authentication; rollback rejects the namespace regardless of this header. */
  "X-Bokli-Api-Generation": "cloud-v1";
}
export type CloudOperation = "sheet.save" | "sheet.delete" | "expense.add" | "expense.delete" | "month.close" | "month.reopen";
/** `${method} ${page}` of each keyed write under the cloud API prefix. */
export const cloudOperations: Record<string,CloudOperation> = {
  "POST sheets":"sheet.save", "DELETE sheets":"sheet.delete", "POST expenses":"expense.add", "DELETE expenses":"expense.delete",
  "POST close":"month.close", "POST close/reopen":"month.reopen",
};
export type CloudOperationStatus<T = unknown> = {saved:false} | {saved:true;status:200|201;result:T};
