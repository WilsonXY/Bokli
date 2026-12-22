import { createPath, useBlocker } from "react-router";

interface LeaveAttempt {
  triggerEl: HTMLElement | null;
  isMonthSwitch: boolean;
}

interface UnsavedGuard {
  isSamePage?: (targetHref: string) => boolean;
  isDirty: () => boolean;
  onLeaveAttempt: (attempt: LeaveAttempt) => void;
}

let lastPressed: LeaveAttempt = { triggerEl: null, isMonthSwitch: false };

export function rememberPressed(triggerEl: HTMLElement | null, isMonthSwitch = false) {
  lastPressed = { triggerEl, isMonthSwitch };
}

export function useUnsavedGuard({ isSamePage, isDirty, onLeaveAttempt }: UnsavedGuard) {
  const blocker = useBlocker(({ nextLocation, historyAction }) => {
    const isBackOrForward = historyAction === "POP";
    if (!isBackOrForward && isSamePage?.(createPath(nextLocation))) return true;
    if (!isDirty()) return false;
    onLeaveAttempt(isBackOrForward ? { triggerEl: null, isMonthSwitch: false } : lastPressed);
    return true;
  });
  return { leave: () => blocker.proceed?.() };
}
