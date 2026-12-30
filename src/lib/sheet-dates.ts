import { useEffect, useSyncExternalStore } from "react";
import { cloudRead } from "./cloud-client";
import type { BusinessDate, BusinessMonth } from "./datetime";

// For this page load: month (YYYY-MM) -> dates with a saved Daily Sheet. A
// failed read leaves the month unknown (the calendar shows no dots) and is
// tried again the next time that month is shown.
const known = new Map<BusinessMonth, ReadonlySet<BusinessDate>>();
const pending = new Map<BusinessMonth, Promise<void>>(); // a refresh replaces the entry: older replies are dropped
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function loadSheetDates(month: BusinessMonth): Promise<void> {
  if (known.has(month)) return Promise.resolve();
  const inFlight = pending.get(month);
  if (inFlight) return inFlight;
  const read: Promise<void> = cloudRead("sheet-dates", `?month=${month}`)
    .then((reply) => {
      if (pending.get(month) === read) known.set(month, new Set(reply.dates));
    })
    .catch((err) => console.error("Failed to load the calendar's saved days:", err))
    .finally(() => {
      if (pending.get(month) === read) pending.delete(month);
      notify();
    });
  pending.set(month, read);
  return read;
}

export function refreshSheetDates(month: BusinessMonth): Promise<void> {
  known.delete(month);
  pending.delete(month);
  notify();
  return loadSheetDates(month);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useSheetDates(month: BusinessMonth, active: boolean): ReadonlySet<BusinessDate> | undefined {
  useEffect(() => {
    if (active) void loadSheetDates(month);
  }, [month, active]);
  const snapshot = () => known.get(month);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
