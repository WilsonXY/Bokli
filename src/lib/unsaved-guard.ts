import { useEffect, useRef } from "react";
import { createPath, useBlocker } from "react-router";

interface LeaveAttempt {
  triggerEl: HTMLElement | null;
  isMonthSwitch: boolean;
}

interface UnsavedGuard {
  isSamePage?: (targetHref: string) => boolean;
  isBusy: () => boolean;
  isDirty: boolean;
  onLeaveAttempt: (attempt: LeaveAttempt) => void;
}

const nothingPressed: LeaveAttempt = { triggerEl: null, isMonthSwitch: false };
let lastPressed = nothingPressed;

export function rememberPressed(triggerEl: HTMLElement | null, isMonthSwitch = false) {
  lastPressed = { triggerEl, isMonthSwitch };
}

export function useUnsavedGuard({ isSamePage, isBusy, isDirty, onLeaveAttempt }: UnsavedGuard) {
  const attemptToWarnAbout = useRef<LeaveAttempt | null>(null);
  const blocker = useBlocker(({ nextLocation, historyAction }) => {
    const isBackOrForward = historyAction === "POP";
    const attempt = isBackOrForward ? nothingPressed : lastPressed;
    lastPressed = nothingPressed;
    const isIgnored = isBusy() || (!isBackOrForward && isSamePage?.(createPath(nextLocation)) === true);
    attemptToWarnAbout.current = isIgnored ? null : attempt;
    return isIgnored || isDirty;
  });

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (attemptToWarnAbout.current) onLeaveAttempt(attemptToWarnAbout.current);
    else blocker.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker]);

  return { stay: () => blocker.reset?.(), leave: () => blocker.proceed?.() };
}
