import { toSen, type Sen } from "./money";

export interface GroupableCostLine {
  category: string;
  note?: unknown;
  amountSen: Sen | bigint;
  paidFromCash?: boolean;
}

export interface CostLineGroup<T extends GroupableCostLine> {
  category: T["category"];
  note: string | null;
  amountSen: Sen;
  paidFromCash: boolean;
  members: T[];
  indexes: number[];
}

export class CostLineAmountOverflowError extends RangeError {
  constructor(public readonly index: number, message: string) {
    super(message);
    this.name = "CostLineAmountOverflowError";
  }
}

export function normalizeCostLineNote(note: unknown): string | null {
  if (typeof note !== "string") return null;
  return note.trim() || null;
}

export function costLineIdentityKey(line: Omit<GroupableCostLine, "amountSen">): string {
  return `${line.category}\u0000${line.paidFromCash ? "cash" : ""}\u0000${normalizeCostLineNote(line.note) ?? ""}`;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function toSafeSen(amount: number | bigint, index: number): bigint {
  const value =
    typeof amount === "bigint"
      ? amount
      : Number.isSafeInteger(amount)
        ? BigInt(amount)
        : null;
  if (value === null || value < 0n || value > MAX_SAFE) {
    throw new CostLineAmountOverflowError(
      index,
      `Cost Line amount at index ${index} is not a safe non-negative integer (sen): ${String(amount)}`,
    );
  }
  return value;
}

export function groupCostLines<T extends GroupableCostLine>(
  lines: readonly T[],
): CostLineGroup<T>[] {
  const groups: CostLineGroup<T>[] = [];
  const totals: bigint[] = [];
  const byKey = new Map<string, number>();

  lines.forEach((line, index) => {
    const amount = toSafeSen(line.amountSen, index);
    const key = costLineIdentityKey(line);
    const groupIdx = byKey.get(key);

    if (groupIdx === undefined) {
      byKey.set(key, groups.length);
      totals.push(amount);
      groups.push({
        category: line.category,
        note: normalizeCostLineNote(line.note),
        amountSen: toSen(amount),
        paidFromCash: line.paidFromCash ?? false,
        members: [line],
        indexes: [index],
      });
      return;
    }

    const total = totals[groupIdx] + amount;
    if (total > MAX_SAFE) {
      throw new CostLineAmountOverflowError(
        index,
        `Merged Cost Line amount exceeds maximum safe amount (${Number.MAX_SAFE_INTEGER} sen), received: ${total.toString()}`,
      );
    }
    totals[groupIdx] = total;
    const group = groups[groupIdx];
    group.amountSen = toSen(total);
    group.members.push(line);
    group.indexes.push(index);
  });

  return groups;
}
