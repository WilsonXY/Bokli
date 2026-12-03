"use client";

import React, { useEffect, useReducer, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { amountSizeClass, formatMyr, sanitizeMoneyInput, tryParseSen } from "@/lib/money";
import { save } from "@/lib/cloud-client";
import { useI18n, translateApiError, apiErrorPayloadFrom } from "@/lib/i18n";
import { CalendarPopover } from "@/components/CalendarPopover";
import type { CostCategory } from "@/lib/vocab";
import {
  consolidateCostLinesForSave,
  createNewCostLine,
  draftReducer,
  findMissingOtherNoteIndex,
  findZeroCostLineIndex,
  getCostLineKey,
  isDraftModified,
  loadKeepsDraft,
  mergeCostLines,
  newDraft,
  senToDecimalStr,
  toggleCostLineExpansion,
  type CostLineItem,
} from "@/components/daily-sheet-draft";
import type { CostLine } from "@/db/schema";

export interface DailySheetFormProps {
  /** Re-fetches the page data (the page is static, so router.refresh() would not). */
  onRefresh: () => void;
  date: string;
  initialCashSen: number;
  initialTngSen: number;
  initialCostLines: CostLineItem[];
  isClosed: boolean;
  todayKl: string;
  // The saved Daily Sheet for `date`, or null if none (gates the delete-sheet
  // button; the delete sends it so the server can refuse if it changed since)
  savedSheet?: { id: number; updatedAt: string } | null;
  initialCashInput?: string;
  initialTngInput?: string;
  initialNoteErrorIndex?: number | null;
  initialCostAmountErrorIndex?: number | null;
  initialErrorMessage?: string | null;
  initialExpandedIndex?: number | null;
}

// How long the save-success banner stays visible before it auto-dismisses.
const SUCCESS_BANNER_MS = 3500;

// The delete-sheet modal may only open while no other confirmation is open:
// the save and Cost Line delete confirmations render later at the same z-50,
// so they would sit visibly on top while the delete-sheet modal's inert/focus
// trap made the hidden delete the one a keyboard confirm acts on.
export function canOpenDeleteSheetModal(open: {
  showConfirmModal: boolean;
  pendingDeleteIndex: number | null;
}): boolean {
  return !open.showConfirmModal && open.pendingDeleteIndex === null;
}

export function DailySheetForm({
  onRefresh,
  date,
  initialCashSen,
  initialTngSen,
  initialCostLines,
  isClosed,
  todayKl,
  savedSheet: initialSavedSheet = null,
  initialCashInput,
  initialTngInput,
  initialNoteErrorIndex = null,
  initialCostAmountErrorIndex = null,
  initialErrorMessage = null,
  initialExpandedIndex,
}: DailySheetFormProps) {
  const router = useRouter();
  const refresh = onRefresh;
  const { t } = useI18n();
  const [, startTransition] = useTransition();

  const categories: Array<{
    key: CostLineItem["category"];
    label: string;
  }> = [
    { key: "restock", label: t.catRestock },
    { key: "gas", label: t.catGas },
    { key: "transport", label: t.catTransport },
    { key: "wages-daily", label: t.catWagesDaily },
    { key: "maintenance", label: t.catMaintenance },
    { key: "other", label: t.catOther },
  ];

  // Calendar popover toggle state & trigger ref
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const dateBtnRef = useRef<HTMLButtonElement>(null);

  // Revenue inputs state
  const initCashStr = initialCashInput !== undefined ? initialCashInput : senToDecimalStr(initialCashSen);
  const initTngStr = initialTngInput !== undefined ? initialTngInput : senToDecimalStr(initialTngSen);
  const [draft, dispatch] = useReducer(draftReducer, null, () =>
    newDraft(date, { cashInput: initCashStr, tngInput: initTngStr, costLines: mergeCostLines(initialCostLines) })
  );
  const { cashInput, tngInput, costLines, baseline } = draft;
  const isModified = isDraftModified(draft);


  // Feedback states
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [pendingDeleteIndex, setPendingDeleteIndex] = useState<number | null>(null);
  const [showDeleteSheetModal, setShowDeleteSheetModal] = useState(false);
  const [deletingSheet, setDeletingSheet] = useState(false);
  // The delete-sheet modal's own error, apart from the shared errorMessage: the
  // router.refresh() after a refused (409) delete takes the prop-sync full-reset
  // branch, which clears errorMessage, and the Operator would lose the only sign
  // that nothing was deleted. Cleared only when she reopens or retries.
  const [deleteSheetError, setDeleteSheetError] = useState<string | null>(null);
  const [savedSheet, setSavedSheet] = useState(initialSavedSheet);
  const savedSheetId = initialSavedSheet?.id ?? null;
  const savedSheetUpdatedAt = initialSavedSheet?.updatedAt ?? null;
  useEffect(() => {
    setSavedSheet(
      savedSheetId !== null && savedSheetUpdatedAt !== null
        ? { id: savedSheetId, updatedAt: savedSheetUpdatedAt }
        : null,
    );
    // Nothing left to delete (e.g. removed elsewhere): drop a stale modal
    if (savedSheetId === null) setShowDeleteSheetModal(false);
  }, [savedSheetId, savedSheetUpdatedAt]);
  const sheetExists = savedSheet !== null;
  const deleteSheetBtnRef = useRef<HTMLButtonElement>(null);
  const deleteSheetModalRef = useRef<HTMLDivElement>(null);

  // One in-flight mutation at a time: a save may not start while a delete is
  // pending (it would recreate the day being deleted), nor a delete during a
  // save. A ref, not state, so a second call in the same tick is also refused.
  const mutationInFlightRef = useRef<"save" | "delete" | null>(null);

  // The delete-sheet modal is truly modal: everything outside it is inert, Tab
  // and Shift+Tab cycle between its buttons, and focus returns to the
  // delete-sheet button when it closes.
  useEffect(() => {
    if (!showDeleteSheetModal) return;
    const modal = deleteSheetModalRef.current;
    if (!modal) return;

    // Inert every sibling on the path from the modal up to <body>: the form,
    // the sticky bar and the app's nav all leave the focus and click order.
    const inerted: HTMLElement[] = [];
    for (let node: HTMLElement | null = modal; node && node !== document.body; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement?.children ?? [])) {
        if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          inerted.push(sibling);
        }
      }
    }

    const focusableInModal = () =>
      Array.from(modal.querySelectorAll<HTMLElement>("button:not(:disabled)"));
    if (!modal.contains(document.activeElement)) focusableInModal()[0]?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const focusable = focusableInModal();
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const outside = !modal.contains(active);
      if (e.shiftKey && (active === first || outside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || outside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);

    const returnFocusTo = deleteSheetBtnRef.current;
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      for (const el of inerted) el.inert = false;
      returnFocusTo?.focus();
    };
  }, [showDeleteSheetModal]);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(() => {
    if (initialExpandedIndex !== undefined) {
      return initialExpandedIndex;
    }
    if (initialCostAmountErrorIndex !== null && initialCostAmountErrorIndex !== undefined) {
      return initialCostAmountErrorIndex;
    }
    if (initialNoteErrorIndex !== null && initialNoteErrorIndex !== undefined) {
      return initialNoteErrorIndex;
    }
    const merged = mergeCostLines(initialCostLines);
    const zeroIdx = merged.findIndex((l) => l.amountSen === 0);
    return zeroIdx !== -1 ? zeroIdx : (merged.length === 1 ? 0 : null);
  });

  // Close modals on Escape key
  useEffect(() => {
    if (!showConfirmModal && pendingDeleteIndex === null && !showDeleteSheetModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowConfirmModal(false);
        setPendingDeleteIndex(null);
        if (!deletingSheet) setShowDeleteSheetModal(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [showConfirmModal, pendingDeleteIndex, showDeleteSheetModal, deletingSheet]);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialErrorMessage);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // The success banner is owned by a single timer. Every show/dismiss cancels the
  // pending expiry first, so a timeout armed by an earlier save can never wipe a
  // banner raised by a later one (two saves inside SUCCESS_BANNER_MS).
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearSuccessTimer() {
    if (successTimerRef.current !== null) {
      clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
  }

  // Banner-only: deliberately touches no draft state, so dismissing it while a
  // save is in flight cannot disturb the operator's in-flight edits.
  function dismissSuccessMessage() {
    clearSuccessTimer();
    setSuccessMessage(null);
  }

  function showSuccessMessage(message: string) {
    clearSuccessTimer();
    setSuccessMessage(message);
    successTimerRef.current = setTimeout(() => {
      successTimerRef.current = null;
      setSuccessMessage(null);
    }, SUCCESS_BANNER_MS);
  }

  // Drop a pending expiry when the form unmounts
  useEffect(() => {
    return () => {
      if (successTimerRef.current !== null) {
        clearTimeout(successTimerRef.current);
      }
    };
  }, []);
  const [noteErrorIndex, setNoteErrorIndex] = useState<number | null>(initialNoteErrorIndex);
  const [costAmountErrorIndex, setCostAmountErrorIndex] = useState<number | null>(initialCostAmountErrorIndex);
  const noteErrorRef = useRef<HTMLInputElement | null>(null);
  const costAmountErrorRef = useRef<HTMLInputElement | null>(null);

  // Focus the offending note input when the save gate flags a missing note
  useEffect(() => {
    if (noteErrorIndex !== null) {
      noteErrorRef.current?.focus();
    }
  }, [noteErrorIndex]);

  // Focus the offending amount input when the save gate flags a zero cost line
  useEffect(() => {
    if (costAmountErrorIndex !== null) {
      costAmountErrorRef.current?.focus();
    }
  }, [costAmountErrorIndex]);
  const [saving, setSaving] = useState(false);

  // The prop-sync effect reads the draft through a ref, so it does not re-run
  // (and reset the form) on every keystroke.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  // The date this form shows now: a save or delete that returns after she moved
  // to another date shows no banner for it.
  const dateRef = useRef(date);

  // New page data (first load, refresh after a save, date change). A refresh may
  // not overwrite a draft she has touched; see draftReducer "loaded".
  useEffect(() => {
    const snapshot = {
      cashInput: initialCashInput !== undefined ? initialCashInput : senToDecimalStr(initialCashSen),
      tngInput: initialTngInput !== undefined ? initialTngInput : senToDecimalStr(initialTngSen),
      costLines: mergeCostLines(initialCostLines),
    };
    dateRef.current = date;
    if (!loadKeepsDraft(draftRef.current, date)) {
      const zeroIdx = snapshot.costLines.findIndex((l) => l.amountSen === 0);
      setExpandedIndex(zeroIdx !== -1 ? zeroIdx : (snapshot.costLines.length === 1 ? 0 : null));
      setErrorMessage(null);
    }
    dispatch({ type: "loaded", date, snapshot });
  }, [date, initialCashSen, initialTngSen, initialCashInput, initialTngInput, initialCostLines]);

  // Revert modifications back to baseline
  function handleRevert() {
    dispatch({ type: "reverted" });
    setErrorMessage(null);
    setNoteErrorIndex(null);
    setCostAmountErrorIndex(null);
  }

  const cashSen = tryParseSen(cashInput);
  const tngSen = tryParseSen(tngInput);
  const cashError = cashInput.trim() !== "" && cashSen === null;
  const tngError = tngInput.trim() !== "" && tngSen === null;
  const hasParseError = cashError || tngError;

  const totalRevenueSen =
    hasParseError || cashSen === null || tngSen === null
      ? null
      : cashSen + tngSen;

  const totalCostSen = costLines.reduce(
    (acc, line) => acc + BigInt(line.amountSen),
    0n,
  );
  const hasZeroCostLine = costLines.some((line) => line.amountSen <= 0);

  const grossProfitSen =
    totalRevenueSen !== null ? totalRevenueSen - totalCostSen : null;

  // Delete-sheet snapshot: the saved figures (baseline), i.e. what is destroyed
  const savedRevenueSen =
    (tryParseSen(baseline.cashInput) ?? 0n) + (tryParseSen(baseline.tngInput) ?? 0n);
  const savedCostSen = baseline.costLines.reduce(
    (acc, line) => acc + BigInt(line.amountSen),
    0n,
  );

  // Create and expand a new empty cost line with stable clientId
  function handleCreateNewCostLine() {
    if (isClosed) return;
    setNoteErrorIndex(null);
    setCostAmountErrorIndex(null);
    const result = createNewCostLine(costLines);
    dispatch({ type: "edited", field: "costLines", lines: result.lines });
    setExpandedIndex(result.expandedIndex);
  }

  // Update a specific cost line in place
  function handleUpdateCostLine(
    index: number,
    patch: Partial<CostLineItem>
  ) {
    if (
      (patch.note !== undefined && index === noteErrorIndex) ||
      (patch.category !== undefined && patch.category !== "other" && index === noteErrorIndex)
    ) {
      setNoteErrorIndex(null);
    }
    if (
      (patch.amountSen !== undefined || patch.amountInput !== undefined) &&
      index === costAmountErrorIndex
    ) {
      setCostAmountErrorIndex(null);
    }
    if (successMessage) dismissSuccessMessage();
    setExpandedIndex(index);
    dispatch({
      type: "edited",
      field: "costLines",
      lines: (prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    });
  }

  // Remove Cost Line
  function handleRemoveCostLine(index: number) {
    if (isClosed) return;
    setNoteErrorIndex(null);
    setCostAmountErrorIndex(null);
    dispatch({ type: "edited", field: "costLines", lines: (prev) => prev.filter((_, i) => i !== index) });
    setExpandedIndex((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      if (prev > index) return prev - 1;
      return prev;
    });
  }

  function handleToggleCostLine(index: number) {
    if (isClosed) return;
    // Expanding also consolidates rows, so it counts as touching the draft.
    const result = toggleCostLineExpansion(costLines, index, expandedIndex, {
      noteErrorIndex,
      costAmountErrorIndex,
    });
    dispatch({ type: "edited", field: "costLines", lines: result.lines });
    setExpandedIndex(result.expandedIndex);
    setNoteErrorIndex(result.noteErrorIndex);
    setCostAmountErrorIndex(result.costAmountErrorIndex);
  }



  // Save full sheet
  async function handleSave() {
    if (saving || mutationInFlightRef.current !== null) return;
    if (isClosed) return;
    if (hasParseError || cashSen === null || tngSen === null) {
      setErrorMessage(t.invalidAmount);
      return;
    }
    const { lines: consolidated, amountErrorIndex } = consolidateCostLinesForSave(costLines);
    dispatch({ type: "tidied", costLines: consolidated });

    if (amountErrorIndex !== null) {
      setExpandedIndex(amountErrorIndex);
      setCostAmountErrorIndex(amountErrorIndex);
      setNoteErrorIndex(null);
      setErrorMessage(null);
      requestAnimationFrame(() => costAmountErrorRef.current?.focus());
      return;
    }
    setCostAmountErrorIndex(null);

    const missingNoteIdx = findMissingOtherNoteIndex(consolidated);
    if (missingNoteIdx !== -1) {
      setExpandedIndex(missingNoteIdx);
      setNoteErrorIndex(missingNoteIdx);
      setErrorMessage(null);
      // Re-focus even if the same line was already flagged (effect won't refire)
      requestAnimationFrame(() => noteErrorRef.current?.focus());
      return;
    }
    setNoteErrorIndex(null);
    setErrorMessage(null);
    dismissSuccessMessage();

    // Open the touched-fields window for the duration of the flight: inputs are
    // disabled while saving, but a keystroke can still land in the same tick
    // (queued event, IME commit, paste), and none may be lost.
    dispatch({ type: "saveStarted" });
    mutationInFlightRef.current = "save";
    setSaving(true);
    const savedDate = date;

    try {
      const reply = await save("sheet.save", {
        date,
        cashSen: Number(cashSen),
        tngSen: Number(tngSen),
        costLines: consolidated
          .filter((l) => l.amountSen > 0)
          .map((l) => ({
            category: l.category,
            amountSen: l.amountSen,
            note: (l.note || "").trim() || undefined,
          })),
      });
      if (!reply.saved) {
        setErrorMessage(translateApiError(reply.error, t));
        return;
      }
      const data = reply.result;

      if (data.sheet && Array.isArray(data.costLines)) {
        const savedCostLines: CostLineItem[] = mergeCostLines(
          data.costLines.map((l: CostLine) => ({
            id: l.id,
            category: l.category as CostCategory,
            amountSen: Number(l.amountSen),
            note: l.note || undefined,
          }))
        );
        const savedCash = senToDecimalStr(Number(data.sheet.cashSen));
        const savedTng = senToDecimalStr(Number(data.sheet.tngSen));

        dispatch({
          type: "saved",
          date: savedDate,
          snapshot: { cashInput: savedCash, tngInput: savedTng, costLines: savedCostLines },
        });
      }

      // Moved to another date during the flight: that page has its own banner.
      if (dateRef.current === savedDate) {
        if (data.sheet) {
          setSavedSheet({ id: data.sheet.id, updatedAt: data.sheet.updatedAt });
        }
        showSuccessMessage(t.saveSuccess);
      }
      startTransition(() => {
        refresh();
      });
    } catch (err) { // save() never throws; this is a local failure after the reply
      setErrorMessage(translateApiError(apiErrorPayloadFrom(err), t));
    } finally {
      dispatch({ type: "saveEnded" });
      mutationInFlightRef.current = null;
      setSaving(false);
    }
  }

  // Delete the whole Daily Sheet for this date, then reset to a clean empty day
  async function handleDeleteSheet() {
    if (deletingSheet || isClosed || !savedSheet) return;
    if (mutationInFlightRef.current !== null) return;
    mutationInFlightRef.current = "delete";
    setDeletingSheet(true);
    setDeleteSheetError(null);
    dismissSuccessMessage();
    const savedDate = date;

    try {
      // The confirmed record's identity: the server refuses (409 sheetChanged)
      // if the stored sheet was changed or replaced since this snapshot loaded.
      const reply = await save("sheet.delete", {
        date,
        id: savedSheet.id,
        updatedAt: savedSheet.updatedAt,
      });
      if (!reply.saved) {
        // Failure keeps the modal open with the error shown, so she can retry or
        // cancel. On a conflict, reload so the modal shows the current figures.
        setDeleteSheetError(translateApiError(reply.error, t));
        if (reply.error.code === "sheetChanged") {
          startTransition(() => {
            refresh();
          });
        }
        return;
      }

      // Moved to another date during the flight: the form holds that date now.
      dispatch({ type: "deleted", date: savedDate });
      if (dateRef.current === savedDate) {
        setExpandedIndex(null);
        setNoteErrorIndex(null);
        setCostAmountErrorIndex(null);
        setSavedSheet(null);
        showSuccessMessage(t.deleteSheetSuccess);
      }
      setShowDeleteSheetModal(false);
      startTransition(() => {
        refresh();
      });
    } catch (err) { // save() never throws; this is a local failure after the reply
      setDeleteSheetError(translateApiError(apiErrorPayloadFrom(err), t));
    } finally {
      mutationInFlightRef.current = null;
      setDeletingSheet(false);
    }
  }

  // Navigation between dates
  function navigateDate(offsetDays: number) {
    const current = new Date(`${date}T00:00:00Z`);
    current.setUTCDate(current.getUTCDate() + offsetDays);
    const targetDate = current.toISOString().slice(0, 10);
    router.push(`/?date=${targetDate}`);
  }

  const isToday = date === todayKl;
  const canGoNext = date < todayKl;

  const getCategoryLabel = (key: string) => {
    const found = categories.find((c) => c.key === key);
    return found ? found.label : key;
  };

  return (
    <div className="space-y-4">
      {/* Date Bar with Calendar Toggle Popover & Lock Notice */}
      <div className="bg-white border border-surface-border rounded-xl p-3 shadow-xs flex flex-col gap-2.5">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => navigateDate(-1)}
            aria-label={t.prevDay}
            title={t.prevDay}
            className="w-11 h-11 shrink-0 rounded-lg border border-surface-border hover:bg-surface-subtle btn-wave text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors sm:w-auto sm:px-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60"
          >
            <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            <span className="hidden sm:inline whitespace-nowrap">{t.prevDay}</span>
          </button>

          {/* Toggleable Date Button with Calendar Popover */}
          <div className="relative min-w-0">
            <button
              ref={dateBtnRef}
              type="button"
              onClick={() => setIsCalendarOpen((prev) => !prev)}
              aria-expanded={isCalendarOpen}
              aria-haspopup="dialog"
              className="relative text-center group cursor-pointer px-2 py-1 rounded-lg hover:bg-surface-subtle transition-colors focus:outline-none max-w-full"
              title="点击打开/关闭日历 (Click to toggle calendar)"
            >
              <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                <span className="text-base font-bold text-ink-primary group-hover:text-brand-broccoli transition-colors">
                  {date}
                </span>
                {isToday && (
                  <span className="text-[13px] px-2 py-0.5 rounded bg-brand-broccoli-light font-semibold text-brand-broccoli">
                    {t.today}
                  </span>
                )}
              </div>
              <p className="text-[13px] text-ink-muted">
                {t.klTime}
              </p>
            </button>

            {/* Calendar Popover */}
            <CalendarPopover
              date={date}
              todayKl={todayKl}
              isOpen={isCalendarOpen}
              triggerRef={dateBtnRef}
              onClose={() => setIsCalendarOpen(false)}
              onSelectDate={(newDate) => {
                router.push(`/?date=${newDate}`);
              }}
            />
          </div>

          <button
            type="button"
            disabled={!canGoNext}
            onClick={() => navigateDate(1)}
            aria-label={t.nextDay}
            title={t.nextDay}
            className="w-11 h-11 shrink-0 rounded-lg border border-surface-border hover:bg-surface-subtle btn-wave text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-30 disabled:pointer-events-none sm:w-auto sm:px-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60"
          >
            <span className="hidden sm:inline whitespace-nowrap">{t.nextDay}</span>
            <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>

        {isClosed && (
          <div className="py-2 px-3 rounded-lg bg-status-closed-bg/60 border border-status-closed/20 flex items-center gap-2 text-sm font-medium text-status-closed">
            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
            <span>{t.monthLocked}</span>
          </div>
        )}
      </div>

      {/* Section 1: Revenue Entry */}
      <section aria-label="Revenue Entry" className="space-y-2">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-base font-bold text-ink-secondary uppercase tracking-wider">
            {t.revenueTitle}
          </h2>
          <span className="text-sm font-medium text-ink-muted">
            {t.totalRevenue}: <span className="font-semibold text-ink-primary">{totalRevenueSen !== null ? formatMyr(totalRevenueSen) : "—"}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Cash Revenue Card */}
          <div className="bg-white border border-surface-border rounded-xl p-3 shadow-xs focus-within:border-channel-cash transition-all">
            <div className="flex items-center gap-1.5 mb-1.5">
              <span className="w-2 h-2 rounded-full bg-channel-cash inline-block shrink-0" />
              <label
                htmlFor="cash-input"
                className="text-sm font-semibold text-ink-primary"
              >
                {t.cashRevenue}
              </label>
            </div>

            <div className="relative flex items-center">
              <span className="absolute left-2.5 text-sm font-bold text-channel-cash select-none">
                RM
              </span>
              <input
                id="cash-input"
                type="text"
                inputMode="decimal"
                disabled={isClosed || saving}
                value={cashInput}
                onChange={(e) => {
                  const sanitized = sanitizeMoneyInput(e.target.value);
                  if (sanitized !== null) {
                    dispatch({ type: "edited", field: "cash", value: sanitized });
                    if (errorMessage) setErrorMessage(null);
                    if (successMessage) dismissSuccessMessage();
                  }
                }}
                placeholder="0.00"
                className={`w-full h-12 pl-9 pr-2.5 rounded-lg bg-surface-canvas border ${
                  cashError ? "border-finance-loss" : "border-surface-border"
                } text-lg font-bold text-ink-primary focus:outline-none focus:bg-white ${
                  cashError
                    ? "focus:border-finance-loss focus-visible:ring-finance-loss/50"
                    : "focus:border-channel-cash focus-visible:ring-channel-cash/50"
                } focus-visible:ring-2 disabled:opacity-60 transition-colors`}
              />
            </div>
            {cashError && (
              <div className="mt-1.5 py-1.5 px-2.5 rounded-lg bg-finance-loss-light border border-finance-loss-border text-xs text-finance-loss font-medium flex items-center justify-between">
                <span>{t.invalidAmount}</span>
              </div>
            )}
          </div>

          {/* TnG Revenue Card */}
          <div className="bg-white border border-surface-border rounded-xl p-3 shadow-xs focus-within:border-channel-tng transition-all">
            <div className="flex items-center gap-1.5 mb-1.5">
              <span className="w-2 h-2 rounded-full bg-channel-tng inline-block shrink-0" />
              <label
                htmlFor="tng-input"
                className="text-sm font-semibold text-ink-primary"
              >
                {t.tngRevenue}
              </label>
            </div>

            <div className="relative flex items-center">
              <span className="absolute left-2.5 text-sm font-bold text-channel-tng select-none">
                RM
              </span>
              <input
                id="tng-input"
                type="text"
                inputMode="decimal"
                disabled={isClosed || saving}
                value={tngInput}
                onChange={(e) => {
                  const sanitized = sanitizeMoneyInput(e.target.value);
                  if (sanitized !== null) {
                    dispatch({ type: "edited", field: "tng", value: sanitized });
                    if (errorMessage) setErrorMessage(null);
                    if (successMessage) dismissSuccessMessage();
                  }
                }}
                placeholder="0.00"
                className={`w-full h-12 pl-9 pr-2.5 rounded-lg bg-surface-canvas border ${
                  tngError ? "border-finance-loss" : "border-surface-border"
                } text-lg font-bold text-ink-primary focus:outline-none focus:bg-white ${
                  tngError
                    ? "focus:border-finance-loss focus-visible:ring-finance-loss/50"
                    : "focus:border-channel-tng focus-visible:ring-channel-tng/50"
                } focus-visible:ring-2 disabled:opacity-60 transition-colors`}
              />
            </div>
            {tngError && (
              <div className="mt-1.5 py-1.5 px-2.5 rounded-lg bg-finance-loss-light border border-finance-loss-border text-xs text-finance-loss font-medium flex items-center justify-between">
                <span>{t.invalidAmount}</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Section 2: Itemized Daily Costs */}
      <section aria-label="Daily Costs Entry" className="space-y-2.5">
        <div className="pt-2 pb-0.5" aria-hidden="true">
          <hr className="border-t border-surface-border" />
        </div>
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-base font-bold text-ink-secondary uppercase tracking-wider">
            {t.costsTitle}
          </h2>
          <span className="sr-only">{t.costCategory}</span>
          <span className="text-sm font-medium text-ink-muted">
            {t.totalCosts}: <span className="font-semibold text-ink-primary">{formatMyr(totalCostSen)}</span>
          </span>
        </div>

        {/* Dynamic Cost Lines (Each line has its own summary + form) */}
        {costLines.length > 0 && (
          <div className="space-y-2">
            {costLines.map((line, idx) => {
              const isExpanded = expandedIndex === idx;
              return (
                <div
                  key={getCostLineKey(line, idx)}
                  className={`bg-white border rounded-xl shadow-xs transition-all overflow-hidden ${
                        isExpanded
                          ? "border-brand-broccoli ring-2 ring-brand-broccoli/20"
                          : "border-surface-border hover:border-slate-300"
                      }`}
                    >
                  {/* Summary Row */}
                      <div
                        onClick={() => {
                          if (isClosed) return;
                          handleToggleCostLine(idx);
                        }}
                        role="button"
                        tabIndex={isClosed ? -1 : 0}
                        aria-expanded={isExpanded}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            if (!isClosed) handleToggleCostLine(idx);
                          }
                        }}
                        className={`w-full px-4 py-3 flex items-center justify-between gap-2 select-none bg-white transition-colors ${
                          isClosed ? "cursor-default" : "cursor-pointer hover:bg-surface-subtle/50"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-5 h-5 flex items-center justify-center text-slate-400 shrink-0">
                            <svg
                              className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              viewBox="0 0 24 24"
                            >
                              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                            </svg>
                          </div>
                          <span className="text-xs font-semibold px-2 py-0.5 rounded bg-surface-subtle border border-surface-border text-ink-secondary whitespace-nowrap">
                            {getCategoryLabel(line.category)}
                          </span>
                          {line.note && (
                            <span className="text-sm text-ink-primary font-medium truncate">
                              {line.note}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          <span
                            className={`${amountSizeClass(
                              formatMyr(BigInt(line.amountSen)),
                              "text-xs",
                              "text-base"
                            )} font-bold text-slate-700 tabular-nums whitespace-nowrap`}
                          >
                            {formatMyr(BigInt(line.amountSen))}
                          </span>

                          {!isClosed && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPendingDeleteIndex(idx);
                              }}
                              aria-label={t.delete}
                              title={t.delete}
                              className="w-9 h-9 rounded-lg hover:bg-finance-loss-light text-ink-muted hover:text-finance-loss flex items-center justify-center text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60 cursor-pointer"
                            >
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                              </svg>
                            </button>
                          )}
                        </div>
                      </div>

                  {/* Expanded Form Body */}
                      {isExpanded && !isClosed && (
                        <div className="p-4 border-t border-surface-border bg-surface-canvas/30 space-y-3">
                          {/* Category Selection */}
                          <div>
                            <span className="block text-xs font-semibold text-ink-secondary mb-2">
                              {t.costCategory ?? t.selectCategory}
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {categories.map((cat) => {
                                const isSelected = line.category === cat.key;
                                return (
                                  <button
                                    key={cat.key}
                                    type="button"
                                    disabled={isClosed || saving}
                                    onClick={() => handleUpdateCostLine(idx, { category: cat.key })}
                                    className={`min-h-[44px] px-3.5 py-2 rounded-lg text-sm font-semibold border btn-wave transition-colors select-none flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 disabled:opacity-50 ${
                                      isSelected
                                        ? "bg-brand-broccoli text-white border-brand-broccoli shadow-xs"
                                        : "bg-surface-canvas border-surface-border text-ink-secondary hover:border-ink-muted hover:text-ink-primary"
                                    }`}
                                  >
                                    {cat.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Amount & Note Inputs */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-xs font-semibold text-ink-secondary mb-1">
                                {t.amount}
                              </label>
                              <div className="relative flex items-center">
                                <span className="absolute left-3 text-sm font-bold text-ink-muted select-none">
                                  RM
                                </span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  disabled={isClosed || saving}
                                  value={line.amountInput ?? (line.amountSen > 0 ? senToDecimalStr(line.amountSen) : "")}
                                  ref={idx === costAmountErrorIndex ? costAmountErrorRef : undefined}
                                  aria-invalid={idx === costAmountErrorIndex || undefined}
                                  aria-describedby={idx === costAmountErrorIndex ? `cost-amount-error-${idx}` : undefined}
                                  onChange={(e) => {
                                    const sanitized = sanitizeMoneyInput(e.target.value);
                                    if (sanitized !== null) {
                                      const sen = tryParseSen(sanitized);
                                      handleUpdateCostLine(idx, {
                                        amountInput: sanitized,
                                        amountSen: Number(sen ?? 0n),
                                      });
                                    }
                                  }}
                                  onFocus={() => setExpandedIndex(idx)}
                                  placeholder="0.00"
                                  className={`w-full h-11 pl-10 pr-2.5 rounded-lg bg-surface-canvas border text-base font-semibold text-ink-primary tabular-nums focus:outline-none focus:bg-white focus-visible:ring-2 transition-colors ${
                                    idx === costAmountErrorIndex
                                      ? "border-finance-loss focus:border-finance-loss focus-visible:ring-finance-loss/50"
                                      : "border-surface-border focus:border-ink-primary focus-visible:ring-brand-broccoli/50"
                                  }`}
                                />
                              </div>
                              {idx === costAmountErrorIndex && (
                                <div
                                  id={`cost-amount-error-${idx}`}
                                  role="alert"
                                  className="mt-1.5 py-1.5 px-2.5 rounded-lg bg-finance-loss-light border border-finance-loss-border text-sm text-finance-loss font-medium flex items-center justify-between"
                                >
                                  <span>{t.invalidAmount}</span>
                                </div>
                              )}
                            </div>

                            <div>
                              <label className="block text-xs font-semibold text-ink-secondary mb-1">
                                {t.note} {line.category === "other" && <span className="text-finance-loss">*</span>}
                              </label>
                              <input
                                type="text"
                                disabled={isClosed || saving}
                                value={line.note ?? ""}
                                ref={idx === noteErrorIndex ? noteErrorRef : undefined}
                                aria-invalid={idx === noteErrorIndex || undefined}
                                aria-describedby={idx === noteErrorIndex ? `other-note-error-${idx}` : undefined}
                                onChange={(e) => {
                                  handleUpdateCostLine(idx, { note: e.target.value });
                                }}
                                onFocus={() => setExpandedIndex(idx)}
                                placeholder={line.category === "other" ? t.noteRequired : t.noteOptional}
                                className={`w-full h-11 px-3 rounded-lg bg-surface-canvas border text-sm text-ink-primary focus:outline-none focus:bg-white focus-visible:ring-2 focus-visible:ring-brand-broccoli/50 transition-colors ${
                                  idx === noteErrorIndex
                                    ? "border-finance-loss focus:border-finance-loss"
                                    : "border-surface-border focus:border-ink-primary"
                                }`}
                              />
                              {idx === noteErrorIndex && (
                                <p
                                  id={`other-note-error-${idx}`}
                                  className="mt-1.5 py-1.5 px-2.5 rounded-lg bg-finance-loss-light border border-finance-loss-border text-sm text-finance-loss font-medium flex items-center justify-between"
                                  role="alert"
                                >
                                  <span>{t.otherNoteRequired}</span>
                                </p>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
              );
            })}
          </div>
        )}

        {/* Standalone Clickable "+ Add Cost" Button at bottom */}
        {!isClosed && (
          <button
            type="button"
            disabled={saving}
            onClick={handleCreateNewCostLine}
            className="relative w-full min-h-[60px] py-3 px-4 rounded-xl bg-emerald-50/40 hover:bg-emerald-50/80 flex items-center justify-center gap-2 text-sm font-bold text-brand-broccoli transition-all shadow-xs select-none active:scale-[0.99] cursor-pointer group overflow-hidden disabled:opacity-50"
          >
            <svg
              className="absolute inset-0 w-full h-full pointer-events-none rounded-xl"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <rect
                x="1"
                y="1"
                width="calc(100% - 2px)"
                height="calc(100% - 2px)"
                rx="11"
                stroke="currentColor"
                strokeWidth="2"
                strokeDasharray="8 5"
                className="text-emerald-400/90 group-hover:text-brand-broccoli transition-colors"
              />
            </svg>
            <span className="text-lg leading-none relative z-10">+</span>
            <span className="relative z-10">{t.addCostLine}</span>
          </button>
        )}
        <div className="pt-2 pb-0.5" aria-hidden="true">
          <hr className="border-t border-surface-border" />
        </div>
      </section>

      {/* Sticky Bottom Action Bar & Notifications */}
      <div className="sticky bottom-16 z-30 space-y-2">
            {errorMessage && (
              <div className="py-2.5 px-3.5 rounded-xl bg-finance-loss-light border border-finance-loss-border text-sm text-finance-loss font-semibold flex items-center justify-between shadow-md animate-slide-down">
                <div className="flex items-center gap-2 min-w-0">
                  <svg className="w-4 h-4 shrink-0 text-finance-loss" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                  <span className="truncate">{errorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="text-xs font-bold ml-2 text-ink-muted hover:text-finance-loss w-7 h-7 flex items-center justify-center rounded-md shrink-0"
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>
            )}

            {successMessage && (
              <div className="py-2.5 px-3.5 rounded-xl bg-brand-broccoli-light border border-brand-broccoli/30 text-sm text-brand-broccoli font-bold flex items-center justify-between shadow-md animate-slide-down">
                <div className="flex items-center gap-2 min-w-0">
                  <svg className="w-4 h-4 shrink-0 text-brand-broccoli" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                  <span className="truncate">{successMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={dismissSuccessMessage}
                  className="text-xs font-bold ml-2 text-ink-muted hover:text-brand-broccoli w-7 h-7 flex items-center justify-center rounded-md shrink-0"
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>
            )}

            <div className="bg-white/95 backdrop-blur-md border border-surface-border rounded-xl p-3 shadow-sm flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] text-ink-muted font-medium">
                  {t.grossProfit}
                </div>
                <div
                  className={`${amountSizeClass(
                    grossProfitSen !== null ? formatMyr(grossProfitSen) : "—",
                    "text-base",
                    "text-xl"
                  )} font-bold ${
                    grossProfitSen !== null && grossProfitSen >= 0n ? "text-brand-broccoli" : "text-finance-loss"
                  }`}
                >
                  {grossProfitSen !== null ? formatMyr(grossProfitSen) : "—"}
                </div>
              </div>

              {!isClosed && (
                <div className="flex items-center gap-2">
                  {isModified && (
                    <button
                      type="button"
                      onClick={handleRevert}
                      disabled={saving}
                      title={t.undoChanges}
                      aria-label={t.undoChanges}
                      className="h-12 w-12 shrink-0 rounded-lg border border-surface-border bg-white hover:bg-surface-subtle text-ink-secondary hover:text-ink-primary shadow-xs flex items-center justify-center transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 active:scale-95 cursor-pointer disabled:opacity-50 animate-in fade-in zoom-in-95 duration-150"
                    >
                      <svg
                        className="w-5 h-5 text-ink-secondary"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3"
                        />
                      </svg>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={saving || hasParseError}
                    onClick={() => {
                      if (hasParseError || cashSen === null || tngSen === null) {
                        setErrorMessage(t.invalidAmount);
                        return;
                      }
                      if (hasZeroCostLine) {
                        const zeroIdx = findZeroCostLineIndex(costLines);
                        if (zeroIdx !== -1) {
                        setExpandedIndex(zeroIdx);
                        setCostAmountErrorIndex(zeroIdx);
                        setNoteErrorIndex(null);
                        setErrorMessage(null);
                        requestAnimationFrame(() => costAmountErrorRef.current?.focus());
                        return;
                      }
                      }
                      setCostAmountErrorIndex(null);
                      setExpandedIndex(null);
                      setShowConfirmModal(true);
                    }}
                    className="h-12 px-5 rounded-lg bg-brand-broccoli hover:bg-brand-broccoli-dark btn-wave text-white font-semibold text-sm tracking-wide shadow-xs flex items-center gap-1.5 transition-colors disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 focus-visible:ring-offset-1"
                  >
                    {saving ? (
                      <span>{t.saving}</span>
                    ) : (
                      <span>{t.saveSheet}</span>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

      {/* Delete Daily Sheet button: after the sticky bar in the DOM, so it is only
          reached at the true bottom of the page. At full scroll the sticky bar
          sits in normal flow above it (sticky only shifts upward), and the
          bottom padding here plus AppShell's main pb-24 keeps it clear of the
          fixed bottom nav even on a short day that barely scrolls. */}
      {sheetExists && (
        <div className="pt-6 pb-4">
          <button
            ref={deleteSheetBtnRef}
            type="button"
            disabled={
              isClosed ||
              saving ||
              deletingSheet ||
              !canOpenDeleteSheetModal({ showConfirmModal, pendingDeleteIndex })
            }
            onClick={() => {
              if (!canOpenDeleteSheetModal({ showConfirmModal, pendingDeleteIndex })) return;
              setErrorMessage(null);
              setDeleteSheetError(null);
              setShowDeleteSheetModal(true);
            }}
            className="w-full h-12 rounded-xl bg-finance-loss hover:bg-finance-loss/90 btn-wave text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors shadow-xs disabled:opacity-40 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60 cursor-pointer"
          >
            <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
            <span>{t.deleteSheetBtn}</span>
          </button>
        </div>
      )}

      {/* Delete Daily Sheet Confirmation Modal */}
      {showDeleteSheetModal && (
        <div
          ref={deleteSheetModalRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-sheet-title"
          aria-describedby="confirm-delete-sheet-desc"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs animate-slide-down"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingSheet) setShowDeleteSheetModal(false);
          }}
        >
          <div className="w-full max-w-sm bg-white rounded-2xl p-5 shadow-xl border border-surface-border space-y-4">
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-16 h-16 rounded-full bg-finance-loss-light border border-finance-loss-border/60 text-finance-loss flex items-center justify-center shrink-0 select-none">
                <svg aria-hidden="true" className="w-10 h-10" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v9m0 5h.01" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 id="confirm-delete-sheet-title" className="text-lg font-bold text-ink-primary">
                  {t.confirmDeleteSheetTitle}
                </h3>
                <p id="confirm-delete-sheet-desc" className="text-xs text-ink-muted mt-1 leading-relaxed">
                  {t.confirmDeleteSheetDesc}
                </p>
              </div>
            </div>

            {/* Daily Sheet snapshot: what is being destroyed */}
            <div className="p-3.5 rounded-xl bg-surface-subtle border border-surface-border space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary font-medium">{t.sheetDate}</span>
                <span className="font-bold text-ink-primary tabular-nums">{date}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary font-medium">{t.savedTotalRevenue}</span>
                <span className="font-bold text-ink-primary tabular-nums">
                  {formatMyr(savedRevenueSen)}
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary font-medium">{t.savedTotalCosts}</span>
                <span className="font-bold text-finance-loss tabular-nums">
                  {formatMyr(savedCostSen)}
                </span>
              </div>
            </div>

            {deleteSheetError && (
              <p role="alert" className="text-sm font-semibold text-finance-loss text-center">
                {deleteSheetError}
              </p>
            )}

            {/* Modal Actions */}
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                autoFocus
                disabled={deletingSheet}
                onClick={() => setShowDeleteSheetModal(false)}
                className="flex-1 h-11 rounded-xl border border-surface-border hover:bg-surface-subtle btn-wave text-ink-secondary font-semibold text-sm transition-colors flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 cursor-pointer disabled:opacity-50"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={deletingSheet}
                onClick={handleDeleteSheet}
                className="flex-1 h-11 rounded-xl bg-finance-loss hover:bg-finance-loss/90 btn-wave text-white font-bold text-sm transition-colors flex items-center justify-center gap-1.5 shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60 cursor-pointer disabled:opacity-50"
              >
                {t.confirmDeleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Cost Line Confirmation Modal */}
      {pendingDeleteIndex !== null && costLines[pendingDeleteIndex] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-cost-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs animate-slide-down"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingDeleteIndex(null);
          }}
        >
          <div className="w-full max-w-sm bg-white rounded-2xl p-5 shadow-xl border border-surface-border space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-finance-loss-light border border-finance-loss-border/60 text-finance-loss flex items-center justify-center shrink-0 select-none">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 id="confirm-delete-cost-title" className="text-base font-bold text-ink-primary">
                  {t.confirmDeleteItemTitle}
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  {t.confirmDeleteItemDesc}
                </p>
              </div>
            </div>

            {/* Item detail snapshot */}
            <div className="p-3 rounded-xl bg-surface-subtle border border-surface-border flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-white border border-surface-border text-ink-secondary whitespace-nowrap">
                  {getCategoryLabel(costLines[pendingDeleteIndex].category)}
                </span>
                {costLines[pendingDeleteIndex].note && (
                  <span className="text-xs text-ink-muted truncate">
                    {costLines[pendingDeleteIndex].note}
                  </span>
                )}
              </div>
              <span
                className={`${amountSizeClass(
                  formatMyr(BigInt(costLines[pendingDeleteIndex].amountSen)),
                  "text-xs",
                  "text-base"
                )} font-bold text-finance-loss whitespace-nowrap tabular-nums`}
              >
                {formatMyr(BigInt(costLines[pendingDeleteIndex].amountSen))}
              </span>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setPendingDeleteIndex(null)}
                className="flex-1 h-11 rounded-xl border border-surface-border hover:bg-surface-subtle btn-wave text-ink-secondary font-semibold text-sm transition-colors flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  handleRemoveCostLine(pendingDeleteIndex);
                  setPendingDeleteIndex(null);
                }}
                className="flex-1 h-11 rounded-xl bg-finance-loss hover:bg-finance-loss/90 btn-wave text-white font-bold text-sm transition-colors flex items-center justify-center gap-1.5 shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60 cursor-pointer"
              >
                {t.confirmDeleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Popout Modal */}
      {showConfirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          aria-describedby="confirm-modal-desc"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs animate-slide-down"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setShowConfirmModal(false);
          }}
        >
          <div className="w-full max-w-sm bg-white rounded-2xl p-5 shadow-xl border border-surface-border space-y-4">
            <div className="space-y-1">
              <h3 id="confirm-modal-title" className="text-lg font-bold text-ink-primary">
                {t.confirmSaveTitle}
              </h3>
              <p id="confirm-modal-desc" className="text-xs text-ink-muted leading-relaxed">
                {t.confirmSaveDesc}
              </p>
            </div>

            {/* Modal Summary Info */}
            <div className="p-3.5 rounded-xl bg-surface-subtle border border-surface-border space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary font-medium">{t.totalRevenue}</span>
                <span className="font-bold text-ink-primary tabular-nums">
                  {totalRevenueSen !== null ? formatMyr(totalRevenueSen) : "—"}
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary font-medium">{t.totalCosts}</span>
                <span className="font-bold text-ink-primary tabular-nums">
                  {formatMyr(totalCostSen)}
                </span>
              </div>
              <div className="pt-2 border-t border-surface-border flex justify-between text-base">
                <span className="font-bold text-ink-primary">{t.grossProfit}</span>
                <span
                  className={`font-black tabular-nums ${
                    grossProfitSen !== null && grossProfitSen >= 0n ? "text-brand-broccoli" : "text-finance-loss"
                  }`}
                >
                  {grossProfitSen !== null ? formatMyr(grossProfitSen) : "—"}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 h-11 rounded-xl border border-surface-border hover:bg-surface-subtle btn-wave text-ink-secondary font-semibold text-sm transition-colors flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 cursor-pointer disabled:opacity-50"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setShowConfirmModal(false);
                  await handleSave();
                }}
                className="flex-1 h-11 rounded-xl bg-brand-broccoli hover:bg-brand-broccoli-dark btn-wave text-white font-bold text-sm transition-colors flex items-center justify-center gap-1.5 shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli/60 cursor-pointer disabled:opacity-50"
              >
                {saving ? t.saving : t.confirmSaveBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
