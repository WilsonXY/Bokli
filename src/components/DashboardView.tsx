import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useI18n } from "@/lib/i18n";
import { amountSizeClass, type Sen } from "@/lib/money";
import type { MonthStatus } from "@/lib/cloud-contract";
import { MonthSelectorDropdown } from "@/components/MonthSelectorDropdown";
import {
  MoneyValue,
  formatCompactMyr,
  formatDisplayMyr,
} from "@/components/MoneyValue";
import {
  COST_CATEGORY_TOKENS,
  CashIcon,
  CostCategoryIcon,
  TngIcon,
  type CostCategoryKey,
} from "@/components/BokliIcons";
import { formatWeekday, type BusinessDate, type BusinessMonth } from "@/lib/datetime";

export interface SerializedMonthTile {
  month: BusinessMonth;
  revenueSen: Sen;
  dailyCostSen: Sen;
  grossSen: Sen;
  operatingSen: Sen;
  netSen: Sen;
  status: MonthStatus;
  balanced?: boolean;
}

export interface SerializedDailyTrendRow {
  date: BusinessDate;
  cashSen: Sen;
  tngSen: Sen;
  totalSen: Sen;
  costSen: Sen;
}

export type TrendMetric = "revenue" | "cost";

export function trendValueSen(row: SerializedDailyTrendRow, metric: TrendMetric): Sen {
  return metric === "revenue" ? row.totalSen : row.costSen;
}

function axisMaxFor(trend: SerializedDailyTrendRow[], metric: TrendMetric): Sen {
  const highestSen = Math.max(1000, ...trend.map((row) => trendValueSen(row, metric)));
  return Math.ceil((highestSen * 1.1) / 10000) * 10000 as Sen;
}

export interface SerializedCostByCategory {
  restock: Sen;
  gas: Sen;
  transport: Sen;
  "wages-daily": Sen;
  maintenance: Sen;
  other: Sen;
}

export interface RankedCostCategory {
  cat: CostCategoryKey;
  amountSen: Sen;
  pct: number;
  exactShare: number;
}

export function previousCalendarMonth(month: string): BusinessMonth | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const year = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  if (mo === 1) return `${year - 1}-12`;
  return `${year}-${String(mo - 1).padStart(2, "0")}` as BusinessMonth;
}

export function buildRankedCostCategories(
  costByCategory: SerializedCostByCategory | null
): RankedCostCategory[] {
  if (!costByCategory) return [];
  const entries = (Object.keys(COST_CATEGORY_TOKENS) as CostCategoryKey[])
    .map((cat) => ({ cat, amountSen: costByCategory[cat] ?? 0 }))
    .filter((e) => e.amountSen > 0);
  const totalSen = entries.reduce((acc, e) => acc + e.amountSen, 0);
  if (totalSen <= 0) return [];

  return entries
    .sort((a, b) => b.amountSen - a.amountSen)
    .map((e) => ({
      cat: e.cat,
      amountSen: e.amountSen,
      exactShare: e.amountSen / totalSen,
      pct: Math.round((e.amountSen / totalSen) * 100),
    }));
}

export interface CalendarBarSlot {
  day: number;
  date: BusinessDate;
  row: SerializedDailyTrendRow | null;
}

export function buildCalendarSlots(
  activeMonth: BusinessMonth,
  trend: SerializedDailyTrendRow[]
): CalendarBarSlot[] {
  if (trend.length === 0) return [];
  const [yStr, mStr] = activeMonth.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const daysInMonth =
    year && month ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 31;

  const byDay = new Map<number, SerializedDailyTrendRow>();
  for (const row of trend) {
    const dayNum = Number(row.date.slice(8, 10));
    if (!Number.isNaN(dayNum)) byDay.set(dayNum, row);
  }

  const days = Array.from(byDay.keys()).sort((a, b) => a - b);
  const minDay = days[0];
  const maxDay = days[days.length - 1];
  const startDay = Math.max(1, Math.min(minDay, daysInMonth - 6));
  const endDay = Math.min(daysInMonth, Math.max(maxDay, startDay + 6));

  const slots: CalendarBarSlot[] = [];
  for (let d = startDay; d <= endDay; d++) {
    const dayPad = String(d).padStart(2, "0");
    slots.push({
      day: d,
      date: `${activeMonth}-${dayPad}` as BusinessDate,
      row: byDay.get(d) ?? null,
    });
  }
  return slots;
}

export interface RevenueAllocation {
  isLoss: boolean;
  hasRevenue: boolean;
  revenueSen: Sen;
  dailyCostSen: Sen;
  operatingSen: Sen;
  coveredDailySen: Sen;
  coveredOpSen: Sen;
  totalOutflowSen: Sen;
  dailyOfRevPct: number | null;
  opOfRevPct: number | null;
  netOfRevPct: number | null;
  /** Bar widths summing to 100% on a single consistent scale.
   *  Profitable month: scaled against revenue (daily + op + net = 100%).
   *  Loss month: scaled against total outflow (coveredDaily + coveredOp + shortfall = 100%),
   *  with `revenueMarkPct` marking the exact 100%-revenue boundary. */
  dailyBarWidth: number;
  opBarWidth: number;
  netBarWidth: number;
  shortfallBarWidth: number;
  revenueMarkPct: number | null;
  shortfallSen: Sen;
}

