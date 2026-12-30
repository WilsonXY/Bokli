import type { MonthStatus, MonthTile } from "@/lib/cloud-contract";
import type { BusinessMonth } from "@/lib/datetime";
import { isValidMonthStr } from "@/lib/money";

export interface MonthOption {
  month: BusinessMonth;
  status: MonthStatus;
}

export interface ActiveMonthView {
  activeMonth: BusinessMonth;
  availableMonths: BusinessMonth[];
  monthOptions: MonthOption[];
}

export function resolveActiveMonthView(
  requestedMonth: string | undefined,
  rawTiles: MonthTile[],
  currentMonthInKL: BusinessMonth,
): ActiveMonthView {
  let activeMonth =
    requestedMonth && isValidMonthStr(requestedMonth)
      ? requestedMonth
      : rawTiles.find((t) => t.month <= currentMonthInKL)?.month ?? currentMonthInKL;

  if (activeMonth > currentMonthInKL) {
    activeMonth = currentMonthInKL;
  }

  const monthSet = new Set<BusinessMonth>([currentMonthInKL, activeMonth]);
  const tileStatusMap = new Map<BusinessMonth, MonthStatus>();
  for (const t of rawTiles) {
    if (t.month <= currentMonthInKL) {
      monthSet.add(t.month);
      tileStatusMap.set(t.month, t.status);
    }
  }
  const availableMonths = Array.from(monthSet).sort().reverse();
  const monthOptions = availableMonths.map((m) => ({
    month: m,
    status: tileStatusMap.get(m) ?? "open",
  }));

  return { activeMonth, availableMonths, monthOptions };
}
