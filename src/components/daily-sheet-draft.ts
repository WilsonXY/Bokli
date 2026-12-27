import { isOtherNoteMissing, type CostCategory } from "@/lib/vocab";
import {
  CostLineAmountOverflowError,
  costLineIdentityKey,
  groupCostLines,
  type CostLineGroup,
} from "@/lib/cost-line-group";

export interface CostLineItem {
  id?: number;
  ids?: number[];
  category: CostCategory;
  amountSen: number;
  note?: string | null;
  clientId?: string;
  amountInput?: string;
  paidFromCash?: boolean;
}

export function normalizeNote(note?: unknown): string {
  if (typeof note !== "string") {
    return "";
  }
  return note.trim();
}

export function findMissingOtherNoteIndex(
  lines: Pick<CostLineItem, "category" | "note">[]
): number {
  return lines.findIndex(
    (line) => isOtherNoteMissing(line.category, line.note)
  );
}

export function findZeroCostLineIndex(
  lines: Pick<CostLineItem, "amountSen">[]
): number {
  return lines.findIndex((line) => line.amountSen <= 0);
}

export function areIdsEqual(a?: number[], b?: number[]): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  const sortedA = [...listA].sort((x, y) => x - y);
  const sortedB = [...listB].sort((x, y) => x - y);
  return sortedA.every((val, idx) => val === sortedB[idx]);
}

export function getCostLineKey(line: CostLineItem, fallbackIndex?: number): string {
  if (line.id !== undefined) return `cost-line-${line.id}`;
  if (line.ids && line.ids.length > 0) return `cost-line-${line.ids.slice().sort((a, b) => a - b).join("-")}`;
  if (line.clientId) return `cost-line-${line.clientId}`;
  const norm = normalizeNote(line.note);
  if (norm) return `cost-line-${line.category}-${norm}`;
  return `cost-line-${line.category}-${fallbackIndex ?? "new"}`;
}

export function senToDecimalStr(sen: number): string {
  if (!sen) return "";
  const ringgit = Math.floor(sen / 100);
  const cents = (sen % 100).toString().padStart(2, "0");
  return cents === "00" ? `${ringgit}` : `${ringgit}.${cents}`;
}

export function paidFromCashSen(lines: Pick<CostLineItem, "amountSen" | "paidFromCash">[]): bigint {
  return lines.reduce((acc, line) => (line.paidFromCash ? acc + BigInt(line.amountSen) : acc), 0n);
}

export function cashLeftInput(cashRevenueSen: number, lines: CostLineItem[]): string {
  return senToDecimalStr(Number(BigInt(cashRevenueSen) - paidFromCashSen(lines)));
}

function extractCostLineIds(line: CostLineItem): number[] {
  return [
    ...(line.ids ?? []),
    ...(line.id !== undefined && (!line.ids || !line.ids.includes(line.id)) ? [line.id] : []),
  ];
}