export function computeRevenueAllocation(
  tile: SerializedMonthTile | null
): RevenueAllocation | null {
  if (!tile) return null;
  const rev = Math.max(0, tile.revenueSen) as Sen;
  const daily = Math.max(0, tile.dailyCostSen) as Sen;
  const op = Math.max(0, tile.operatingSen) as Sen;
  const totalOutflow = (daily + op) as Sen;
  if (rev <= 0 && totalOutflow <= 0) return null;

  const isLoss = tile.netSen < 0;
  const hasRevenue = rev > 0;
  const dailyOfRevPct = hasRevenue ? Math.round((daily / rev) * 100) : null;
  const opOfRevPct = hasRevenue ? Math.round((op / rev) * 100) : null;
  const netOfRevPct = hasRevenue ? Math.round((tile.netSen / rev) * 100) : null;

  if (isLoss) {
    const denom = totalOutflow > 0 ? totalOutflow : 1;
    const coveredDaily = Math.min(daily, rev) as Sen;
    const coveredOp = Math.max(0, Math.min(op, rev - coveredDaily)) as Sen;
    const dailyBarWidth = Number(((coveredDaily / denom) * 100).toFixed(1));
    const opBarWidth = Number(((coveredOp / denom) * 100).toFixed(1));
    const shortfallBarWidth = Number(Math.max(0, 100 - dailyBarWidth - opBarWidth).toFixed(1));
    const revenueMarkPct = hasRevenue ? Number(((rev / denom) * 100).toFixed(1)) : null;
    return {
      isLoss: true,
      hasRevenue,
      revenueSen: rev,
      dailyCostSen: daily,
      operatingSen: op,
      coveredDailySen: coveredDaily,
      coveredOpSen: coveredOp,
      totalOutflowSen: totalOutflow,
      dailyOfRevPct,
      opOfRevPct,
      netOfRevPct,
      dailyBarWidth,
      opBarWidth,
      netBarWidth: 0,
      shortfallBarWidth,
      revenueMarkPct,
      shortfallSen: Math.abs(tile.netSen) as Sen,
    };
  }

  const dailyBarWidth = hasRevenue ? Number(((daily / rev) * 100).toFixed(1)) : 0;
  const opBarWidth = hasRevenue ? Number(((op / rev) * 100).toFixed(1)) : 0;
  const netBarWidth = Number(Math.max(0, 100 - dailyBarWidth - opBarWidth).toFixed(1));

  return {
    isLoss: false,
    hasRevenue,
    revenueSen: rev,
    dailyCostSen: daily,
    operatingSen: op,
    coveredDailySen: daily,
    coveredOpSen: op,
    totalOutflowSen: totalOutflow,
    dailyOfRevPct,
    opOfRevPct,
    netOfRevPct,
    dailyBarWidth,
    opBarWidth,
    netBarWidth,
    shortfallBarWidth: 0,
    revenueMarkPct: null,
    shortfallSen: 0,
  };
}

function formatSignedPercent(pct: number): string {
  return pct < 0 ? `\u2212${Math.abs(pct)}%` : `${pct}%`;
}

interface DashboardViewProps {
  tiles: SerializedMonthTile[];
  activeMonth: BusinessMonth;
  activeTile: SerializedMonthTile | null;
  trend: SerializedDailyTrendRow[];
  split: {
    cashSen: Sen;
    tngSen: Sen;
    totalSen: Sen;
  } | null;
  costByCategory: SerializedCostByCategory | null;
}

