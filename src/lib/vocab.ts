export const COST_CATEGORIES = [
  "restock",
  "gas",
  "transport",
  "wages-daily",
  "maintenance",
  "other",
] as const;

export type CostCategory = (typeof COST_CATEGORIES)[number];

export const OPERATING_EXPENSE_TYPES = [
  "rental",
  "utilities",
  "wages",
  "other",
] as const;

export type OperatingExpenseType = (typeof OPERATING_EXPENSE_TYPES)[number];

export function isValidCostCategory(category: unknown): category is CostCategory {
  return (
    typeof category === "string" &&
    COST_CATEGORIES.includes(category as CostCategory)
  );
}

export function isOtherNoteMissing(category: unknown, note: unknown): boolean {
  return category === "other" && !(typeof note === "string" && note.trim());
}