// Folds a merged group back into one form row: first-seen category/note/position,
// exact summed amount, every underlying id once (so deleting the row drops the
// whole group), and the first clientId that exists.
function toMergedCostLine(group: CostLineGroup<CostLineItem>): CostLineItem {
  const first = group.members[0];
  const ids: number[] = [];
  for (const member of group.members) {
    for (const id of extractCostLineIds(member)) {
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return {
    category: first.category,
    note: first.note,
    amountSen: group.amountSen,
    amountInput: senToDecimalStr(group.amountSen),
    ids,
    clientId: group.members.find((m) => m.clientId !== undefined)?.clientId,
    paidFromCash: group.paidFromCash,
  };
}

// Merges the draft by the shared Cost Line identity (groupCostLines). Rows with
// amount <= 0 are unsaved drafts: they are never merged and keep their position,
// so the save gate can flag them. A row that is not merged is returned as the
// same object, so its in-progress input is untouched. Throws
// CostLineAmountOverflowError (index into `lines`) instead of clamping.
export function consolidateCostLines(lines: CostLineItem[]): CostLineItem[] {
  const positiveIdx: number[] = [];
  lines.forEach((line, i) => {
    if (line.amountSen > 0) positiveIdx.push(i);
  });

  let groups: CostLineGroup<CostLineItem>[];
  try {
    groups = groupCostLines(positiveIdx.map((i) => lines[i]));
  } catch (err) {
    if (err instanceof CostLineAmountOverflowError) {
      throw new CostLineAmountOverflowError(positiveIdx[err.index], err.message);
    }
    throw err;
  }

  const groupAt = new Map<number, CostLineGroup<CostLineItem>>();
  for (const group of groups) groupAt.set(positiveIdx[group.indexes[0]], group);

  const result: CostLineItem[] = [];
  lines.forEach((line, i) => {
    if (line.amountSen <= 0) {
      result.push(line);
      return;
    }
    const group = groupAt.get(i);
    if (!group) return;
    result.push(group.members.length === 1 ? line : toMergedCostLine(group));
  });
  return result;
}

function normalizeLoadedCostLine(line: CostLineItem): CostLineItem {
  return {
    category: line.category,
    note: normalizeNote(line.note) || null,
    amountSen: line.amountSen,
    amountInput: line.amountInput ?? senToDecimalStr(line.amountSen),
    ids: extractCostLineIds(line),
    clientId: line.clientId,
    paidFromCash: line.paidFromCash,
  };
}

export function mergeCostLines(lines: CostLineItem[]): CostLineItem[] {
  return consolidateCostLines(lines.map(normalizeLoadedCostLine));
}

// Non-throwing consolidate for draft paths (add, expand, save): on overflow
// the draft is kept exactly as-is (never merged, never clamped) and the index of
// the row that could not be merged is reported; the save gate then blocks it.
export function tryConsolidateCostLines(lines: CostLineItem[]): {
  lines: CostLineItem[];
  overflowIndex: number | null;
} {
  try {
    return { lines: consolidateCostLines(lines), overflowIndex: null };
  } catch (err) {
    if (err instanceof CostLineAmountOverflowError) {
      return { lines, overflowIndex: err.index };
    }
    throw err;
  }
}

export function consolidateCostLinesForSave(lines: CostLineItem[]): {
  lines: CostLineItem[];
  amountErrorIndex: number | null;
} {
  const result = tryConsolidateCostLines(lines);
  if (result.overflowIndex !== null) {
    return { lines: result.lines, amountErrorIndex: result.overflowIndex };
  }
  const zeroIdx = findZeroCostLineIndex(result.lines);
  return { lines: result.lines, amountErrorIndex: zeroIdx === -1 ? null : zeroIdx };
}

const NEW_COST_LINE_CATEGORY: CostCategory = "restock";

function isUntouchedCostLinePlaceholder(line: CostLineItem): boolean {
  return (
    line.amountSen <= 0 &&
    (line.amountInput ?? "").trim() === "" &&
    (line.note ?? "").trim() === "" &&
    line.category === NEW_COST_LINE_CATEGORY &&
    !line.paidFromCash
  );
}

export function createNewCostLine(
  costLines: CostLineItem[],
  newLineFactory?: () => CostLineItem
): { lines: CostLineItem[]; expandedIndex: number; reopenedPartial: boolean } {
  const consolidated = tryConsolidateCostLines(costLines).lines;
  // Drop only an untouched empty row; a partly entered one (category, note
  // or typed amount chosen) is kept and reopened instead of adding another
  const kept = consolidated.filter((line) => !isUntouchedCostLinePlaceholder(line));
  const partialIdx = kept.findIndex((line) => line.amountSen <= 0);
  if (partialIdx !== -1) {
    return { lines: kept, expandedIndex: partialIdx, reopenedPartial: true };
  }
  const newLine: CostLineItem = newLineFactory
    ? newLineFactory()
    : {
        clientId: `line-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        category: NEW_COST_LINE_CATEGORY,
        amountSen: 0,
        amountInput: "",
        note: "",
        ids: [],
      };
  return {
    lines: [...kept, newLine],
    expandedIndex: kept.length,
    reopenedPartial: false,
  };
}

export function findConsolidatedLineIndex(
  targetLine: CostLineItem,
  consolidated: CostLineItem[]
): number {
  if (targetLine.clientId) {
    const idx = consolidated.findIndex((l) => l.clientId === targetLine.clientId);
    if (idx !== -1) return idx;
  }

  const refIdx = consolidated.indexOf(targetLine);
  if (refIdx !== -1) return refIdx;

  if (targetLine.id !== undefined) {
    const idIdx = consolidated.findIndex((l) => l.id === targetLine.id);
    if (idIdx !== -1) return idIdx;
  }

  if (targetLine.amountSen > 0) {
    if (targetLine.id !== undefined) {
      const mergedWithIdIdx = consolidated.findIndex(
        (l) => l.ids && l.ids.includes(targetLine.id!)
      );
      if (mergedWithIdIdx !== -1) return mergedWithIdIdx;
    }
    if (targetLine.ids && targetLine.ids.length > 0) {
      const mergedWithIdsIdx = consolidated.findIndex(
        (l) => l.ids && l.ids.some((id) => targetLine.ids!.includes(id))
      );
      if (mergedWithIdsIdx !== -1) return mergedWithIdsIdx;
    }

    const targetKey = costLineIdentityKey(targetLine);
    const keyIdx = consolidated.findIndex(
      (l) => l.amountSen > 0 && costLineIdentityKey(l) === targetKey
    );
    if (keyIdx !== -1) return keyIdx;
  }

  return consolidated.findIndex(
    (l) =>
      l.category === targetLine.category &&
      l.amountSen === targetLine.amountSen &&
      normalizeNote(l.note) === normalizeNote(targetLine.note)
  );
}

export function toggleCostLineExpansion(
  lines: CostLineItem[],
  clickedIndex: number,
  currentExpandedIndex: number | null,
  options?: {
    noteErrorIndex?: number | null;
    costAmountErrorIndex?: number | null;
  }
): {
  lines: CostLineItem[];
  expandedIndex: number | null;
  noteErrorIndex: number | null;
  costAmountErrorIndex: number | null;
} {
  const clickedLine = lines[clickedIndex];
  if (!clickedLine) {
    return {
      lines,
      expandedIndex: currentExpandedIndex,
      noteErrorIndex: options?.noteErrorIndex ?? null,
      costAmountErrorIndex: options?.costAmountErrorIndex ?? null,
    };
  }

  const { lines: consolidated, overflowIndex } = tryConsolidateCostLines(lines);
  if (overflowIndex !== null) {
    return {
      lines,
      expandedIndex: currentExpandedIndex === clickedIndex ? null : clickedIndex,
      noteErrorIndex: options?.noteErrorIndex ?? null,
      costAmountErrorIndex: options?.costAmountErrorIndex ?? null,
    };
  }

  let noteErrorIndex: number | null = null;
  if (options?.noteErrorIndex !== undefined && options.noteErrorIndex !== null) {
    const errLine = lines[options.noteErrorIndex];
    if (errLine) {
      const newIdx = findConsolidatedLineIndex(errLine, consolidated);
      if (
        newIdx !== -1 &&
        isOtherNoteMissing(consolidated[newIdx].category, consolidated[newIdx].note)
      ) {
        noteErrorIndex = newIdx;
      }
    }
  }

  let costAmountErrorIndex: number | null = null;
  if (options?.costAmountErrorIndex !== undefined && options.costAmountErrorIndex !== null) {
    const errLine = lines[options.costAmountErrorIndex];
    if (errLine) {
      const newIdx = findConsolidatedLineIndex(errLine, consolidated);
      if (newIdx !== -1 && consolidated[newIdx].amountSen <= 0) {
        costAmountErrorIndex = newIdx;
      }
    }
  }

  const clickedKey = costLineIdentityKey(clickedLine);
  const wasMergedAway =
    clickedLine.amountSen > 0 &&
    lines.slice(0, clickedIndex).some(
      (l) => l.amountSen > 0 && costLineIdentityKey(l) === clickedKey
    );

  const targetIdx = findConsolidatedLineIndex(clickedLine, consolidated);

  let nextExpandedIndex: number | null;
  if (wasMergedAway) {
    nextExpandedIndex = targetIdx !== -1 ? targetIdx : null;
  } else {
    const wasExpanded = currentExpandedIndex === clickedIndex;
    nextExpandedIndex = wasExpanded ? null : (targetIdx !== -1 ? targetIdx : null);
  }

  return {
    lines: consolidated,
    expandedIndex: nextExpandedIndex,
    noteErrorIndex,
    costAmountErrorIndex,
  };
}

export type DraftField = "cash" | "tng" | "costLines";

export function rebaseCostLinesAfterSave(
  localLines: CostLineItem[],
  savedLines: CostLineItem[],
  touchedDuringSave: boolean
): CostLineItem[] {
  if (!touchedDuringSave) return savedLines;

  const claimed = new Set<number>();
  return localLines.map((line) => {
    const matchIdx = savedLines.findIndex(
      (saved, i) =>
        !claimed.has(i) &&
        saved.category === line.category &&
        saved.amountSen === line.amountSen &&
        Boolean(saved.paidFromCash) === Boolean(line.paidFromCash) &&
        normalizeNote(saved.note) === normalizeNote(line.note)
    );
    if (matchIdx === -1) {
      return line;
    }
    claimed.add(matchIdx);
    return { ...line, id: savedLines[matchIdx].id, ids: savedLines[matchIdx].ids };
  });
}


export interface DraftFigures {
  updatedAt: string | null;
  cashInput: string;
  tngInput: string;
  costLines: CostLineItem[];
}

export interface DailySheetDraft extends DraftFigures {
  date: string;
  baseline: DraftFigures;
  unconfirmedKey: string | null;
  touchedDuringSave: ReadonlySet<DraftField> | null;
  /**
   * Edited at all since `date` loaded, was saved or was reverted. A refresh then only
   * updates the baseline: "unsaved" alone misses an edit that lands back on the
   * baseline (retyping "12.50" over "12.5").
   */
  touched: boolean;
}

export type DraftEvent =
  | { type: "edited"; field: "cash" | "tng"; value: string }
  | { type: "edited"; field: "costLines"; lines: CostLineItem[] | ((lines: CostLineItem[]) => CostLineItem[]) }
  /** Saving or opening a row merged the rows: not an edit by the Operator. */
  | { type: "tidied"; costLines: CostLineItem[] }
  | { type: "saveStarted" }
  | { type: "saveEnded" }
  | { type: "sent"; date: string; updatedAt: string | null; unconfirmedKey: string | null }
  | { type: "saved"; date: string; snapshot: DraftFigures }
  | { type: "deleted"; date: string }
  | { type: "loaded"; date: string; snapshot: DraftFigures }
  | { type: "reverted" };

export function newDraft(date: string, snapshot: DraftFigures): DailySheetDraft {
  return { date, ...snapshot, baseline: snapshot, unconfirmedKey: null, touchedDuringSave: null, touched: false };
}

export function isDraftModified(draft: DraftFigures & { baseline: DraftFigures }): boolean {
  const { baseline } = draft;
  if (draft.cashInput.trim() !== baseline.cashInput.trim()) return true;
  if (draft.tngInput.trim() !== baseline.tngInput.trim()) return true;
  if (draft.costLines.length !== baseline.costLines.length) return true;
  return draft.costLines.some((curr, i) => {
    const base = baseline.costLines[i];
    return (
      curr.category !== base.category ||
      curr.amountSen !== base.amountSen ||
      Boolean(curr.paidFromCash) !== Boolean(base.paidFromCash) ||
      normalizeNote(curr.note) !== normalizeNote(base.note) ||
      !areIdsEqual(curr.ids, base.ids)
    );
  });
}

export function loadKeepsDraft(draft: DailySheetDraft, date: string): boolean {
  return date === draft.date && (draft.touched || isDraftModified(draft));
}

export function draftReducer(draft: DailySheetDraft, event: DraftEvent): DailySheetDraft {
  switch (event.type) {
    case "edited": {
      const touchedDuringSave = draft.touchedDuringSave && new Set(draft.touchedDuringSave).add(event.field);
      const next = { ...draft, touched: true, touchedDuringSave };
      if (event.field !== "costLines") return { ...next, [event.field === "cash" ? "cashInput" : "tngInput"]: event.value };
      const { lines } = event;
      return { ...next, costLines: typeof lines === "function" ? lines(draft.costLines) : lines };
    }
    case "tidied":
      return { ...draft, costLines: event.costLines };
    case "saveStarted":
      return { ...draft, touchedDuringSave: new Set() };
    case "saveEnded":
      return { ...draft, touchedDuringSave: null };
    case "sent":
      return event.date === draft.date ? { ...draft, updatedAt: event.updatedAt, unconfirmedKey: event.unconfirmedKey } : draft;
    case "saved": {
      if (event.date !== draft.date) return { ...draft, touchedDuringSave: null };
      const touched = draft.touchedDuringSave ?? new Set<DraftField>();
      const { snapshot } = event;
      return {
        ...draft,
        baseline: snapshot,
        updatedAt: snapshot.updatedAt,
        cashInput: touched.has("cash") ? draft.cashInput : snapshot.cashInput,
        tngInput: touched.has("tng") ? draft.tngInput : snapshot.tngInput,
        costLines: rebaseCostLinesAfterSave(draft.costLines, snapshot.costLines, touched.has("costLines")),
        touchedDuringSave: null,
        touched: touched.size > 0,
      };
    }
    case "deleted":
      return event.date === draft.date ? newDraft(draft.date, { updatedAt: null, cashInput: "", tngInput: "", costLines: [] }) : draft;
    case "loaded":
      return loadKeepsDraft(draft, event.date)
        ? { ...draft, baseline: event.snapshot }
        : { ...newDraft(event.date, event.snapshot), touchedDuringSave: draft.touchedDuringSave };
    case "reverted":
      // Back on the saved figures: nothing typed is left for a refresh to keep.
      // touchedDuringSave is left alone: Discard is disabled while a save is in flight.
      return { ...draft, ...draft.baseline, unconfirmedKey: null, touched: false };
  }
}
