import type { MonthStatus, MonthTile } from "@/lib/cloud-contract";
import { isValidMonthStr } from "@/lib/money";

export interface MonthOption {
  month: string;
  status: MonthStatus;
}

export interface ActiveMonthView {
  activeMonth: string;
  availableMonths: string[];
  monthOptions: MonthOption[];
}

export function resolveActiveMonthView(
  requestedMonth: string | undefined,
  rawTiles: MonthTile[],
  currentMonthInKL: string,
): ActiveMonthView {
  let activeMonth =
    requestedMonth && isValidMonthStr(requestedMonth)
      ? requestedMonth
      : rawTiles.find((t) => t.month <= currentMonthInKL)?.month ?? currentMonthInKL;

  if (activeMonth > currentMonthInKL) {
    activeMonth = currentMonthInKL;
  }

  const monthSet = new Set<string>([currentMonthInKL, activeMonth]);
  const tileStatusMap = new Map<string, MonthStatus>();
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
