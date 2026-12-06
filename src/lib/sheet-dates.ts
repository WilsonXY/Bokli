import { useEffect, useSyncExternalStore } from "react";
import { cloudRead } from "./cloud-client";

// For this page load: month (YYYY-MM) -> dates with a saved Daily Sheet. A
// failed read leaves the month unknown (the calendar shows no dots) and is
// tried again the next time that month is shown.
const known = new Map<string, ReadonlySet<string>>();
const pending = new Map<string, Promise<void>>();
const generation = new Map<string, number>(); // bumped by refresh: older replies are dropped
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function loadSheetDates(month: string): Promise<void> {
  if (known.has(month)) return Promise.resolve();
  const inFlight = pending.get(month);
  if (inFlight) return inFlight;
  const asked = generation.get(month) ?? 0;
  const read: Promise<void> = cloudRead("sheet-dates", `?month=${month}`)
    .then((reply) => {
      if ((generation.get(month) ?? 0) === asked) known.set(month, new Set(reply.dates));
    })
    .catch(() => {})
    .finally(() => {
      if (pending.get(month) === read) pending.delete(month);
      notify();
    });
  pending.set(month, read);
  return read;
}

/** After a save or delete of a Daily Sheet in `month`: forget it and read it again. */
export function refreshSheetDates(month: string): Promise<void> {
  generation.set(month, (generation.get(month) ?? 0) + 1);
  known.delete(month);
  pending.delete(month);
  notify();
  return loadSheetDates(month);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Dates in `month` with a saved Daily Sheet, or undefined while unknown. Reads only while `active`. */
export function useSheetDates(month: string, active: boolean): ReadonlySet<string> | undefined {
  useEffect(() => {
    if (active) void loadSheetDates(month);
  }, [month, active]);
  const snapshot = () => known.get(month);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
