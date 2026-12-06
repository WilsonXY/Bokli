"use client";

import React, { useEffect, useReducer, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { amountSizeClass, sanitizeMoneyInput, tryParseSen } from "@/lib/money";
import { save } from "@/lib/cloud-client";
import { useI18n, translateApiError, apiErrorPayloadFrom } from "@/lib/i18n";
import { useUnsavedGuard } from "@/lib/unsaved-guard";
import { useModalFocusTrap } from "@/lib/use-modal-focus-trap";
import { CalendarPopover } from "@/components/CalendarPopover";
import { refreshSheetDates } from "@/lib/sheet-dates";
import { MoneyValue, formatDisplayMyr } from "@/components/MoneyValue";
import {
  COST_CATEGORY_TOKENS,
  CashIcon,
  CostCategoryIcon,
  TngIcon,
} from "@/components/BokliIcons";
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
import { formatWeekday } from "@/lib/datetime";
import { scrollBehavior } from "@/lib/motion";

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
  const { t, lang } = useI18n();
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

  const initCashStr = initialCashInput !== undefined ? initialCashInput : senToDecimalStr(initialCashSen);
  const initTngStr = initialTngInput !== undefined ? initialTngInput : senToDecimalStr(initialTngSen);
  const [draft, dispatch] = useReducer(draftReducer, null, () =>
    newDraft(date, { cashInput: initCashStr, tngInput: initTngStr, costLines: mergeCostLines(initialCostLines) })
  );
  const { cashInput, tngInput, costLines, baseline } = draft;
  const isModified = isDraftModified(draft);

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [saveModalError, setSaveModalError] = useState<string | null>(null);
  const [pendingDeleteIndex, setPendingDeleteIndex] = useState<number | null>(null);
  const [showDeleteSheetModal, setShowDeleteSheetModal] = useState(false);
  const [showDiscardDraftModal, setShowDiscardDraftModal] = useState(false);
  const [deletingSheet, setDeletingSheet] = useState(false);
  // The delete-sheet modal's own error, apart from the shared errorMessage: the
  // refresh after a refused (409) delete takes the prop-sync full-reset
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
  const [saving, setSaving] = useState(false);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const addCostBtnRef = useRef<HTMLButtonElement>(null);
  const discardDraftBtnRef = useRef<HTMLButtonElement>(null);
  const saveBtnRef = useRef<HTMLButtonElement>(null);
  const saveSummaryRef = useRef<HTMLDivElement>(null);
  const deleteCostLineTriggerRef = useRef<HTMLButtonElement | null>(null);
  const deleteSheetModalRef = useRef<HTMLDivElement>(null);
  const discardDraftModalRef = useRef<HTMLDivElement>(null);
  const deleteCostLineModalRef = useRef<HTMLDivElement>(null);
  const deleteCostNoteRef = useRef<HTMLDivElement>(null);
  const [deleteCostNoteOverflows, setDeleteCostNoteOverflows] = useState(false);
  const [deleteCostNoteCanScrollDown, setDeleteCostNoteCanScrollDown] = useState(false);
  const confirmSaveModalRef = useRef<HTMLDivElement>(null);
  const dockSentinelRef = useRef<HTMLDivElement>(null);
  const [isDockStuck, setIsDockStuck] = useState(false);

  // One in-flight mutation at a time: a save may not start while a delete is
  // pending (it would recreate the day being deleted), nor a delete during a
  // save. A ref, not state, so a second call in the same tick is also refused.
  const mutationInFlightRef = useRef<"save" | "delete" | null>(null);

  const isCalendarOpenRef = useRef(isCalendarOpen);
  const showConfirmModalRef = useRef(showConfirmModal);
  const pendingDeleteIndexRef = useRef(pendingDeleteIndex);
  const showDeleteSheetModalRef = useRef(showDeleteSheetModal);
  const showDiscardDraftModalRef = useRef(showDiscardDraftModal);
  const savingRef = useRef(saving);
  const deletingSheetRef = useRef(deletingSheet);
  useEffect(() => {
    isCalendarOpenRef.current = isCalendarOpen;
    showConfirmModalRef.current = showConfirmModal;
    pendingDeleteIndexRef.current = pendingDeleteIndex;
    showDeleteSheetModalRef.current = showDeleteSheetModal;
    showDiscardDraftModalRef.current = showDiscardDraftModal;
    savingRef.current = saving;
    deletingSheetRef.current = deletingSheet;
  }, [isCalendarOpen, showConfirmModal, pendingDeleteIndex, showDeleteSheetModal, showDiscardDraftModal, saving, deletingSheet]);

  const [expandedIndex, setExpandedIndex] = useState<number | null>(() => {
    if (initialExpandedIndex !== undefined) return initialExpandedIndex;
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

  const [pendingNavigation, setPendingNavigation] = useState<{
    href: string;
    historyDelta?: number;
    returnFocusTo: HTMLElement | null;
  } | null>(null);
  const discardModalRef = useRef<HTMLDivElement | null>(null);
  const { registerGuard, proceedHistoryNavigation } = useUnsavedGuard();

  useModalFocusTrap({
    isOpen: showDeleteSheetModal,
    containerRef: deleteSheetModalRef,
    onClose: () => setShowDeleteSheetModal(false),
    canClose: !deletingSheet,
    returnFocusTo: deleteSheetBtnRef.current,
    fallbackFocusRef: cashInputRef,
    suppressFocusRestore: pendingNavigation !== null,
  });

  useModalFocusTrap({
    isOpen: pendingNavigation !== null,
    containerRef: discardModalRef,
    onClose: () => setPendingNavigation(null),
    returnFocusTo: pendingNavigation?.returnFocusTo ?? null,
    fallbackFocusRef: cashInputRef,
  });

  useModalFocusTrap({
    isOpen: showDiscardDraftModal,
    containerRef: discardDraftModalRef,
    onClose: () => setShowDiscardDraftModal(false),
    returnFocusTo: discardDraftBtnRef.current,
    fallbackFocusRef: cashInputRef,
    suppressFocusRestore: pendingNavigation !== null,
  });

  useModalFocusTrap({
    isOpen: pendingDeleteIndex !== null && Boolean(costLines[pendingDeleteIndex]),
    containerRef: deleteCostLineModalRef,
    onClose: () => setPendingDeleteIndex(null),
    returnFocusTo: deleteCostLineTriggerRef.current,
    fallbackFocusRef: addCostBtnRef,
    suppressFocusRestore: pendingNavigation !== null,
  });

  useEffect(() => {
    const el = deleteCostNoteRef.current;
    if (!el || pendingDeleteIndex === null) {
      setDeleteCostNoteOverflows(false);
      setDeleteCostNoteCanScrollDown(false);
      return;
    }
    const measure = () => {
      setDeleteCostNoteOverflows(el.scrollHeight > el.clientHeight + 1);
      setDeleteCostNoteCanScrollDown(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [pendingDeleteIndex, costLines]);

  useModalFocusTrap({
    isOpen: showConfirmModal,
    containerRef: confirmSaveModalRef,
    onClose: () => {
      setSaveModalError(null);
      setShowConfirmModal(false);
    },
    canClose: !saving,
    returnFocusTo: saveBtnRef.current,
    // After a successful save, Save is disabled; land on the Save card's own
    // result (always on screen, never a number field that pops the keyboard).
    fallbackFocusRef: saveSummaryRef,
    suppressFocusRestore: pendingNavigation !== null,
  });

  const [errorMessage, setErrorMessage] = useState<string | null>(initialErrorMessage);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  // The success banner is owned by a single timer. Every show/dismiss cancels the
  // pending expiry first, so a timeout armed by an earlier save can never wipe a
  // banner raised by a later one (two saves inside SUCCESS_BANNER_MS).
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandedEditorRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (noteErrorIndex !== null) {
      noteErrorRef.current?.focus();
    }
  }, [noteErrorIndex]);

  useEffect(() => {
    if (costAmountErrorIndex !== null) {
      costAmountErrorRef.current?.focus();
    }
  }, [costAmountErrorIndex]);

  // The prop-sync effect and the unsaved-changes guard read the draft through a
  // ref, so they do not re-run (and reset the form) on every keystroke. Keep this
  // effect above the prop-sync one: effects run in order, so the ref is current
  // when new page data arrives.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  // The date this form shows now: a save or delete that returns after she moved
  // to another date shows no banner for it.
  const dateRef = useRef(date);

  useEffect(() => {
    const updateDockStuck = () => {
      if (window.innerWidth >= 1024) {
        setIsDockStuck(false);
        return;
      }
      const sentinel = dockSentinelRef.current;
      if (!sentinel) return;
      const nav = document.querySelector<HTMLElement>('[data-bottom-nav="true"]');
      const navHeight = nav ? nav.getBoundingClientRect().height : 64;
      // In flow, the sentinel sits 0.25rem below the dock wrapper on phones (gap-4 minus -mt-3; 0 from sm),
      // so allow that much, in rem: it grows with the text size.
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setIsDockStuck(sentinel.getBoundingClientRect().top > window.innerHeight - navHeight + rem * 0.25 + 1);
    };
    updateDockStuck();
    window.addEventListener("scroll", updateDockStuck, { passive: true });
    window.addEventListener("resize", updateDockStuck, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateDockStuck) : null;
    ro?.observe(document.documentElement);
    return () => {
      window.removeEventListener("scroll", updateDockStuck);
      window.removeEventListener("resize", updateDockStuck);
      ro?.disconnect();
    };
  }, []);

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
      setShowDiscardDraftModal(false);
      setErrorMessage(null);
    }
    dispatch({ type: "loaded", date, snapshot });
  }, [date, initialCashSen, initialTngSen, initialCashInput, initialTngInput, initialCostLines]);

  // Revert modifications back to baseline
  function handleRevert() {
    dispatch({ type: "reverted" });
    setExpandedIndex((prev) =>
      prev !== null && prev < baseline.costLines.length ? prev : null
    );
    setShowDiscardDraftModal(false);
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
    requestAnimationFrame(() => {
      const editor = expandedEditorRef.current;
      editor?.scrollIntoView({
        behavior: scrollBehavior(),
        block: "center",
      });
      const firstTarget = result.reopenedPartial
        ? (editor?.querySelector<HTMLElement>(`#cost-amount-input-${result.expandedIndex}`) ??
            editor?.querySelector<HTMLElement>('button[aria-pressed="true"]'))
        : (editor?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
            editor?.querySelector<HTMLElement>('input:not([disabled])'));
      firstTarget?.focus({ preventScroll: true });
    });
  }

  function handleUpdateCostLine(index: number, patch: Partial<CostLineItem>) {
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
    const result = toggleCostLineExpansion(costLines, index, expandedIndex, {
      noteErrorIndex,
      costAmountErrorIndex,
    });
    dispatch({ type: "edited", field: "costLines", lines: result.lines });
    setExpandedIndex(result.expandedIndex);
    setNoteErrorIndex(result.noteErrorIndex);
    setCostAmountErrorIndex(result.costAmountErrorIndex);
  }

  async function handleSave(): Promise<boolean> {
    if (saving || mutationInFlightRef.current !== null) return false;
    if (isClosed) return false;
    if (hasParseError || cashSen === null || tngSen === null) {
      setShowConfirmModal(false);
      setErrorMessage(t.invalidAmount);
      return false;
    }
    const { lines: consolidated, amountErrorIndex } = consolidateCostLinesForSave(costLines);
    dispatch({ type: "tidied", costLines: consolidated });

    if (amountErrorIndex !== null) {
      // The field error sits behind the confirm dialog: close it so focus can land.
      setShowConfirmModal(false);
      setExpandedIndex(amountErrorIndex);
      setCostAmountErrorIndex(amountErrorIndex);
      setNoteErrorIndex(null);
      setErrorMessage(null);
      requestAnimationFrame(() => {
        costAmountErrorRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
        costAmountErrorRef.current?.focus();
      });
      return false;
    }
    setCostAmountErrorIndex(null);

    const missingNoteIdx = findMissingOtherNoteIndex(consolidated);
    if (missingNoteIdx !== -1) {
      setShowConfirmModal(false);
      setExpandedIndex(missingNoteIdx);
      setNoteErrorIndex(missingNoteIdx);
      setErrorMessage(null);
      requestAnimationFrame(() => {
        noteErrorRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
        noteErrorRef.current?.focus();
      });
      return false;
    }
    setNoteErrorIndex(null);
    setErrorMessage(null);
    setSaveModalError(null);
    dismissSuccessMessage();

    // Open the touched-fields window for the duration of the flight: inputs are
    // disabled while saving, but a keystroke can still land in the same tick
    // (queued event, IME commit, paste), and none may be lost.
    dispatch({ type: "saveStarted" });
    mutationInFlightRef.current = "save";
    setSaving(true);
    const savedDate = date;
    let succeeded = false;
    const showSaveError = (msg: string) => {
      if (showConfirmModalRef.current) {
        setSaveModalError(msg);
        requestAnimationFrame(() => {
          confirmSaveModalRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
        });
      } else {
        setErrorMessage(msg);
      }
    };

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
        showSaveError(translateApiError(reply.error, t));
        return false;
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
      succeeded = true;
      startTransition(() => {
        refresh();
      });
    } catch (err) { // save() never throws; this is a local failure after the reply
      showSaveError(translateApiError(apiErrorPayloadFrom(err), t));
    } finally {
      // Even a refused or unknown outcome may have changed the day (stored before the reply was lost).
      void refreshSheetDates(savedDate.slice(0, 7));
      dispatch({ type: "saveEnded" });
      mutationInFlightRef.current = null;
      setSaving(false);
    }
    return succeeded;
  }

  // Delete the whole Daily Sheet for this date, then reset to a clean empty day
  async function handleDeleteSheet() {
    if (deletingSheet || isClosed || !savedSheet) return;
    if (mutationInFlightRef.current !== null) return;
    mutationInFlightRef.current = "delete";
    deleteSheetModalRef.current?.focus();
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
        requestAnimationFrame(() => {
          deleteSheetModalRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
        });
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
    } finally {
      void refreshSheetDates(savedDate.slice(0, 7)); // a conflict means another device changed the day
      mutationInFlightRef.current = null;
      setDeletingSheet(false);
    }
  }

  const isToday = date === todayKl;
  const isTodayRef = useRef(isToday);
  useEffect(() => {
    isTodayRef.current = isToday;
  }, [isToday]);

  // Guard persistent nav links, browser Back/Forward (popstate), and document unload when draft has unsaved edits
  useEffect(() => {
    return registerGuard({
      // Tapping the active Daily Sheet tab (`/`) while already viewing today (whether `/` or `/?date=<today>`) is a true no-op
      isSamePage: (targetHref) => targetHref === "/" && isTodayRef.current,
      isDirty: () =>
        isDraftModified(draftRef.current) || mutationInFlightRef.current !== null || savingRef.current || deletingSheetRef.current,
      onRequestLeave: ({ href, historyDelta, triggerEl }) => {
        // Never stack Discard over an in-flight Save or Delete request: keep the active
        // mutation dialog as the sole modal & inert owner until the request settles.
        if (mutationInFlightRef.current !== null || savingRef.current || deletingSheetRef.current) {
          return;
        }

        // Close any open Daily Sheet dialog so Discard always owns the sole focus trap & inert layer,
        // and preserve each dialog's original live trigger button so Keep Editing / Escape never drops focus to <body>.
        const calendarWasOpen = isCalendarOpenRef.current;
        const confirmSaveWasOpen = showConfirmModalRef.current;
        const deleteCostWasOpen = pendingDeleteIndexRef.current !== null;
        const deleteSheetWasOpen = showDeleteSheetModalRef.current;
        const discardDraftWasOpen = showDiscardDraftModalRef.current;

        if (calendarWasOpen) setIsCalendarOpen(false);
        if (confirmSaveWasOpen) setShowConfirmModal(false);
        if (deleteCostWasOpen) setPendingDeleteIndex(null);
        if (deleteSheetWasOpen) setShowDeleteSheetModal(false);
        if (discardDraftWasOpen) setShowDiscardDraftModal(false);

        const resolvedReturnFocus = calendarWasOpen
          ? dateBtnRef.current
          : confirmSaveWasOpen
            ? saveBtnRef.current
            : deleteCostWasOpen
              ? deleteCostLineTriggerRef.current
              : deleteSheetWasOpen
                ? deleteSheetBtnRef.current
                : discardDraftWasOpen
                  ? discardDraftBtnRef.current
                  : (triggerEl ??
                    (document.activeElement instanceof HTMLElement ? document.activeElement : null));

        setPendingNavigation({
          href,
          historyDelta,
          returnFocusTo: resolvedReturnFocus ?? cashInputRef.current,
        });
      },
    });
  }, [registerGuard]);

  useEffect(() => {
    if (!isModified) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isModified]);

  function requestNavigateToDate(targetDate: string, triggerEl?: HTMLElement | null): boolean {
    if (mutationInFlightRef.current !== null || saving || deletingSheet) return false;
    if (targetDate === date) return true;
    const targetHref = targetDate === todayKl ? "/" : `/?date=${targetDate}`;
    if (isModified) {
      setPendingNavigation({
        href: targetHref,
        returnFocusTo:
          triggerEl ??
          (document.activeElement instanceof HTMLElement ? document.activeElement : dateBtnRef.current),
      });
      return false;
    }
    router.push(targetHref);
    return true;
  }

  function navigateDate(offsetDays: number, triggerEl?: HTMLElement | null) {
    const current = new Date(`${date}T00:00:00Z`);
    current.setUTCDate(current.getUTCDate() + offsetDays);
    const targetDate = current.toISOString().slice(0, 10);
    requestNavigateToDate(targetDate, triggerEl);
  }

  const canGoNext = date < todayKl;
  const weekday = formatWeekday(date, lang);

  const getCategoryLabel = (key: string) => {
    const found = categories.find((c) => c.key === key);
    return found ? found.label : key;
  };

  function handleSaveTrigger() {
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
        requestAnimationFrame(() => {
          costAmountErrorRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
          costAmountErrorRef.current?.focus();
        });
        return;
      }
    }
    // Validate what will actually be saved: duplicate lines merge on save, and a
    // merged total can overflow. Catch it here, before the confirm dialog opens,
    // so the error never lands behind the dialog.
    const { lines: consolidated, amountErrorIndex } = consolidateCostLinesForSave(costLines);
    if (amountErrorIndex !== null) {
      dispatch({ type: "tidied", costLines: consolidated });
      setExpandedIndex(amountErrorIndex);
      setCostAmountErrorIndex(amountErrorIndex);
      setNoteErrorIndex(null);
      setErrorMessage(null);
      requestAnimationFrame(() => {
        costAmountErrorRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
        costAmountErrorRef.current?.focus();
      });
      return;
    }
    const missingNoteIdx = findMissingOtherNoteIndex(costLines);
    if (missingNoteIdx !== -1) {
      setExpandedIndex(missingNoteIdx);
      setNoteErrorIndex(missingNoteIdx);
      setCostAmountErrorIndex(null);
      setErrorMessage(null);
      requestAnimationFrame(() => {
        noteErrorRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
        noteErrorRef.current?.focus();
      });
      return;
    }
    setCostAmountErrorIndex(null);
    setNoteErrorIndex(null);
    setSaveModalError(null);
    setExpandedIndex(null);
    setShowConfirmModal(true);
  }

  const sheetStatusBadge = isModified
    ? {
        label: t.unsavedChanges,
        className: "bg-finance-cost-light text-finance-cost border-finance-cost/30",
      }
    : sheetExists
    ? {
        label: t.savedState,
        className: "bg-finance-profit-light text-finance-profit border-finance-profit-border",
      }
    : {
        label: t.newSheetState,
        className: "bg-surface-subtle text-ink-muted border-surface-border",
      };

  const saveIsPrimary = !sheetExists || isModified;
  const isNeutralZeroPreview =
    !sheetExists && !isModified && totalRevenueSen === 0n && totalCostSen === 0n;

  return (
    <>
      {/* Polite post-mutation status region exempt from modal inert isolation so completion announcements are never dropped */}
      <span
        data-inert-exempt="true"
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {successMessage ?? ""}
      </span>

      <div className="space-y-4 sm:space-y-5">

      {/* Consistent Page Header + Compact Date Toolbar (Status pill always visible even at 320px) */}
      <div className="space-y-2.5 sm:space-y-3">
        {/* Title row and date bar stay stacked until md, so the Today pill always has the title row's free middle (side by side, a 640-714px window puts the date bar under it) */}
        <div className="relative flex flex-col gap-2.5 sm:gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center justify-between md:justify-start gap-2 min-h-9">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-xl sm:text-2xl font-bold text-ink-primary tracking-tight whitespace-nowrap">
                {t.dailySheetTitle}
              </h1>
              {isToday && (
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-brand-broccoli-light font-semibold text-brand-broccoli border border-brand-broccoli/20 whitespace-nowrap shrink-0">
                  {t.today}
                </span>
              )}
            </div>
            {!isClosed && (
              <span
                className={`lg:hidden text-[0.6875rem] font-semibold px-2.5 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${sheetStatusBadge.className}`}
              >
                {isModified ? (
                  <>
                    <span className="sm:hidden">{t.unsavedShort}</span>
                    <span className="hidden sm:inline">{sheetStatusBadge.label}</span>
                  </>
                ) : (
                  sheetStatusBadge.label
                )}
              </span>
            )}
          </div>

          {/* Today (今天) pill on past days only, floating over the title row's free middle (owner: like X's
              centred pill). Absolute inside this header, so it scrolls away with the title instead of
              covering the date bar or Cost Lines (a fixed pill sat on them mid-scroll and turned taps meant
              for them into a jump to today). Hidden while the calendar is open. In the DOM right after the
              title row, so Tab reaches it before the date bar, as it reads on screen. The button is exactly
              the visible 44px pill. Phones: 6px above the 36px title row so it keeps 8px from the date bar. */}
          {!isToday && (
            <div data-today-pill className={`absolute inset-x-0 -top-1.5 sm:-top-1 md:top-0 md:bottom-0 z-10 flex justify-center items-start md:items-center pointer-events-none${isCalendarOpen ? " invisible" : ""}`}>
              <button
                type="button"
                data-period-control="today"
                disabled={saving || deletingSheet}
                onClick={(e) => requestNavigateToDate(todayKl, e.currentTarget)}
                aria-label={t.jumpToToday}
                title={t.jumpToToday}
                className="group pointer-events-auto animate-slide-down inline-flex items-center rounded-full focus:outline-none cursor-pointer disabled:pointer-events-none"
              >
                <span className="inline-flex items-center justify-center gap-1.5 h-11 min-w-11 px-3 min-[375px]:px-4 rounded-full group-disabled:opacity-40 bg-brand-cta text-brand-cta-ink shadow-popover btn-tactile group-hover:bg-brand-cta-hover group-focus-visible:ring-2 group-focus-visible:ring-brand-broccoli group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-surface text-sm font-semibold transition-colors whitespace-nowrap">
                  {/* Owner's choice: the curved "go back" arrow, even though Discard uses the same glyph */}
                  <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.3" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3" />
                  </svg>
                  {/* Chinese always reads "↶今天" (owner's wording). English: "Today", "Jump to Today" from xl, and
                      icon-only below 375px, where "Daily Sheet" leaves no room for the word between title and status */}
                  {lang === "en" ? (
                    <>
                      <span className="hidden min-[375px]:inline xl:hidden">{t.jumpToTodayShort}</span>
                      <span className="hidden xl:inline">{t.jumpToToday}</span>
                    </>
                  ) : (
                    <span>{t.jumpToTodayShort}</span>
                  )}
                </span>
              </button>
            </div>
          )}

          {/* Compact Date Stepper with 48px touch targets on phones & tablets (CalendarPopover right-aligned flush to stepper) */}
          <div className="relative inline-flex items-center justify-between md:justify-end gap-2 bg-surface border border-surface-border rounded-xl p-0.5 sm:p-1 shadow-card">
            <button
              type="button"
              disabled={saving || deletingSheet}
              data-period-control="prev"
              onClick={(e) => navigateDate(-1, e.currentTarget)}
              aria-label={t.prevDay}
              title={t.prevDay}
              className="w-12 h-12 lg:w-11 lg:h-11 shrink-0 rounded-lg hover:bg-surface-subtle btn-tactile text-ink-secondary hover:text-ink-primary flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer"
            >
              <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            {/* Date Display + Calendar Popover Trigger */}
            <div className="flex items-center justify-center min-w-0">
              <button
                ref={dateBtnRef}
                data-period-control="trigger"
                type="button"
                disabled={saving || deletingSheet}
                onClick={() => setIsCalendarOpen((prev) => !prev)}
                aria-expanded={isCalendarOpen}
                aria-haspopup="dialog"
                className="group cursor-pointer h-12 lg:h-11 px-2 sm:px-3 rounded-lg hover:bg-surface-subtle transition-colors disabled:opacity-50 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli flex items-center gap-1.5 sm:gap-2 whitespace-nowrap"
                title={t.datePickerLabel}
              >
                <svg aria-hidden="true" className="w-4 h-4 text-ink-muted group-hover:text-brand-broccoli transition-colors shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
                </svg>
                <span className="text-sm sm:text-base font-bold text-ink-primary group-hover:text-brand-broccoli transition-colors num-tabular">
                  {date}
                </span>
                {weekday && (
                  <span className="text-xs font-medium text-ink-muted">
                    {weekday}
                  </span>
                )}
              </button>
            </div>

            <button
              type="button"
              disabled={!canGoNext || saving || deletingSheet}
              data-period-control="next"
              onClick={(e) => navigateDate(1, e.currentTarget)}
              aria-label={t.nextDay}
              title={t.nextDay}
              className="w-12 h-12 lg:w-11 lg:h-11 shrink-0 rounded-lg hover:bg-surface-subtle btn-tactile text-ink-secondary hover:text-ink-primary flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer"
            >
              <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>

            <CalendarPopover
              date={date}
              todayKl={todayKl}
              isOpen={isCalendarOpen}
              triggerRef={dateBtnRef}
              suppressFocusRestore={pendingNavigation !== null}
              onClose={() => setIsCalendarOpen(false)}
              onSelectDate={(newDate) => {
                return requestNavigateToDate(newDate, dateBtnRef.current);
              }}
            />
          </div>
        </div>

        {isClosed && (
          <div className="py-2.5 px-4 rounded-xl bg-status-closed-bg border border-status-closed/20 flex items-center gap-2 text-sm font-semibold text-status-closed">
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
            <span>{t.monthLocked}</span>
          </div>
        )}
      </div>

      {/* Main Responsive 2-Column Workspace (lg:grid-rows-[auto_1fr] keeps Delete directly under Day Summary) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[auto_1fr] gap-4 sm:gap-5 items-start">
        {/* Left Column: Revenue Entry & Daily Costs */}
        <div className="lg:col-span-7 lg:row-span-2 space-y-4 sm:space-y-5">
          {/* Day result first, big (phones and tablets; the desktop sidebar shows the same sum) */}
          <section
            aria-label={t.grossProfit}
            data-testid="day-result"
            className={`lg:hidden rounded-2xl border shadow-card px-4 pt-3.5 pb-4 sm:px-6 sm:py-5 ${
              isNeutralZeroPreview || grossProfitSen === null
                ? "bg-surface border-surface-border"
                : grossProfitSen < 0n
                ? "bg-gradient-to-br from-finance-loss-light to-surface border-finance-loss-border"
                : "bg-gradient-to-br from-finance-profit-light to-surface border-finance-profit-border"
            }`}
          >
            <div className="text-xs sm:text-sm font-semibold text-ink-muted">{t.grossProfit}</div>
            <div
              className={`${amountSizeClass(
                grossProfitSen !== null ? formatDisplayMyr(grossProfitSen) : "—",
                "text-[1.75rem]",
                "text-[2.125rem]"
              )} font-bold leading-tight tracking-tight mt-0.5 mb-2 ${
                isNeutralZeroPreview || grossProfitSen === null
                  ? "text-ink-muted"
                  : grossProfitSen !== null && grossProfitSen >= 0n
                  ? "text-finance-profit"
                  : "text-finance-loss"
              }`}
            >
              {grossProfitSen !== null ? <MoneyValue sen={grossProfitSen} variant="metric" /> : "—"}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-sm text-ink-secondary num-tabular">
              <span>
                {t.revenueShort}{" "}
                <span className="font-bold text-ink-primary">
                  {totalRevenueSen !== null ? <MoneyValue sen={totalRevenueSen} /> : "—"}
                </span>
              </span>
              <span className="text-ink-muted">−</span>
              <span>
                {t.costsShort}{" "}
                <span className="font-bold text-ink-primary"><MoneyValue sen={totalCostSen} /></span>
              </span>
            </div>
          </section>

          {/* Section 1: Revenue, one row per channel: name left, amount box right (grouped list) */}
          {/* lg:!mt-0: the hidden result card above still counts for space-y */}
          <section aria-label={t.revenueTitle} className="lg:!mt-0">
            <div className="flex items-baseline justify-between gap-3 px-1.5 mb-2">
              <h2 className="text-sm font-bold text-ink-secondary whitespace-nowrap">
                {t.revenueTitle}
              </h2>
              <span className="text-sm font-semibold text-ink-muted num-tabular whitespace-nowrap">
                <span className="sr-only">{t.totalRevenue}{lang === "zh" ? "：" : ": "}</span>
                {totalRevenueSen !== null ? <MoneyValue sen={totalRevenueSen} /> : "—"}
              </span>
            </div>

            <div className="bg-surface border border-surface-border rounded-2xl shadow-card divide-y divide-surface-border">
              {([
                {
                  id: "cash-input",
                  label: t.cashRevenue,
                  icon: <CashIcon className="w-4 h-4" />,
                  chip: "bg-channel-cash-light text-channel-cash",
                  prefix: "text-channel-cash",
                  focus: "focus:border-channel-cash focus-visible:ring-channel-cash/30",
                  value: cashInput,
                  error: cashError,
                  field: "cash" as const,
                  inputRef: cashInputRef,
                },
                {
                  id: "tng-input",
                  label: t.tngRevenue,
                  icon: <TngIcon className="w-4 h-4" />,
                  chip: "bg-channel-tng-light text-channel-tng",
                  prefix: "text-channel-tng",
                  focus: "focus:border-channel-tng focus-visible:ring-channel-tng/30",
                  value: tngInput,
                  error: tngError,
                  field: "tng" as const,
                  inputRef: undefined,
                },
              ]).map((row) => (
                <div key={row.id} className="px-4 py-2.5 sm:px-6 sm:py-3">
                  <div className="flex items-center gap-3">
                    <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${row.chip}`}>
                      {row.icon}
                    </span>
                    <label htmlFor={row.id} className="flex-1 min-w-0 text-sm sm:text-base font-semibold text-ink-primary truncate">
                      {row.label}
                    </label>
                    <div className="relative flex items-center w-[8.5rem] min-[380px]:w-[9.5rem] sm:w-56 shrink-0">
                      <span className={`absolute left-3 text-xs sm:text-sm font-bold select-none ${row.prefix}`}>
                        RM
                      </span>
                      <input
                        ref={row.inputRef}
                        id={row.id}
                        type="text"
                        inputMode="decimal"
                        disabled={isClosed || saving}
                        value={row.value}
                        aria-invalid={row.error || undefined}
                        aria-describedby={row.error ? `${row.id}-error` : undefined}
                        onChange={(e) => {
                          const sanitized = sanitizeMoneyInput(e.target.value);
                          if (sanitized !== null) {
                            dispatch({ type: "edited", field: row.field, value: sanitized });
                            if (errorMessage) setErrorMessage(null);
                            if (successMessage) dismissSuccessMessage();
                          }
                        }}
                        placeholder="0.00"
                        className={`w-full h-12 pl-10 pr-3 scroll-mb-40 rounded-xl bg-surface-input border text-right ${
                          row.error ? "border-finance-loss" : "border-surface-border"
                        } text-base sm:text-lg font-bold text-ink-primary num-tabular focus:outline-none focus:bg-surface ${
                          row.error ? "focus:border-finance-loss focus-visible:ring-finance-loss/40" : row.focus
                        } focus-visible:ring-2 disabled:opacity-60 transition-colors`}
                      />
                    </div>
                  </div>
                  {row.error && (
                    <div
                      id={`${row.id}-error`}
                      role="alert"
                      className="mt-2 py-1.5 px-3 rounded-lg bg-finance-loss-light border border-finance-loss-border text-xs text-finance-loss font-medium"
                    >
                      <span>{t.invalidAmount}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Section 2: Daily Costs, grouped list: heading and total above the card, rows and the Add row inside */}
          <section aria-label={t.costsTitle}>
            <div className="flex items-baseline justify-between gap-3 px-1.5 mb-2">
              <h2 className="text-sm font-bold text-ink-secondary whitespace-nowrap">
                {t.costsTitle}
              </h2>
              <span className="sr-only">{t.costCategory}</span>
              <span className="text-sm font-semibold text-ink-muted num-tabular whitespace-nowrap shrink-0">
                <MoneyValue sen={totalCostSen} />
              </span>
            </div>
            <div className="bg-surface border border-surface-border rounded-2xl shadow-card overflow-hidden">

            {/* Cost Lines List — Separate accessible expand & 48px delete targets, unified category icons */}
            {costLines.length > 0 ? (
              <div className="divide-y divide-surface-border">
                {costLines.map((line, idx) => {
                  const isExpanded = expandedIndex === idx;
                  const token = COST_CATEGORY_TOKENS[line.category];
                  const catLabel = getCategoryLabel(line.category);
                  return (
                    <div
                      key={getCostLineKey(line, idx)}
                      className={`transition-colors ${
                        isExpanded ? "bg-surface-subtle/35" : "bg-surface"
                      }`}
                    >
                      {/* Summary Row: Two Sibling Buttons (No Nested Interactive Controls), 8px apart */}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isClosed}
                          onClick={() => {
                            if (isClosed) return;
                            handleToggleCostLine(idx);
                          }}
                          aria-expanded={isExpanded}
                          className={`flex-1 min-w-0 min-h-[52px] sm:min-h-[60px] pl-4 sm:pl-6 pr-1 sm:pr-2 py-1.5 sm:py-3 scroll-mb-40 flex items-center justify-between gap-2 sm:gap-3 text-left select-none transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-broccoli ${
                            isClosed ? "cursor-default" : "cursor-pointer hover:bg-surface-subtle/50"
                          }`}
                        >
                          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                            <span
                              className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl flex items-center justify-center shrink-0"
                              style={{
                                backgroundColor: token.softVar,
                                color: token.colorVar,
                              }}
                              aria-hidden="true"
                            >
                              <CostCategoryIcon category={line.category} className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-ink-primary truncate">
                                {catLabel}
                              </div>
                              {line.note && (
                                <span className="block text-xs text-ink-muted break-words whitespace-normal leading-snug mt-0.5">
                                  {line.note}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                            <span
                              className={`${amountSizeClass(
                                formatDisplayMyr(BigInt(line.amountSen)),
                                "text-xs",
                                "text-sm sm:text-base"
                              )} font-bold text-ink-primary whitespace-nowrap`}
                            >
                              <MoneyValue sen={BigInt(line.amountSen)} />
                            </span>

                            {!isClosed && (
                              <svg
                                aria-hidden="true"
                                className={`w-3.5 h-3.5 sm:w-4 sm:h-4 text-ink-muted transition-transform duration-150 shrink-0 ${
                                  isExpanded ? "rotate-180 text-brand-broccoli" : ""
                                }`}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                viewBox="0 0 24 24"
                              >
                                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                              </svg>
                            )}
                          </div>
                        </button>

                        {!isClosed && (
                          <div className="pr-0.5 sm:pr-3 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                deleteCostLineTriggerRef.current = e.currentTarget;
                                setPendingDeleteIndex(idx);
                              }}
                              aria-label={(() => {
                                const trimmedNote = line.note?.trim() ?? "";
                                const shortNote =
                                  trimmedNote.length > 40 ? `${trimmedNote.slice(0, 40)}…` : trimmedNote;
                                return `${t.delete} ${catLabel} ${formatDisplayMyr(BigInt(line.amountSen))}${shortNote ? ` (${shortNote})` : ""}`;
                              })()}
                              title={`${t.delete} ${catLabel}`}
                              className="w-12 h-12 scroll-mb-40 rounded-xl hover:bg-finance-loss-light text-ink-muted hover:text-finance-loss flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60 cursor-pointer"
                            >
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                              </svg>
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Expanded Editor */}
                      {isExpanded && !isClosed && (
                        <div
                          ref={expandedEditorRef}
                          className="px-4 sm:px-6 pb-4 pt-3 sm:pb-5 sm:pt-3 border-t border-surface-border/70 space-y-2.5 sm:space-y-4 scroll-mb-40"
                        >
                          {/* Category Pills */}
                          <div>
                            <span id={`cost-category-label-${idx}`} className="block text-xs font-semibold text-ink-muted mb-2">
                              {t.costCategory ?? t.selectCategory}
                            </span>
                            <div
                              role="group"
                              aria-labelledby={`cost-category-label-${idx}`}
                              className="flex flex-wrap gap-2"
                            >
                              {categories.map((cat) => {
                                const isSelected = line.category === cat.key;
                                return (
                                  <button
                                    key={cat.key}
                                    type="button"
                                    aria-pressed={isSelected}
                                    disabled={isClosed || saving}
                                    onClick={() => handleUpdateCostLine(idx, { category: cat.key })}
                                    className={`min-h-[48px] lg:min-h-[44px] px-3.5 py-2 scroll-mb-40 rounded-xl text-sm font-semibold border btn-tactile select-none flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli disabled:opacity-50 cursor-pointer ${
                                      isSelected
                                        ? "bg-brand-cta text-brand-cta-ink border-brand-cta shadow-card"
                                        : "bg-surface border-surface-border text-ink-secondary hover:border-surface-border-strong hover:text-ink-primary"
                                    }`}
                                  >
                                    {cat.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Amount & Note Inputs */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label htmlFor={`cost-amount-input-${idx}`} className="block text-xs font-semibold text-ink-secondary mb-1.5">
                                {t.amount}
                              </label>
                              <div className="relative flex items-center">
                                <span className="absolute left-3.5 text-sm font-bold text-ink-muted select-none">
                                  RM
                                </span>
                                <input
                                  id={`cost-amount-input-${idx}`}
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
                                  className={`w-full h-12 pl-11 pr-3 scroll-mb-40 rounded-xl bg-surface-input border text-base font-bold text-ink-primary num-tabular focus:outline-none focus:bg-surface focus-visible:ring-2 transition-colors ${
                                    idx === costAmountErrorIndex
                                      ? "border-finance-loss focus:border-finance-loss focus-visible:ring-finance-loss/40"
                                      : "border-surface-border focus:border-brand-broccoli focus-visible:ring-brand-broccoli/30"
                                  }`}
                                />
                              </div>
                              {idx === costAmountErrorIndex && (
                                <div
                                  id={`cost-amount-error-${idx}`}
                                  role="alert"
                                  className="mt-1.5 py-1.5 px-2.5 rounded-lg bg-finance-loss-light border border-finance-loss-border text-sm text-finance-loss font-medium"
                                >
                                  <span>{t.invalidAmount}</span>
                                </div>
                              )}
                            </div>

                            <div>
                              <label htmlFor={`cost-note-input-${idx}`} className="block text-xs font-semibold text-ink-secondary mb-1.5">
                                {t.note} {line.category === "other" && <span className="text-finance-loss">*</span>}
                              </label>
                              <input
                                id={`cost-note-input-${idx}`}
                                type="text"
                                disabled={isClosed || saving}
                                value={line.note ?? ""}
                                ref={idx === noteErrorIndex ? noteErrorRef : undefined}
                                aria-required={line.category === "other" || undefined}
                                aria-invalid={idx === noteErrorIndex || undefined}
                                aria-describedby={idx === noteErrorIndex ? `other-note-error-${idx}` : undefined}
                                onChange={(e) => {
                                  handleUpdateCostLine(idx, { note: e.target.value });
                                }}
                                onFocus={() => setExpandedIndex(idx)}
                                placeholder={line.category === "other" ? t.noteRequired : t.noteOptional}
                                className={`w-full h-12 px-3.5 scroll-mb-40 rounded-xl bg-surface-input border text-base sm:text-sm [@media(pointer:coarse)]:text-base text-ink-primary focus:outline-none focus:bg-surface focus-visible:ring-2 transition-colors ${
                                  idx === noteErrorIndex
                                    ? "border-finance-loss focus:border-finance-loss focus-visible:ring-finance-loss/40"
                                    : "border-surface-border focus:border-brand-broccoli focus-visible:ring-brand-broccoli/30"
                                }`}
                              />
                              {idx === noteErrorIndex && (
                                <p
                                  id={`other-note-error-${idx}`}
                                  className="mt-1.5 py-1.5 px-2.5 rounded-lg bg-finance-loss-light border border-finance-loss-border text-sm text-finance-loss font-medium"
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
            ) : (
              <div className="px-4 py-6 sm:px-5 sm:py-6 text-center text-sm text-ink-muted">
                {t.noCostsRecorded}
              </div>
            )}

            {/* Add Cost Line: the card's last row, full width (a plain row, not a box inside the card) */}
            {!isClosed && (
              <button
                ref={addCostBtnRef}
                type="button"
                disabled={saving}
                onClick={handleCreateNewCostLine}
                className="w-full min-h-[52px] px-4 scroll-mb-40 border-t border-surface-border bg-surface hover:bg-brand-broccoli-light text-brand-broccoli hover:text-brand-broccoli-dark dark:hover:text-brand-broccoli font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-broccoli transition-colors"
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                </svg>
                <span>{t.addCostLine}</span>
              </button>
            )}
            </div>
          </section>
        </div>

        {/* Floating Summary & Save card on phones and tablets, over a page-coloured backdrop that runs down to the tab bar (so no page content shows cut off under the card); sticky sidebar card on desktop (lg+) */}
        <div
          data-testid="floating-save-card"
          data-stuck={isDockStuck ? "true" : "false"}
          className="sticky bottom-[var(--mobile-nav-height)] pb-1.5 sm:pb-3 lg:pb-0 z-30 pointer-events-none lg:pointer-events-auto lg:top-8 lg:bottom-auto lg:col-span-5 lg:col-start-8 space-y-2.5"
        >
            {errorMessage && (
              <div role="alert" className="pointer-events-auto py-2.5 px-4 rounded-xl bg-finance-loss-light border border-finance-loss-border text-sm text-finance-loss font-semibold flex items-start justify-between gap-2 shadow-card animate-slide-down">
                <div className="flex items-start gap-2 min-w-0">
                  <svg className="w-4 h-4 mt-0.5 shrink-0 text-finance-loss" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                  <span className="break-words whitespace-normal">{errorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="text-xs font-bold text-ink-muted hover:text-finance-loss min-w-[44px] min-h-[44px] -my-2 -mr-2 flex items-center justify-center rounded-lg shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60"
                  aria-label={t.closeLabel}
                >
                  ✕
                </button>
              </div>
            )}

            {successMessage && (
              <div className="pointer-events-auto py-2.5 px-4 rounded-xl bg-brand-broccoli-light border border-brand-broccoli/30 text-sm text-brand-broccoli font-semibold flex items-center justify-between gap-2 shadow-card animate-slide-down">
                <div className="flex items-start gap-2 min-w-0">
                  <svg className="w-4 h-4 mt-0.5 shrink-0 text-brand-broccoli" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                  <span className="break-words whitespace-normal">{successMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={dismissSuccessMessage}
                  className="text-xs font-bold text-ink-muted hover:text-brand-broccoli min-w-[44px] min-h-[44px] -my-2 -mr-2 flex items-center justify-center rounded-lg shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli"
                  aria-label={t.closeLabel}
                >
                  ✕
                </button>
              </div>
            )}

            <div
              className={`pointer-events-auto bg-surface/95 backdrop-blur-md rounded-2xl transition-shadow lg:bg-surface lg:backdrop-blur-none lg:border-surface-border lg:shadow-card border ${
                isDockStuck
                  ? "border-surface-border-strong/55 shadow-popover"
                  : "border-surface-border shadow-card"
              }`}
            >
              <div className="px-4 py-2.5 sm:px-5 sm:py-3 lg:p-5 lg:space-y-4">
                {/* Desktop Equation Breakdown */}
                <div className="hidden lg:block space-y-2.5 pb-4 border-b border-surface-border">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-ink-primary">
                      {t.daySummaryTitle}
                    </span>
                    {!isClosed && (
                      <span
                        className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${sheetStatusBadge.className}`}
                      >
                        {sheetStatusBadge.label}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-sm">
                    <span className="text-ink-muted">{t.totalRevenue}</span>
                    <span className="font-semibold text-ink-primary num-tabular">
                      {totalRevenueSen !== null ? <MoneyValue sen={totalRevenueSen} /> : "—"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-ink-muted">{t.totalCosts}</span>
                    <span
                      className={`font-semibold num-tabular ${
                        totalCostSen > 0n ? "text-finance-loss" : "text-ink-secondary"
                      }`}
                    >
                      {totalCostSen > 0n ? "\u2212" : ""}
                      <MoneyValue sen={totalCostSen} />
                    </span>
                  </div>
                </div>

                {/* Day Result + Scrolled Unsaved Indicator + 48px Undo & Save CTAs (roomy at 320px even when dirty) */}
                <div className="flex lg:flex-col items-center lg:items-stretch justify-between gap-2 lg:gap-4">
                  <div
                    ref={saveSummaryRef}
                    tabIndex={-1}
                    data-testid="save-dock-summary"
                    className="flex flex-col lg:flex-row lg:items-baseline lg:justify-between min-w-0 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        data-testid="save-dock-label"
                        className="text-xs sm:text-sm text-ink-muted font-medium whitespace-nowrap"
                      >
                        <span className="sm:hidden">{t.grossProfitShort}</span>
                        <span className="hidden sm:inline">{t.grossProfit}</span>
                      </span>
                      {!isClosed && isModified && isDockStuck && (
                        <span
                          className="lg:hidden inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-finance-cost whitespace-nowrap shrink-0"
                          title={t.unsavedChanges}
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-finance-cost shrink-0" aria-hidden="true" />
                          <span className="sr-only sm:not-sr-only">{t.unsavedShort}</span>
                        </span>
                      )}
                    </div>
                    <div
                      className={`${amountSizeClass(
                        grossProfitSen !== null ? formatDisplayMyr(grossProfitSen) : "—",
                        "text-base",
                        "text-xl"
                      )} lg:text-2xl font-bold mt-0.5 lg:mt-0 ${
                        isNeutralZeroPreview || grossProfitSen === null
                          ? "text-ink-muted"
                          : grossProfitSen !== null && grossProfitSen >= 0n
                          ? "text-finance-profit"
                          : "text-finance-loss"
                      }`}
                    >
                      {grossProfitSen !== null ? (
                        <MoneyValue sen={grossProfitSen} variant="metric" />
                      ) : (
                        "—"
                      )}
                    </div>
                  </div>

                  {!isClosed && (
                    <div className="flex items-center gap-2 shrink-0 lg:w-full">
                      {isModified && (
                        <button
                          ref={discardDraftBtnRef}
                          type="button"
                          onClick={() => setShowDiscardDraftModal(true)}
                          disabled={saving}
                          title={t.discardChanges}
                          aria-label={t.discardChanges}
                          className="h-12 w-12 sm:w-auto px-0 sm:px-3.5 shrink-0 rounded-xl border border-surface-border bg-surface hover:bg-surface-subtle shadow-control text-ink-secondary hover:text-ink-primary btn-tactile inline-flex items-center justify-center sm:gap-1.5 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          {/* Undo arrow alone on phones; arrow + word from sm up */}
                          <svg className="w-5 h-5 sm:w-4 sm:h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3" />
                          </svg>
                          <span className="hidden sm:inline">{t.discardShort}</span>
                        </button>
                      )}

                      <button
                        ref={saveBtnRef}
                        type="button"
                        disabled={saving || hasParseError || !saveIsPrimary}
                        onClick={handleSaveTrigger}
                        aria-label={t.saveSheet}
                        className={`h-12 px-3.5 sm:px-5 lg:px-6 lg:flex-1 rounded-xl btn-tactile font-semibold text-sm tracking-wide flex items-center justify-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli focus-visible:ring-offset-1 focus-visible:ring-offset-surface cursor-pointer whitespace-nowrap ${
                          saveIsPrimary
                            ? "bg-brand-cta hover:bg-brand-cta-hover text-brand-cta-ink shadow-card disabled:opacity-50"
                            : "bg-surface-subtle enabled:hover:bg-surface-hover text-ink-muted enabled:hover:text-ink-secondary border border-surface-border shadow-none disabled:cursor-default"
                        }`}
                      >
                        {saving ? (
                          <span>{t.saving}</span>
                        ) : (
                          <>
                            <span className="sm:hidden">{t.saveSheetShort}</span>
                            <span className="hidden sm:inline">{t.saveSheet}</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
            {/* Last, so space-y never shifts the card when it appears (!mt-0: nor this box). Its solid part takes taps, so none reach the hidden rows under it; the 1rem fade above (::before) lets them through */}
            {isDockStuck && (
              <div aria-hidden="true" className="lg:hidden !mt-0 pointer-events-auto absolute -inset-x-4 sm:-inset-x-6 top-0 bottom-0 -z-10 bg-surface-canvas before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-gradient-to-b before:from-surface-canvas/0 before:to-surface-canvas before:pointer-events-none" />
            )}
          </div>

          {/* 1px sentinel in normal flow right below the Save card so dock border/scrim renders only when actively stuck */}
          <div
            ref={dockSentinelRef}
            aria-hidden="true"
            className="h-px w-full -mt-3 sm:-mt-5 pointer-events-none lg:hidden"
          />

          {/* Quiet De-Escalated Destructive Action — Directly under Day Summary (cleanly below fold on 320x660 so it never peeks cut-off) */}
          {sheetExists && (
            <div className="lg:col-span-5 lg:col-start-8 pt-6 lg:pt-1 pb-2 flex justify-center">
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
                className="min-h-[48px] lg:min-h-[44px] px-4 scroll-mb-40 rounded-xl text-finance-loss/85 hover:text-finance-loss hover:bg-finance-loss-light border border-transparent hover:border-finance-loss-border transition-colors font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-finance-loss/60 cursor-pointer"
              >
                <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                <span>{t.deleteSheetBtn}</span>
              </button>
            </div>
          )}
      </div>

      {/* Delete Daily Sheet Confirmation Modal */}
      {showDeleteSheetModal && (
        <div
          ref={deleteSheetModalRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-sheet-title"
          aria-describedby="confirm-delete-sheet-desc"
          className="fixed inset-0 !mt-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-slide-down focus:outline-none"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingSheet) setShowDeleteSheetModal(false);
          }}
        >
          {/* Persistent non-inert status region outside inner aria-busy card */}
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {deletingSheet ? t.deleting : ""}
          </span>
          <div
            aria-busy={deletingSheet}
            className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface rounded-2xl p-6 shadow-popover border border-surface-border space-y-5"
          >
            <div className="flex flex-col items-center text-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-finance-loss-light border border-finance-loss-border text-finance-loss flex items-center justify-center shrink-0 select-none">
                <svg aria-hidden="true" className="w-7 h-7" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v9m0 5h.01" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 id="confirm-delete-sheet-title" className="text-lg font-bold text-ink-primary">
                  {t.confirmDeleteSheetTitle}
                </h3>
                <p id="confirm-delete-sheet-desc" className="text-[0.8125rem] text-ink-muted mt-1 leading-relaxed">
                  {t.confirmDeleteSheetDesc}
                </p>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-surface-subtle border border-surface-border space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary">{t.sheetDate}</span>
                <span className="font-bold text-ink-primary num-tabular">{date}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary">{t.savedTotalRevenue}</span>
                <MoneyValue sen={savedRevenueSen} className="font-bold text-ink-primary" />
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary">{t.savedTotalCosts}</span>
                <span
                  className={`font-bold num-tabular ${
                    savedCostSen > 0n ? "text-finance-loss" : "text-ink-primary"
                  }`}
                >
                  {savedCostSen > 0n ? "\u2212" : ""}
                  <MoneyValue sen={savedCostSen} />
                </span>
              </div>
            </div>

            {deleteSheetError && (
              <p role="alert" className="text-sm font-semibold text-finance-loss text-center break-words whitespace-normal">
                {deleteSheetError}
              </p>
            )}

            <div className="flex items-stretch gap-2.5 pt-1">
              <button
                type="button"
                autoFocus
                disabled={deletingSheet}
                onClick={() => setShowDeleteSheetModal(false)}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl border border-surface-border hover:bg-surface-subtle btn-tactile text-ink-secondary font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer disabled:opacity-50"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={deletingSheet}
                onClick={handleDeleteSheet}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl bg-danger-cta hover:bg-danger-cta-hover btn-tactile text-danger-cta-ink font-semibold text-sm flex items-center justify-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:ring-finance-loss/60 cursor-pointer disabled:opacity-50"
              >
                {deletingSheet ? t.deleting : t.confirmDeleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Cost Line Confirmation Modal (viewport-bounded with scrollable long notes so actions stay reachable) */}
      {pendingDeleteIndex !== null && costLines[pendingDeleteIndex] && (
        <div
          ref={deleteCostLineModalRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-cost-title"
          aria-describedby="confirm-delete-cost-desc"
          className="fixed inset-0 !mt-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-slide-down focus:outline-none"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingDeleteIndex(null);
          }}
        >
          <div className="w-full max-w-sm max-h-[calc(100dvh-2rem)] flex flex-col bg-surface rounded-2xl p-6 shadow-popover border border-surface-border gap-5 overflow-hidden">
            <div className="flex items-center gap-3.5 shrink-0">
              <div className="w-11 h-11 rounded-xl bg-finance-loss-light border border-finance-loss-border text-finance-loss flex items-center justify-center shrink-0 select-none">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 id="confirm-delete-cost-title" className="text-base font-bold text-ink-primary">
                  {t.confirmDeleteCostLineTitle}
                </h3>
                <p id="confirm-delete-cost-desc" className="text-xs text-ink-muted mt-0.5">
                  {t.confirmDeleteCostLineDesc}
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-subtle border border-surface-border flex flex-col gap-2 min-h-0 flex-1 overflow-hidden">
              <div className="flex items-center justify-between gap-2 shrink-0">
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-surface border border-surface-border text-ink-secondary whitespace-nowrap">
                  {getCategoryLabel(costLines[pendingDeleteIndex].category)}
                </span>
                <span
                  className={`${amountSizeClass(
                    formatDisplayMyr(BigInt(costLines[pendingDeleteIndex].amountSen)),
                    "text-xs",
                    "text-base"
                  )} font-bold text-finance-loss whitespace-nowrap`}
                >
                  <MoneyValue sen={BigInt(costLines[pendingDeleteIndex].amountSen)} />
                </span>
              </div>
              {costLines[pendingDeleteIndex].note && (
                <div className="relative min-h-0 flex-1 flex flex-col">
                  <div
                    ref={deleteCostNoteRef}
                    role="region"
                    tabIndex={deleteCostNoteOverflows ? 0 : undefined}
                    aria-label={t.note}
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      setDeleteCostNoteCanScrollDown(
                        el.scrollTop + el.clientHeight < el.scrollHeight - 2
                      );
                    }}
                    className={`min-h-0 flex-1 max-h-36 overflow-y-auto px-2.5 py-2 rounded-lg bg-surface/75 border border-surface-border/80 text-xs text-ink-secondary break-words whitespace-normal leading-relaxed focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli ${
                      deleteCostNoteOverflows ? "pb-5" : ""
                    }`}
                  >
                    {costLines[pendingDeleteIndex].note}
                  </div>
                  {deleteCostNoteCanScrollDown && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-px bottom-px h-7 rounded-b-lg bg-gradient-to-t from-surface from-45% via-surface/95 to-transparent flex items-end justify-center pb-0.5"
                    >
                      <svg className="w-3 h-3 text-ink-muted/80" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                      </svg>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-stretch gap-2.5 pt-1 shrink-0">
              <button
                type="button"
                autoFocus
                onClick={() => setPendingDeleteIndex(null)}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl border border-surface-border hover:bg-surface-subtle btn-tactile text-ink-secondary font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  handleRemoveCostLine(pendingDeleteIndex);
                  setPendingDeleteIndex(null);
                }}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl bg-danger-cta hover:bg-danger-cta-hover btn-tactile text-danger-cta-ink font-semibold text-sm flex items-center justify-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:ring-finance-loss/60 cursor-pointer"
              >
                {t.confirmDeleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Discard Draft Confirmation Modal (prevents accidental one-tap draft loss beside Save) */}
      {showDiscardDraftModal && (
        <div
          ref={discardDraftModalRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="discard-draft-title"
          aria-describedby="discard-draft-desc"
          className="fixed inset-0 !mt-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-slide-down"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDiscardDraftModal(false);
          }}
        >
          <div className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface rounded-2xl p-6 shadow-popover border border-surface-border space-y-5">
            <div className="space-y-1.5">
              <h3 id="discard-draft-title" className="text-lg font-bold text-ink-primary">
                {t.discardUnsavedTitle}
              </h3>
              <p id="discard-draft-desc" className="text-[0.8125rem] text-ink-muted leading-relaxed">
                {t.discardDraftDesc}
              </p>
            </div>

            <div className="flex items-stretch gap-2.5 pt-1">
              <button
                type="button"
                autoFocus
                onClick={() => setShowDiscardDraftModal(false)}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl border border-surface-border hover:bg-surface-subtle btn-tactile text-ink-secondary font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer"
              >
                {t.keepEditingBtn}
              </button>
              <button
                type="button"
                onClick={handleRevert}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl bg-danger-cta hover:bg-danger-cta-hover btn-tactile text-danger-cta-ink font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:ring-finance-loss/60 cursor-pointer"
              >
                {t.discardChangesBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unsaved Draft Guard Modal (inert background, focus trap, focus return) */}
      {pendingNavigation !== null && (
        <div
          ref={discardModalRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="discard-unsaved-title"
          aria-describedby="discard-unsaved-desc"
          className="fixed inset-0 !mt-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-slide-down"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingNavigation(null);
          }}
        >
          <div className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface rounded-2xl p-6 shadow-popover border border-surface-border space-y-5">
            <div className="space-y-1.5">
              <h3 id="discard-unsaved-title" className="text-lg font-bold text-ink-primary">
                {t.discardUnsavedTitle}
              </h3>
              <p id="discard-unsaved-desc" className="text-[0.8125rem] text-ink-muted leading-relaxed">
                {t.discardUnsavedDesc}
              </p>
            </div>

            <div className="flex items-stretch gap-2.5 pt-1">
              <button
                type="button"
                autoFocus
                onClick={() => setPendingNavigation(null)}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl border border-surface-border hover:bg-surface-subtle btn-tactile text-ink-secondary font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer"
              >
                {t.keepEditingBtn}
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingNavigation;
                  setPendingNavigation(null);
                  if (typeof target.historyDelta === "number") {
                    proceedHistoryNavigation(target.historyDelta);
                  } else {
                    router.push(target.href);
                  }
                }}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl bg-danger-cta hover:bg-danger-cta-hover btn-tactile text-danger-cta-ink font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:ring-finance-loss/60 cursor-pointer"
              >
                {t.discardAndSwitchBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save Confirmation Modal (stays mounted with proactive focus & live status during in-flight Save) */}
      {showConfirmModal && (
        <div
          ref={confirmSaveModalRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          aria-describedby="confirm-modal-desc"
          className="fixed inset-0 !mt-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-slide-down focus:outline-none"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) {
              setSaveModalError(null);
              setShowConfirmModal(false);
            }
          }}
        >
          {/* Persistent non-inert status region outside inner aria-busy card */}
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {saving ? t.saving : ""}
          </span>
          <div
            aria-busy={saving}
            className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface rounded-2xl p-6 shadow-popover border border-surface-border space-y-5"
          >
            <div className="space-y-1">
              <h3 id="confirm-modal-title" className="text-lg font-bold text-ink-primary">
                {t.confirmSaveTitle}
              </h3>
              <p id="confirm-modal-desc" className="text-[0.8125rem] text-ink-muted leading-relaxed">
                {t.confirmSaveDesc}
              </p>
            </div>

            <div className="p-4 rounded-xl bg-surface-subtle border border-surface-border space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary">{t.totalRevenue}</span>
                <span className="font-bold text-ink-primary num-tabular">
                  {totalRevenueSen !== null ? <MoneyValue sen={totalRevenueSen} /> : "—"}
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-ink-secondary">{t.totalCosts}</span>
                <span
                  className={`font-bold num-tabular ${
                    totalCostSen > 0n ? "text-finance-loss" : "text-ink-primary"
                  }`}
                >
                  {totalCostSen > 0n ? "\u2212" : ""}
                  <MoneyValue sen={totalCostSen} />
                </span>
              </div>
              <div className="pt-2.5 border-t border-surface-border flex justify-between text-base">
                <span className="font-bold text-ink-primary">{t.grossProfit}</span>
                <span
                  className={`font-bold num-tabular ${
                    grossProfitSen !== null && grossProfitSen >= 0n ? "text-finance-profit" : "text-finance-loss"
                  }`}
                >
                  {grossProfitSen !== null ? <MoneyValue sen={grossProfitSen} /> : "—"}
                </span>
              </div>
            </div>

            {saveModalError && (
              <p role="alert" className="text-sm font-semibold text-finance-loss text-center break-words whitespace-normal">
                {saveModalError}
              </p>
            )}

            <div className="flex items-stretch gap-2.5 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setSaveModalError(null);
                  setShowConfirmModal(false);
                }}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl border border-surface-border hover:bg-surface-subtle btn-tactile text-ink-secondary font-semibold text-sm flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-broccoli cursor-pointer disabled:opacity-50"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  confirmSaveModalRef.current?.focus();
                  const ok = await handleSave();
                  if (ok) {
                    setSaveModalError(null);
                    setShowConfirmModal(false);
                  }
                }}
                className="flex-1 min-h-[48px] px-3 py-2 text-center leading-snug rounded-xl bg-brand-cta hover:bg-brand-cta-hover btn-tactile text-brand-cta-ink font-semibold text-sm flex items-center justify-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:ring-brand-broccoli cursor-pointer disabled:opacity-50"
              >
                {saving ? t.saving : t.confirmSaveBtn}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
