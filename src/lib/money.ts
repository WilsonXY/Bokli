import type { BusinessDate, BusinessMonth } from "./datetime";

declare const unit: unique symbol;
export type Sen = (number & { readonly [unit]: "sen" }) | 0;

declare global {
  interface NumberConstructor {
    (value: bigint | Sen | null): Sen;
    (value?: unknown): number;
  }
}

const MAX_SEN = 9007199254740991n;

export class MoneyFormatError extends Error {
  constructor(input: string) {
    super(`Invalid MYR amount: "${input}"`);
    this.name = "MoneyFormatError";
  }
}

export class MoneyRangeError extends Error {
  constructor(sen: bigint) {
    super(`Amount out of range: ${sen} sen`);
    this.name = "MoneyRangeError";
  }
}

function assertRange(sen: bigint): bigint {
  if (sen > MAX_SEN || sen < -MAX_SEN) throw new MoneyRangeError(sen);
  return sen;
}

export function parseSen(input: string): bigint {
  const s = input.trim();
  if (s.length === 0) throw new MoneyFormatError(input);

  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new MoneyFormatError(input);

  const sign = m[1] === "-" ? -1n : 1n;
  const ringgit = BigInt(m[2]);
  const cents = m[3] ?? "";
  const sen = cents.padEnd(2, "0");

  return assertRange(sign * (ringgit * 100n + BigInt(sen)));
}

/**
 * Forgiving form-input variant of parseSen: blank input means 0 sen (an empty
 * money field reads as zero), and an unparseable non-empty string returns null
 * so callers can flag it instead of silently counting it as 0.
 */
export function tryParseSen(val: string): bigint | null {
  const s = val.trim();
  if (!s) return 0n;
  try {
    return parseSen(s);
  } catch {
    return null;
  }
}

export function formatMyr(sen: bigint): string {
  assertRange(sen);
  const sign = sen < 0n ? "-" : "";
  const abs = sen < 0n ? -sen : sen;
  const ringgit = abs / 100n;
  const cents = (abs % 100n).toString().padStart(2, "0");
  return `${sign}RM${ringgit}.${cents}`;
}

export function amountSizeClass(
  formatted: string,
  shrinkClass: string = "text-xs",
  baseClass: string = ""
): string {
  return formatted.length > 11 ? shrinkClass : baseClass;
}

export function sumSen(amounts: readonly bigint[]): bigint {
  let total = 0n;
  for (const a of amounts) total += a;
  return assertRange(total);
}

export function subSen(a: bigint, b: bigint): bigint {
  return assertRange(a - b);
}

export interface ProfitBreakdown {
  grossSen: bigint;
  netSen: bigint;
}

export function computeProfit(input: {
  revenueSen: bigint;
  dailyCostSen: bigint;
  operatingSen: bigint;
}): ProfitBreakdown {
  const grossSen = subSen(input.revenueSen, input.dailyCostSen);
  const netSen = subSen(grossSen, input.operatingSen);
  return { grossSen, netSen };
}

export interface ReconciliationResult {
  expectedSen: bigint;
  actualSen: bigint;
  differenceSen: bigint;
  balanced: boolean;
}

export function evaluateReconciliation(input: {
  expectedSen: bigint;
  cashOnHandSen: bigint;
  tngOnHandSen: bigint;
}): ReconciliationResult {
  const actualSen = sumSen([input.cashOnHandSen, input.tngOnHandSen]);
  const differenceSen = subSen(actualSen, input.expectedSen);
  return {
    expectedSen: input.expectedSen,
    actualSen,
    differenceSen,
    balanced: differenceSen === 0n,
  };
}

export function sanitizeMoneyInput(raw: string): string | null {
  let cleaned = raw.trim().replace(/^RM\s*/i, "").replace(/,/g, "").trim();
  if (cleaned === "") return "";
  if (/^\.\d{1,2}$/.test(cleaned)) {
    cleaned = `0${cleaned}`;
  }
  if (/^\d+(?:\.\d{0,2})?$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export function isValidDateStr(s: string): s is BusinessDate {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [, y, mo, d] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day >= 1 && day <= daysInMonth;
}

export function isValidMonthStr(s: string): s is BusinessMonth {
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}