export function DashboardView({
  tiles,
  activeMonth,
  activeTile,
  trend,
  split,
  costByCategory,
}: DashboardViewProps) {
  const navigate = useNavigate();
  const { t, lang } = useI18n();

  const [pinnedDate, setPinnedDate] = useState<string | null>(null);
  const [focusedDate, setFocusedDate] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [rovingDateState, setRovingDateState] = useState<string | null>(null);
  const [trendMetric, setTrendMetric] = useState<TrendMetric>("revenue");
  const chartPlotRef = useRef<HTMLDivElement | null>(null);
  const [plotWidth, setPlotWidth] = useState(0);
  const pressRef = useRef({ x: 0, y: 0, sliding: false });
  const suppressedHoverDateRef = useRef<string | null>(null);

  const trendDateSet = useMemo(() => new Set<string>(trend.map((r) => r.date)), [trend]);
  const validPinnedDate = pinnedDate && trendDateSet.has(pinnedDate) ? pinnedDate : null;
  const validFocusedDate = focusedDate && trendDateSet.has(focusedDate) ? focusedDate : null;
  const validHoveredDate = hoveredDate && trendDateSet.has(hoveredDate) ? hoveredDate : null;
  const activeDate = validPinnedDate ?? validFocusedDate ?? validHoveredDate;

  useEffect(() => {
    const el = chartPlotRef.current;
    if (!el) return;
    const measure = () => setPlotWidth(el.clientWidth);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [activeMonth, trendMetric, trend.length]);

  useEffect(() => {
    if (!validPinnedDate) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (chartPlotRef.current && !chartPlotRef.current.contains(event.target as Node)) {
        setPinnedDate(null);
        setFocusedDate(null);
        setHoveredDate(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [validPinnedDate]);

  useEffect(() => {
    if (!activeDate) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinnedDate(null);
        setFocusedDate(null);
        setHoveredDate(null);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [activeDate]);

  const categoryLabels = useMemo<Record<CostCategoryKey, string>>(
    () => ({
      restock: t.catRestock,
      gas: t.catGas,
      transport: t.catTransport,
      "wages-daily": t.catWagesDaily,
      maintenance: t.catMaintenance,
      other: t.catOther,
    }),
    [t]
  );

  const isProfitPositive = activeTile ? BigInt(activeTile.netSen) >= 0n : true;

  const netMarginPct =
    activeTile && activeTile.revenueSen > 0
      ? Math.round((activeTile.netSen / activeTile.revenueSen) * 1000) / 10
      : null;

  const previousTile = useMemo(() => {
    const prevKey = previousCalendarMonth(activeMonth);
    if (!prevKey) return null;
    return tiles.find((item) => item.month === prevKey) ?? null;
  }, [tiles, activeMonth]);

  const momDeltaSen =
    activeTile && previousTile
      ? BigInt(activeTile.netSen) - BigInt(previousTile.netSen)
      : null;

  const rankedCosts = useMemo(
    () => buildRankedCostCategories(costByCategory),
    [costByCategory]
  );

  const totalCostsSen = useMemo(
    () => rankedCosts.reduce<number>((acc, item) => acc + item.amountSen, 0) as Sen,
    [rankedCosts]
  );

  const insightSentence = useMemo(() => {
    if (!activeTile) return null;
    if (
      activeTile.revenueSen === 0 &&
      activeTile.dailyCostSen === 0 &&
      activeTile.operatingSen === 0
    ) {
      return t.insightEmpty;
    }
    if (activeTile.netSen < 0) {
      return t.insightLossCallout.replace(
        "{loss}",
        formatDisplayMyr(Math.abs(activeTile.netSen) as Sen)
      );
    }
    const topCost = rankedCosts[0];
    if (topCost && trend.length > 0) {
      return t.insightDaysAndTopCost
        .replace("{days}", String(trend.length))
        .replace("{category}", categoryLabels[topCost.cat])
        .replace("{pct}", String(topCost.pct));
    }
    if (trend.length > 0) {
      return t.insightDaysOnly.replace("{days}", String(trend.length));
    }
    return null;
  }, [activeTile, rankedCosts, trend.length, t, categoryLabels]);

  const allocation = useMemo(
    () => computeRevenueAllocation(activeTile),
    [activeTile]
  );

  const splitTotal = split?.totalSen ?? 0;
  const cashPct = splitTotal > 0 ? Math.round((split!.cashSen / splitTotal) * 100) : 0;
  const tngPct = splitTotal > 0 ? Math.max(0, 100 - cashPct) : 0;

  const calendarSlots = useMemo(
    () => buildCalendarSlots(activeMonth, trend),
    [activeMonth, trend]
  );

  const metricValues = useMemo(
    () => trend.map((row) => trendValueSen(row, trendMetric)),
    [trend, trendMetric]
  );

  const axisMaxSen = axisMaxFor(trend, trendMetric);
  const axisMidSen = Math.round(axisMaxSen / 2) as Sen;
  const otherTabAxisMaxSen = axisMaxFor(trend, trendMetric === "revenue" ? "cost" : "revenue");

  const dailyAvgSen =
    metricValues.length > 0
      ? (Math.round(metricValues.reduce<number>((a, b) => a + b, 0) / metricValues.length) as Sen)
      : 0;
  const peakRow = useMemo(() => {
    if (trend.length === 0) return null;
    return trend.reduce((best, curr) =>
      trendValueSen(curr, trendMetric) > trendValueSen(best, trendMetric) ? curr : best
    );
  }, [trend, trendMetric]);

  const activeRow = useMemo(() => {
    if (!activeDate) return null;
    return trend.find((r) => r.date === activeDate) ?? null;
  }, [trend, activeDate]);
  const activeSlotIdx = useMemo(() => {
    if (!activeRow) return -1;
    return calendarSlots.findIndex((s) => s.date === activeRow.date);
  }, [calendarSlots, activeRow]);
  const rovingDate =
    rovingDateState && trendDateSet.has(rovingDateState)
      ? rovingDateState
      : trend.length > 0
        ? trend[trend.length - 1].date
        : null;
  const hasUnrecordedDay = calendarSlots.some((slot) => slot.row === null);
  const hasZeroDay = metricValues.some((value) => value === 0);
  const hasZeroDayInAnyTab = trend.some((row) => row.totalSen === 0 || row.costSen === 0);

  const pickDayUnderFinger = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" || !event.isPrimary || event.buttons === 0) return;
    const press = pressRef.current;
    if (Math.abs(event.clientX - press.x) <= Math.abs(event.clientY - press.y) && !press.sliding) return;
    const dayAt = (target: Element | null) =>
      target?.closest<HTMLElement>("[data-chart-day]")?.dataset.chartDay;
    const date = dayAt(document.elementFromPoint(event.clientX, event.clientY));
    if (!date || (!press.sliding && date === dayAt(event.target as Element))) return;
    press.sliding = true;
    setRovingDateState(date);
    setPinnedDate(date);
  };

  const trendTabs: Array<{ metric: TrendMetric; label: string }> = [
    { metric: "revenue", label: t.dailyTrend },
    { metric: "cost", label: t.dailyCostTrend },
  ];
  const trendTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const headlineNetStr = activeTile ? formatDisplayMyr(BigInt(activeTile.netSen)) : "";
  const labelEveryRecordedDay = calendarSlots.length <= 12;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-bold text-ink-primary tracking-tight">
          {t.overviewTitle}
        </h1>

        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
          <MonthSelectorDropdown
            currentMonth={activeMonth}
            options={tiles.map((tile) => ({
              month: tile.month,
              status: tile.status,
            }))}
            onSelect={(month) => {
              void navigate(`/dashboard?month=${month}`);
            }}
          />

          <Link
            to="/"
            aria-label={t.recordTodaySheet}
            className="inline-flex items-center gap-1.5 min-h-tap h-12 lg:min-h-tap-compact lg:h-11 px-3 sm:px-4 rounded-xl bg-brand-cta hover:bg-brand-cta-hover text-brand-cta-ink text-sm font-semibold btn-tactile shadow-card whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas focus-visible:ring-brand-broccoli"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
            <span className="sm:hidden">{t.recordTodayShort}</span>
            <span className="hidden sm:inline">{t.recordTodaySheet}</span>
          </Link>
        </div>
      </div>

      <div className="flex flex-col gap-5">
        {activeTile && (
          <section
            aria-label={t.monthSummary}
            className="bg-surface border border-surface-border rounded-2xl shadow-card overflow-hidden grid grid-cols-1 md:grid-cols-12"
          >
            <div className="md:col-span-6 p-5 sm:p-6 flex flex-col justify-start gap-5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink-muted">
                    {t.netProfit}
                  </span>
                  {netMarginPct !== null && (
                    <span
                      className={`text-xs font-semibold px-2.5 py-0.5 rounded-full num-tabular ${
                        isProfitPositive
                          ? "bg-finance-profit-light text-finance-profit border border-finance-profit-border"
                          : "bg-finance-loss-light text-finance-loss border border-finance-loss-border"
                      }`}
                    >
                      {t.profitMargin} {formatSignedPercent(netMarginPct)}
                    </span>
                  )}
                </div>
                {momDeltaSen !== null && previousTile && (
                  <div className="mt-2">
                    <span
                      className={`text-xs font-semibold px-2.5 py-0.5 rounded-full num-tabular border ${
                        momDeltaSen >= 0n
                          ? "bg-surface-subtle text-brand-broccoli-dark border-surface-border"
                          : "bg-surface-subtle text-finance-loss border-surface-border"
                      }`}
                    >
                      {momDeltaSen >= 0n ? "↗" : "↘"}{" "}
                      <MoneyValue sen={momDeltaSen} showPlus />{" "}
                      <span className="text-ink-muted font-medium">
                        {t.vsPrevMonth} {previousTile.month}
                      </span>
                    </span>
                  </div>
                )}

                <div
                  className={`mt-2.5 ${amountSizeClass(
                    headlineNetStr,
                    "text-3xl",
                    "text-4xl"
                  )} sm:text-[42px] leading-none font-bold tracking-tight ${
                    isProfitPositive ? "text-finance-profit" : "text-finance-loss"
                  }`}
                >
                  <MoneyValue sen={BigInt(activeTile.netSen)} variant="hero" />
                </div>
              </div>

              {insightSentence && (
                <p className="text-[0.8125rem] sm:text-sm text-ink-secondary leading-relaxed pt-3 border-t border-surface-border/70">
                  {insightSentence}
                </p>
              )}
            </div>

            <div className="md:col-span-6 p-5 sm:p-6 border-t md:border-t-0 md:border-l border-surface-border bg-surface-subtle/35 flex flex-col justify-between gap-4">
              <div className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-ink-secondary">
                    <span className="w-2 h-2 rounded-full bg-ink-primary shrink-0" aria-hidden="true" />
                    <span>{t.totalRevenue}</span>
                  </span>
                  <MoneyValue
                    sen={BigInt(activeTile.revenueSen)}
                    className="font-bold text-ink-primary"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-ink-muted">
                    <span className="w-2 h-2 rounded-full bg-finance-cost shrink-0" aria-hidden="true" />
                    <span>{t.costsTitle}</span>
                  </span>
                  <span
                    className={`font-semibold num-tabular whitespace-nowrap ${
                      activeTile.dailyCostSen > 0 ? "text-finance-loss" : "text-ink-secondary"
                    }`}
                  >
                    {activeTile.dailyCostSen > 0 ? "\u2212" : ""}
                    <MoneyValue sen={BigInt(activeTile.dailyCostSen)} />
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 pt-2 border-t border-dashed border-surface-border">
                  <span className="font-semibold text-ink-secondary">
                    {t.monthGrossProfit}
                  </span>
                  <MoneyValue
                    sen={BigInt(activeTile.grossSen)}
                    className={`font-bold ${
                      activeTile.grossSen < 0 ? "text-finance-loss" : "text-ink-primary"
                    }`}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-ink-muted">
                    <span className="w-2 h-2 rounded-full bg-finance-opex shrink-0" aria-hidden="true" />
                    <span>{t.operatingExpenses}</span>
                  </span>
                  <span
                    className={`font-semibold num-tabular whitespace-nowrap ${
                      activeTile.operatingSen > 0 ? "text-finance-loss" : "text-ink-secondary"
                    }`}
                  >
                    {activeTile.operatingSen > 0 ? "\u2212" : ""}
                    <MoneyValue sen={BigInt(activeTile.operatingSen)} />
                  </span>
                </div>
              </div>

              {allocation && (
                <div className="space-y-2 pt-1">
                  {/* The hero line and the legend already state a shortfall; only a
                      month with no revenue needs this caption. */}
                  {allocation.isLoss && !allocation.hasRevenue && (
                    <div className="text-xs text-ink-muted num-tabular">
                      {t.shortfallZeroRevenueCaption
                        .replace("{outflow}", formatDisplayMyr(allocation.totalOutflowSen))
                        .replace("{revenue}", formatDisplayMyr(allocation.revenueSen))}
                    </div>
                  )}
                  {allocation.isLoss &&
                    allocation.revenueMarkPct !== null &&
                    allocation.revenueMarkPct > 0 &&
                    allocation.revenueMarkPct < 100 && (
                      <div className="relative h-4 text-[0.6875rem] font-semibold text-ink-secondary num-tabular">
                        <span
                          style={{
                            left: `${allocation.revenueMarkPct}%`,
                            transform:
                              allocation.revenueMarkPct > 72
                                ? "translateX(-100%)"
                                : allocation.revenueMarkPct < 24
                                  ? "translateX(0%)"
                                  : "translateX(-50%)",
                          }}
                          className="absolute bottom-0 whitespace-nowrap"
                        >
                          {t.revenueMarkLabel} <MoneyValue sen={allocation.revenueSen} />
                        </span>
                      </div>
                    )}
                  <div className="relative py-1">
                    <div
                      className={`w-full h-2.5 rounded-full bg-surface-hover overflow-hidden flex ${
                        allocation.isLoss ? "gap-0" : "gap-0.5"
                      }`}
                    >
                      {allocation.dailyBarWidth > 0 && (
                        <div
                          style={{ width: `${allocation.dailyBarWidth}%` }}
                          className="h-full bg-finance-cost transition-all duration-300"
                          title={
                            allocation.isLoss
                              ? `${
                                  allocation.coveredDailySen < allocation.dailyCostSen
                                    ? t.dailyCostsCoveredLabel
                                    : t.costsTitle
                                }: ${formatDisplayMyr(allocation.coveredDailySen)}`
                              : `${t.costsTitle}: ${allocation.dailyOfRevPct ?? 0}%`
                          }
                        />
                      )}
                      {allocation.opBarWidth > 0 && (
                        <div
                          style={{ width: `${allocation.opBarWidth}%` }}
                          className="h-full bg-finance-opex transition-all duration-300"
                          title={
                            allocation.isLoss
                              ? `${t.opexCoveredLabel}: ${formatDisplayMyr(allocation.coveredOpSen)}`
                              : `${t.operatingExpenses}: ${allocation.opOfRevPct ?? 0}%`
                          }
                        />
                      )}
                      {allocation.isLoss && allocation.shortfallBarWidth > 0 && (
                        <div
                          style={{ width: `${allocation.shortfallBarWidth}%` }}
                          className="h-full bg-finance-loss transition-all duration-300"
                          title={`${t.shortfallUncoveredLabel}: ${formatDisplayMyr(allocation.shortfallSen)}`}
                        />
                      )}
                      {!allocation.isLoss && allocation.netBarWidth > 0 && (
                        <div
                          style={{ width: `${allocation.netBarWidth}%` }}
                          className="h-full bg-finance-profit transition-all duration-300"
                          title={`${t.netProfit}: ${allocation.netOfRevPct ?? 0}%`}
                        />
                      )}
                    </div>
                    {allocation.isLoss && allocation.revenueMarkPct !== null && allocation.revenueMarkPct > 0 && allocation.revenueMarkPct < 100 && (
                      <span
                        aria-hidden="true"
                        style={{ left: `${allocation.revenueMarkPct}%` }}
                        className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-[2px] rounded-full bg-ink-primary -translate-x-1/2 ring-1 ring-surface"
                      />
                    )}
                  </div>
                  <div
                    className={`flex flex-wrap items-baseline gap-y-1 text-xs text-ink-muted num-tabular ${
                      allocation.isLoss ? "justify-start gap-x-4" : "justify-between gap-x-3"
                    }`}
                  >
                    {(!allocation.isLoss || allocation.coveredDailySen > 0) && (
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-finance-cost shrink-0" aria-hidden="true" />
                        {allocation.isLoss ? (
                          <span>
                            {allocation.coveredDailySen < allocation.dailyCostSen
                              ? t.dailyCostsCoveredLabel
                              : t.costsTitle}{" "}
                            <MoneyValue sen={allocation.coveredDailySen} />
                          </span>
                        ) : (
                          <span>
                            {t.costsTitle} {allocation.dailyOfRevPct ?? 0}%
                          </span>
                        )}
                      </span>
                    )}
                    {(!allocation.isLoss || allocation.coveredOpSen > 0) && (
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-finance-opex shrink-0" aria-hidden="true" />
                        {allocation.isLoss ? (
                          <span>
                            {t.opexCoveredLabel} <MoneyValue sen={allocation.coveredOpSen} />
                          </span>
                        ) : (
                          <span>
                            {t.operatingExpenses} {allocation.opOfRevPct ?? 0}%
                          </span>
                        )}
                      </span>
                    )}
                    {allocation.isLoss ? (
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-finance-loss font-semibold">
                        <span className="w-1.5 h-1.5 rounded-full bg-finance-loss shrink-0" aria-hidden="true" />
                        <span>
                          {t.shortfallUncoveredLabel} <MoneyValue sen={allocation.shortfallSen} />
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-finance-profit font-semibold">
                        <span className="w-1.5 h-1.5 rounded-full bg-finance-profit shrink-0" aria-hidden="true" />
                        <span>
                          {t.netProfit} {allocation.netOfRevPct ?? 0}%
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Consistent DOM & visual order across all viewports (matches DashboardSkeleton and linear keyboard focus) */}
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <section className="lg:col-span-7 bg-surface border border-surface-border rounded-2xl shadow-card flex flex-col">
              <h2 className="sr-only">
                {trendMetric === "revenue" ? t.dailyTrend : t.dailyCostTrend}
              </h2>

              <div
                role="tablist"
                aria-label={t.chartMetricTabsLabel}
                className="bg-surface-subtle dark:bg-surface-canvas border-b border-surface-border rounded-t-2xl px-3 pt-2 flex items-end gap-2"
              >
                {trendTabs.map((tab, idx) => {
                  const active = trendMetric === tab.metric;
                  const isRevTab = tab.metric === "revenue";
                  return (
                    <button
                      key={tab.metric}
                      ref={(el) => {
                        trendTabRefs.current[idx] = el;
                      }}
                      id={`daily-trend-tab-${tab.metric}`}
                      role="tab"
                      type="button"
                      aria-selected={active}
                      aria-controls="daily-trend-panel"
                      tabIndex={active ? 0 : -1}
                      onClick={() => setTrendMetric(tab.metric)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                          e.preventDefault();
                          const nextIdx = (idx + 1) % trendTabs.length;
                          setTrendMetric(trendTabs[nextIdx].metric);
                          trendTabRefs.current[nextIdx]?.focus();
                        }
                      }}
                      className={`relative min-h-tap lg:min-h-tap-compact px-3 sm:px-4 rounded-t-xl -mb-px border text-[0.8125rem] sm:text-sm font-semibold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 sm:gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-broccoli ${
                        active
                          ? "z-10 bg-surface text-ink-primary border-surface-border border-b-surface"
                          : "text-ink-muted hover:text-ink-primary hover:bg-surface/65 border-transparent"
                      }`}
                    >
                      {active && (
                        <>
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 10 10"
                            className="absolute bottom-0 -left-[9px] w-[10px] h-[10px] pointer-events-none"
                          >
                            <path d="M 10 0 L 10 10 L 0 10 A 9.5 9.5 0 0 0 9.5 0 Z" fill="rgb(var(--surface-default))" />
                            <path d="M 0 9.5 A 9.5 9.5 0 0 0 9.5 0" fill="none" stroke="rgb(var(--surface-border))" strokeWidth="1" />
                          </svg>
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 10 10"
                            className="absolute bottom-0 -right-[9px] w-[10px] h-[10px] pointer-events-none"
                          >
                            <path d="M 0 0 L 0 10 L 10 10 A 9.5 9.5 0 0 1 0.5 0 Z" fill="rgb(var(--surface-default))" />
                            <path d="M 10 9.5 A 9.5 9.5 0 0 1 0.5 0" fill="none" stroke="rgb(var(--surface-border))" strokeWidth="1" />
                          </svg>
                        </>
                      )}
                      <span
                        aria-hidden="true"
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isRevTab ? "bg-finance-profit" : "bg-finance-cost"
                        } ${active ? "opacity-100" : "opacity-55"}`}
                      />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <div
                id="daily-trend-panel"
                role="tabpanel"
                aria-labelledby={`daily-trend-tab-${trendMetric}`}
                className="p-5 sm:p-6 flex-1 flex flex-col gap-3"
              >
              {trend.length === 0 ? (
                <div className="py-10 text-center text-sm text-ink-muted">
                  {t.noDailyEntries}
                </div>
              ) : (
                <div key={trendMetric} className="pt-[52px] sm:pt-12 flex-1 flex flex-col justify-between gap-3">
                  {/* Screen-reader live readout only when a bar is explicitly pinned or keyboard-focused (never noisy passive hover) */}
                  <div className="sr-only" aria-live="polite" aria-atomic="true">
                    {(validPinnedDate ?? validFocusedDate) && activeRow
                      ? `${activeRow.date} ${formatWeekday(activeRow.date, lang)} ${
                          trendMetric === "revenue" ? t.sheetRevCol : t.sheetCostCol
                        } ${formatDisplayMyr(trendMetric === "revenue" ? activeRow.totalSen : activeRow.costSen)}`
                      : ""}
                  </div>

                  <div className="flex-1 grid grid-cols-[auto_1fr] gap-x-2.5">
                    <div
                      aria-hidden="true"
                      className="h-[188px] lg:h-[244px] flex flex-col justify-between items-end text-[0.6875rem] font-medium text-ink-muted num-tabular leading-none shrink-0 select-none"
                    >
                      <span className="-mt-1 flex flex-col items-end">
                        {formatCompactMyr(axisMaxSen)}
                        <span className="invisible h-0">{formatCompactMyr(otherTabAxisMaxSen)}</span>
                        <span className="invisible h-0">{formatCompactMyr(otherTabAxisMaxSen / 2 as Sen)}</span>
                      </span>
                      <span>{formatCompactMyr(axisMidSen)}</span>
                      <span className="-mb-1">RM 0</span>
                    </div>

                    <div
                      className="relative min-w-0"
                      onPointerLeave={(e) => {
                        if (e.pointerType === "mouse") {
                          setHoveredDate(null);
                          suppressedHoverDateRef.current = null;
                        }
                      }}
                    >
                      {activeRow && activeSlotIdx >= 0 && (() => {
                        const width = plotWidth > 0 ? plotWidth : 280;
                        const barCenter = ((activeSlotIdx + 0.5) * width) / calendarSlots.length;
                        const popW = Math.min(width, width < 320 ? 156 : 168);
                        const popLeft = Math.round(Math.max(0, Math.min(width - popW, barCenter - popW / 2)));
                        const caretLeft = Math.round(Math.max(12, Math.min(popW - 12, barCenter - popLeft)));
                        const activeVal = trendValueSen(activeRow, trendMetric);

                        return (
                          <div
                            data-testid="chart-day-popover"
                            aria-hidden="true"
                            style={{ left: `${popLeft}px`, width: `${popW}px`, bottom: "calc(100% + 4px)" }}
                            onPointerEnter={(e) => {
                              if (e.pointerType === "mouse") {
                                setHoveredDate(activeRow.date);
                              }
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPinnedDate(null);
                              setFocusedDate(null);
                              setHoveredDate(null);
                            }}
                            className="pointer-events-auto absolute z-30 rounded-xl bg-surface border border-surface-border-strong/60 shadow-popover px-2.5 py-1 text-left transition-opacity duration-150 cursor-pointer"
                          >
                            <span
                              aria-hidden="true"
                              className="absolute -bottom-1 inset-x-0 h-1"
                            />
                            <span
                              aria-hidden="true"
                              style={{ left: `${caretLeft}px` }}
                              className="pointer-events-none absolute -bottom-[5px] -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-surface border-r border-b border-surface-border-strong/60"
                            />
                            <div className="flex items-center justify-between gap-1.5 text-[0.6875rem] font-semibold text-ink-muted leading-tight whitespace-nowrap">
                              <span className="num-tabular text-ink-secondary">{activeRow.date}</span>
                              <span>{formatWeekday(activeRow.date, lang)}</span>
                            </div>
                            <div
                              className={`text-sm font-bold num-tabular leading-snug whitespace-nowrap ${
                                trendMetric === "revenue" ? "text-ink-primary" : "text-finance-cost"
                              }`}
                            >
                              <MoneyValue sen={activeVal} />
                            </div>
                          </div>
                        );
                      })()}

                      <div
                        ref={chartPlotRef}
                        onPointerDown={(e) => {
                          if (e.isPrimary) pressRef.current = { x: e.clientX, y: e.clientY, sliding: false };
                        }}
                        onPointerMove={pickDayUnderFinger}
                        onPointerCancel={(e) => {
                          if (e.isPrimary && pressRef.current.sliding) setPinnedDate(null);
                        }}
                        onBlur={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setFocusedDate(null);
                            setPinnedDate(null);
                          }
                        }}
                        onClick={(e) => {
                          if (e.target === e.currentTarget) {
                            setPinnedDate(null);
                            setFocusedDate(null);
                            setHoveredDate(null);
                          }
                        }}
                        className="relative min-w-0 h-[188px] lg:h-[244px] flex items-end border-b border-surface-border touch-pan-y touch-pinch-zoom"
                      >
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 flex flex-col justify-between"
                        >
                          <div className="border-t border-dashed border-surface-border w-full" />
                          <div className="border-t border-dashed border-surface-border w-full" />
                          <div className="w-full" />
                        </div>

                        {calendarSlots.map((slot) => {
                          const val = slot.row ? trendValueSen(slot.row, trendMetric) : 0;
                          const heightPct =
                            slot.row && val > 0
                              ? Math.max(2, Math.round((val / axisMaxSen) * 1000) / 10)
                              : 0;
                          const isSelected = activeRow?.date === slot.date;
                          const hasAnySelection = activeRow !== null;
                          const barColor =
                            trendMetric === "revenue"
                              ? "var(--chart-revenue)"
                              : "var(--chart-cost)";

                          return (
                            <div
                              key={slot.date}
                              onPointerEnter={
                                slot.row === null
                                  ? (e) => {
                                      if (e.pointerType === "mouse") {
                                        setHoveredDate(null);
                                        suppressedHoverDateRef.current = null;
                                      }
                                    }
                                  : undefined
                              }
                              className="relative z-10 flex-1 h-full flex flex-col justify-end items-center min-w-0"
                            >
                              {slot.row ? (
                                <button
                                  type="button"
                                  data-chart-day={slot.date}
                                  tabIndex={slot.date === rovingDate ? 0 : -1}
                                  aria-pressed={validPinnedDate === slot.date}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (pressRef.current.sliding && e.detail > 0) return;
                                    setRovingDateState(slot.date);
                                    if (validPinnedDate === slot.date) {
                                      setPinnedDate(null);
                                      setFocusedDate(null);
                                      setHoveredDate(null);
                                      suppressedHoverDateRef.current = slot.date;
                                    } else {
                                      suppressedHoverDateRef.current = null;
                                      setPinnedDate(slot.date);
                                    }
                                  }}
                                  onPointerEnter={(e) => {
                                    if (
                                      e.pointerType === "mouse" &&
                                      suppressedHoverDateRef.current !== slot.date
                                    ) {
                                      setHoveredDate(slot.date);
                                    }
                                  }}
                                  onPointerLeave={(e) => {
                                    if (
                                      e.pointerType === "mouse" &&
                                      suppressedHoverDateRef.current === slot.date
                                    ) {
                                      suppressedHoverDateRef.current = null;
                                    }
                                  }}
                                  onFocus={(e) => {
                                    setRovingDateState(slot.date);
                                    if (e.currentTarget.matches(":focus-visible")) {
                                      setFocusedDate(slot.date);
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") {
                                      e.preventDefault();
                                      setPinnedDate(null);
                                      setFocusedDate(null);
                                      setHoveredDate(null);
                                      return;
                                    }
                                    const currentIdx = trend.findIndex((r) => r.date === slot.date);
                                    if (currentIdx === -1) return;
                                    let nextIdx = -1;
                                    if (e.key === "ArrowLeft") nextIdx = Math.max(0, currentIdx - 1);
                                    else if (e.key === "ArrowRight") nextIdx = Math.min(trend.length - 1, currentIdx + 1);
                                    else if (e.key === "Home") nextIdx = 0;
                                    else if (e.key === "End") nextIdx = trend.length - 1;
                                    if (nextIdx === -1 || nextIdx === currentIdx) return;
                                    e.preventDefault();
                                    const nextDate = trend[nextIdx].date;
                                    setRovingDateState(nextDate);
                                    setFocusedDate(nextDate);
                                    setPinnedDate(null);
                                    requestAnimationFrame(() => {
                                      const nextBtn = document.querySelector<HTMLButtonElement>(
                                        `button[data-chart-day="${nextDate}"]`
                                      );
                                      nextBtn?.focus();
                                    });
                                  }}
                                  aria-label={`${slot.date}: ${formatDisplayMyr(val)}`}
                                  aria-describedby="chart-kbd-hint"
                                  className="group w-full h-full flex items-end justify-center focus:outline-none rounded-t cursor-pointer"
                                >
                                  {val > 0 ? (
                                    <span
                                      className={`w-3/4 max-w-[30px] rounded-t-sm sm:rounded-t-md transition-opacity duration-150 group-focus-visible:opacity-100 group-focus-visible:ring-2 group-focus-visible:ring-brand-broccoli group-focus-visible:ring-offset-1 group-focus-visible:ring-offset-surface ${
                                        isSelected
                                          ? focusedDate === slot.date
                                            ? "opacity-100 shadow-sm"
                                            : "opacity-100 ring-2 ring-ink-primary/85 dark:ring-ink-primary/90 ring-offset-1 ring-offset-surface shadow-sm"
                                          : hasAnySelection
                                            ? "opacity-80 group-hover:opacity-100"
                                            : "opacity-90 group-hover:opacity-100"
                                      }`}
                                      style={{
                                        height: `${heightPct}%`,
                                        backgroundColor: barColor,
                                      }}
                                    />
                                  ) : (
                                    <span
                                      className={`w-3/4 max-w-[22px] h-[6px] rounded-full mb-[1px] border-[1.5px] bg-surface transition-opacity duration-150 group-focus-visible:ring-2 group-focus-visible:ring-brand-broccoli group-focus-visible:ring-offset-1 group-focus-visible:ring-offset-surface ${
                                        isSelected && focusedDate !== slot.date
                                          ? "opacity-100 ring-2 ring-ink-primary/85 dark:ring-ink-primary/90 ring-offset-1 ring-offset-surface"
                                          : "opacity-100"
                                      }`}
                                      style={{ borderColor: barColor }}
                                    />
                                  )}
                                </button>
                              ) : (
                                <span
                                  aria-hidden="true"
                                  className="w-1.5 h-1.5 rounded-full bg-ink-muted/70 mb-1"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex items-center pt-2 h-6 min-w-0">
                        {calendarSlots.map((slot, idx) => {
                          const lastIdx = calendarSlots.length - 1;
                          const step = Math.ceil(calendarSlots.length / 6);
                          const showTick = labelEveryRecordedDay
                            ? slot.row !== null || idx === 0 || idx === lastIdx
                            : idx === 0 ||
                              idx === lastIdx ||
                              (idx <= lastIdx - 3 && idx % step === 0);
                          const isSelected = activeRow?.date === slot.date;
                          return (
                            <span
                              key={`lbl-${slot.date}`}
                              className={`flex-1 min-w-0 flex justify-center text-[0.6875rem] num-tabular leading-none ${
                                isSelected
                                  ? "font-bold text-ink-primary"
                                  : "text-ink-muted"
                              }`}
                            >
                              {showTick ? slot.date.slice(8, 10) : ""}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    <p
                      id="chart-kbd-hint"
                      className={
                        focusedDate !== null
                          ? "col-start-2 pt-1.5 text-[0.6875rem] text-ink-muted text-right"
                          : "sr-only"
                      }
                    >
                      {t.chartKeyboardHint}
                    </p>

                    {(hasZeroDayInAnyTab || hasUnrecordedDay) && (
                      <div className="col-start-2 flex flex-wrap items-center justify-end gap-x-3.5 gap-y-1 pt-1.5 text-[0.6875rem] text-ink-muted">
                        {hasZeroDayInAnyTab && (
                          <span className={`inline-flex items-center gap-1.5 ${hasZeroDay ? "" : "invisible"}`}>
                            <span
                              aria-hidden="true"
                              className="inline-block w-3.5 h-[6px] rounded-full border-[1.5px] bg-surface"
                              style={{
                                borderColor:
                                  trendMetric === "revenue"
                                    ? "var(--chart-revenue)"
                                    : "var(--chart-cost)",
                              }}
                            />
                            <span>{t.chartKeyRecordedZero}</span>
                          </span>
                        )}
                        {hasUnrecordedDay && (
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="inline-block w-1.5 h-1.5 rounded-full bg-ink-muted/70"
                            />
                            <span>{t.chartKeyUnrecorded}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="pt-2.5 border-t border-surface-border/70 flex flex-col xl:flex-row xl:justify-between gap-x-4 gap-y-1 text-xs text-ink-muted num-tabular">
                    <span>
                      {t.dailyAverage}{lang === "zh" ? "：" : ": "}
                      <strong className="text-ink-primary font-semibold">
                        <MoneyValue sen={dailyAvgSen} />
                      </strong>
                    </span>
                    {peakRow && (
                      <span>
                        {t.peakDay}{lang === "zh" ? "：" : ": "}
                        <strong className="text-ink-primary font-semibold">
                          {peakRow.date.slice(5)} ·{" "}
                          <MoneyValue sen={trendValueSen(peakRow, trendMetric)} />
                        </strong>
                      </span>
                    )}
                  </div>
                </div>
              )}
              </div>
            </section>

            <div className="lg:col-span-5 flex flex-col gap-5">
              <section className="bg-surface border border-surface-border rounded-2xl p-5 sm:p-6 shadow-card space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-base font-bold text-ink-primary">
                    {t.revenueSplit}
                  </h2>
                  {split && splitTotal > 0 && (
                    <span className="text-xs text-ink-muted num-tabular">
                      {cashPct}% / {tngPct}%
                    </span>
                  )}
                </div>

                {!split || splitTotal === 0 ? (
                  <div className="py-4 text-center text-sm text-ink-muted">
                    {t.noRevenueData}
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    <div className="w-full h-2.5 bg-surface-subtle rounded-full overflow-hidden flex gap-0.5">
                      {cashPct > 0 && (
                        <div
                          style={{ width: `${cashPct}%` }}
                          className="bg-channel-cash h-full transition-all duration-300"
                          title={`${t.cashRevenue}: ${cashPct}%`}
                        />
                      )}
                      {tngPct > 0 && (
                        <div
                          style={{ width: `${tngPct}%` }}
                          className="bg-channel-tng h-full transition-all duration-300"
                          title={`${t.tngRevenue}: ${tngPct}%`}
                        />
                      )}
                    </div>

                    <div className="divide-y divide-surface-border">
                      <div className="flex items-center justify-between py-2.5 gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-8 h-8 rounded-lg bg-channel-cash-light text-channel-cash flex items-center justify-center shrink-0">
                            <CashIcon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-ink-primary truncate">
                              {t.cashRevenue}
                            </div>
                            <div className="text-xs text-ink-muted num-tabular">
                              {cashPct}%
                            </div>
                          </div>
                        </div>
                        <MoneyValue
                          sen={BigInt(split.cashSen)}
                          className="text-sm font-bold text-ink-primary shrink-0"
                        />
                      </div>

                      <div className="flex items-center justify-between pt-2.5 gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-8 h-8 rounded-lg bg-channel-tng-light text-channel-tng flex items-center justify-center shrink-0">
                            <TngIcon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-ink-primary truncate">
                              {t.tngRevenue}
                            </div>
                            <div className="text-xs text-ink-muted num-tabular">
                              {tngPct}%
                            </div>
                          </div>
                        </div>
                        <MoneyValue
                          sen={BigInt(split.tngSen)}
                          className="text-sm font-bold text-ink-primary shrink-0"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </section>

              <section className="flex-1 bg-surface border border-surface-border rounded-2xl p-5 sm:p-6 shadow-card space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-ink-primary">
                      {t.costDistribution}
                    </h2>
                    <p className="text-xs text-ink-muted mt-0.5">
                      {t.costDistributionSub}
                    </p>
                  </div>
                  {totalCostsSen > 0 && (
                    <MoneyValue
                      sen={totalCostsSen}
                      className="text-sm font-bold text-ink-secondary shrink-0"
                    />
                  )}
                </div>

                {rankedCosts.length === 0 ? (
                  <div className="py-5 text-center text-sm text-ink-muted">
                    {t.noCostData}
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {rankedCosts.map((entry) => {
                      const token = COST_CATEGORY_TOKENS[entry.cat];
                      return (
                        <div key={entry.cat} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <span className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                                style={{
                                  backgroundColor: token.softVar,
                                  color: token.colorVar,
                                }}
                              >
                                <CostCategoryIcon category={entry.cat} className="w-3.5 h-3.5" />
                              </span>
                              <span className="font-semibold text-ink-primary truncate">
                                {categoryLabels[entry.cat]}
                              </span>
                            </span>
                            <span className="flex items-center gap-2 shrink-0 num-tabular">
                              <MoneyValue
                                sen={entry.amountSen}
                                className="font-semibold text-ink-primary text-sm"
                              />
                              <span className="text-xs font-semibold text-ink-muted w-9 text-right">
                                {entry.pct}%
                              </span>
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-surface-subtle overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${Math.max(entry.pct, 2)}%`,
                                backgroundColor: token.colorVar,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>

          <section className="bg-surface border border-surface-border rounded-2xl shadow-card overflow-hidden">
            <div className="px-5 py-4 sm:px-6 border-b border-surface-border flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-ink-primary">
                {t.dailySheetsList}
              </h2>
              <span className="text-sm font-semibold text-ink-muted num-tabular">
                {trend.length} {t.daysUnit}
              </span>
            </div>

            {trend.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                {t.noDailyEntries}
              </div>
            ) : (
              <div>
                <div className="hidden sm:grid sm:grid-cols-12 px-6 py-2.5 text-xs font-semibold text-ink-muted bg-surface-subtle/50 border-b border-surface-border">
                  <span className="col-span-4">{t.dateCol}</span>
                  <span className="col-span-3 text-right">{t.sheetRevCol}</span>
                  <span className="col-span-2 text-right">{t.sheetCostCol}</span>
                  <span className="col-span-3 text-right">{t.sheetProfitCol}</span>
                </div>

                <div className="divide-y divide-surface-border">
                  {[...trend].reverse().map((row) => {
                    const grossSen = (row.totalSen - row.costSen) as Sen;
                    const weekday = formatWeekday(row.date, lang);
                    return (
                      <Link
                        key={row.date}
                        to={`/?date=${row.date}`}
                        className="group grid grid-cols-[auto_1fr] sm:grid-cols-12 gap-x-3 sm:gap-x-0 items-center px-5 sm:px-6 py-3.5 hover:bg-surface-subtle/55 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-broccoli"
                      >
                        <div className="sm:col-span-4 flex flex-col sm:flex-row sm:items-center sm:gap-2 min-w-0">
                          <span className="text-sm font-semibold text-ink-primary num-tabular group-hover:text-brand-broccoli transition-colors">
                            {row.date}
                          </span>
                          {weekday && (
                            <span className="text-xs text-ink-muted">
                              {weekday}
                            </span>
                          )}
                        </div>

                        <div className="hidden sm:block sm:col-span-3 text-right text-sm font-semibold text-ink-primary">
                          <span className="sr-only">{t.sheetRevCol}: </span>
                          <MoneyValue sen={row.totalSen} />
                        </div>
                        <div className="hidden sm:block sm:col-span-2 text-right text-sm font-medium text-ink-secondary">
                          <span className="sr-only">{t.sheetCostCol}: </span>
                          <MoneyValue sen={row.costSen} />
                        </div>
                        <div className="hidden sm:flex sm:col-span-3 items-center justify-end gap-2">
                          <span className="sr-only">{t.sheetProfitCol}: </span>
                          <MoneyValue
                            sen={grossSen}
                            className={`text-sm font-bold ${
                              grossSen >= 0 ? "text-finance-profit" : "text-finance-loss"
                            }`}
                          />
                          <svg className="w-4 h-4 text-ink-muted group-hover:text-brand-broccoli group-hover:translate-x-0.5 transition-all shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                          </svg>
                        </div>

                        <div className="sm:hidden flex items-center justify-end gap-2">
                          <div className="text-right">
                            <div className="text-sm font-bold text-ink-primary">
                              <span className="sr-only">{t.sheetRevCol}: </span>
                              <MoneyValue sen={row.totalSen} />
                            </div>
                            <div className="text-xs text-ink-muted">
                              {t.sheetProfitCol}{" "}
                              <MoneyValue
                                sen={grossSen}
                                className={`font-semibold ${
                                  grossSen >= 0 ? "text-finance-profit" : "text-finance-loss"
                                }`}
                              />
                            </div>
                          </div>
                          <svg className="w-4 h-4 text-ink-muted shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                          </svg>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
