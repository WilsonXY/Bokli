import type { BusinessDate } from "@/lib/datetime";
import { describe, expect, it } from "vitest";
import * as sheetDraft from "./daily-sheet-draft";
import { plainSen, type PlainSen } from "@/lib/plain-sen";

const { cashLeftInput, consolidateCostLines, createNewCostLine, draftReducer, isDraftModified, newDraft, paidFromCashSen, rebaseCostLinesAfterSave, toggleCostLineExpansion } = plainSen(sheetDraft);
type CostLineItem = PlainSen<sheetDraft.CostLineItem>;
type DailySheetDraft = PlainSen<sheetDraft.DailySheetDraft>;
type DraftEvent = PlainSen<sheetDraft.DraftEvent>;

const day = "2026-05-15";
const line = (amountSen: number, note?: string, id?: number): CostLineItem =>
  ({ category: "restock", amountSen, note, ...(id ? { id, ids: [id] } : {}) });
const loaded = newDraft(day, { updatedAt: "v1", cashInput: "100.00", tngInput: "20.00", costLines: [line(500, "ice", 1)] });
const run = (...events: DraftEvent[]) => events.reduce(draftReducer, loaded);
const snapshot = (cashInput: string, tngInput: string, costLines: CostLineItem[], updatedAt: string | null = "v2") => ({ updatedAt, cashInput, tngInput, costLines });

describe("a save in flight", () => {
  it("takes the saved figures when she typed nothing meanwhile", () => {
    const saved = snapshot("120.00", "20.00", [line(500, "ice", 1)]);
    const draft = run(
      { type: "edited", field: "cash", value: "120" },
      { type: "saveStarted" },
      { type: "saved", date: day, snapshot: saved },
      { type: "saveEnded" },
    );
    expect(draft).toMatchObject({ ...saved, baseline: saved, touchedDuringSave: null });
    expect(isDraftModified(draft)).toBe(false);
  });

  it("keeps what she typed during the flight and shows it as unsaved", () => {
    const saved = snapshot("120.00", "20.00", [line(500, "ice", 1)]);
    const draft = run(
      { type: "edited", field: "cash", value: "120" },
      { type: "saveStarted" },
      { type: "edited", field: "tng", value: "25" },
      { type: "saved", date: day, snapshot: saved },
    );
    expect(draft).toMatchObject({ cashInput: "120.00", tngInput: "25", baseline: saved });
    expect(isDraftModified(draft)).toBe(true);
  });

  it("keeps a Cost Line edited mid-flight and gives unchanged rows their saved ids", () => {
    const saved = snapshot("100.00", "20.00", [line(500, "ice", 1), line(300, "gas", 2)]);
    const draft = run(
      { type: "lineAdded", lines: [line(500, "ice", 1), line(300, "gas")], expandedIndex: 1 },
      { type: "saveStarted" },
      { type: "lineEdited", index: 1, patch: { amountSen: 350 } },
      { type: "saved", date: day, snapshot: saved },
    );
    expect(draft.costLines).toEqual([line(500, "ice", 1), line(350, "gas")]);
    expect(isDraftModified(draft)).toBe(true);
  });

  it("leaves the draft alone when she moved to another date before it returned", () => {
    const next = snapshot("", "", []);
    const draft = run(
      { type: "saveStarted" },
      { type: "loaded", date: "2026-05-16", snapshot: next },
      { type: "saved", date: day, snapshot: snapshot("999.00", "0.00", []) },
    );
    expect(draft).toMatchObject({ date: "2026-05-16", ...next, baseline: next, touchedDuringSave: null });
  });

  it("ends without a save: the touched window closes and the draft stays", () => {
    const draft = run({ type: "saveStarted" }, { type: "edited", field: "cash", value: "7" }, { type: "saveEnded" });
    expect(draft).toMatchObject({ cashInput: "7", touchedDuringSave: null });
  });

  it("does not count the save gate tidying the rows as her edit", () => {
    const draft = run({ type: "saveStarted" }, { type: "saveChecked", costLines: [line(500, "ice", 1)], error: null });
    expect(draft.touched).toBe(false);
    expect(draft.touchedDuringSave).toEqual(new Set());
  });
});

describe("new page data", () => {
  it("after a save, a refresh keeps her retyped formatting", () => {
    const saved = snapshot("120.00", "20.00", [line(500, "ice", 1)]);
    const draft = run(
      { type: "edited", field: "cash", value: "120" },
      { type: "saveStarted" },
      { type: "saved", date: day, snapshot: saved },
      { type: "saveEnded" },
      { type: "edited", field: "cash", value: "120.0" },
      { type: "loaded", date: day, snapshot: saved },
    );
    expect(draft).toMatchObject({ cashInput: "120.0", baseline: saved });
  });

  it("keeps the in-flight window open when the same day reloads mid-save", () => {
    const saved = snapshot("100.00", "20.00", [line(500, "ice", 1)]);
    const draft = run(
      { type: "saveStarted" },
      { type: "loaded", date: day, snapshot: loaded.baseline },
      { type: "edited", field: "tng", value: "30" },
      { type: "saved", date: day, snapshot: saved },
    );
    expect(draft).toMatchObject({ tngInput: "30", baseline: saved });
  });

  const fresh = snapshot("130.00", "20.00", [line(500, "ice", 1)]);

  it("replaces an untouched draft", () => {
    expect(run({ type: "loaded", date: day, snapshot: fresh })).toMatchObject({ ...fresh, baseline: fresh });
  });

  it("replaces a draft she saved and has not touched since", () => {
    const draft = run(
      { type: "edited", field: "cash", value: "120" },
      { type: "saveStarted" },
      { type: "saved", date: day, snapshot: snapshot("120", "20", [line(500, "ice", 1)]) },
      { type: "saveEnded" },
      { type: "loaded", date: day, snapshot: fresh },
    );
    expect(draft).toMatchObject({ ...fresh, baseline: fresh });
    expect(isDraftModified(draft)).toBe(false);
  });

  it("keeps what she typed during a save, even when it matches the saved figure", () => {
    const draft = run(
      { type: "edited", field: "cash", value: "120" },
      { type: "saveStarted" },
      { type: "edited", field: "cash", value: "120.0" },
      { type: "saved", date: day, snapshot: snapshot("120.0", "20", [line(500, "ice", 1)]) },
      { type: "saveEnded" },
      { type: "loaded", date: day, snapshot: fresh },
    );
    expect(draft).toMatchObject({ cashInput: "120.0", baseline: fresh });
  });

  it("only moves the baseline under a draft she has touched", () => {
    const draft = run({ type: "edited", field: "tng", value: "21" }, { type: "loaded", date: day, snapshot: fresh });
    expect(draft).toMatchObject({ cashInput: "100.00", tngInput: "21", baseline: fresh });
  });

  it("keeps a retyped value even when it equals the saved one", () => {
    const draft = run({ type: "edited", field: "cash", value: "100.0" }, { type: "loaded", date: day, snapshot: fresh });
    expect(draft.cashInput).toBe("100.0");
  });

  it("reloads on a date change, edits or not", () => {
    const other = snapshot("1.00", "2.00", []);
    const draft = run({ type: "edited", field: "cash", value: "5" }, { type: "loaded", date: "2026-05-16", snapshot: other });
    expect(draft).toMatchObject({ date: "2026-05-16", ...other, touched: false });
  });
});

describe("delete and revert", () => {
  it("empties the day after a delete", () => {
    const draft = run({ type: "edited", field: "cash", value: "5" }, { type: "deleted", date: day });
    expect(draft).toEqual<DailySheetDraft>(newDraft(day, snapshot("", "", [], null)));
  });

  it("ignores a delete that returns after she moved to another date", () => {
    const moved = run({ type: "loaded", date: "2026-05-16", snapshot: snapshot("1.00", "0.00", []) });
    expect(draftReducer(moved, { type: "deleted", date: day })).toBe(moved);
  });

  it("reverts to the last saved figures", () => {
    const draft = run(
      { type: "edited", field: "cash", value: "5" },
      { type: "lineRemoved", index: 0 },
      { type: "reverted" },
    );
    expect(draft).toMatchObject({ cashInput: "100.00", costLines: [line(500, "ice", 1)] });
    expect(isDraftModified(draft)).toBe(false);
  });

  it("lets a refresh after Discard show the new figures: nothing typed is left to keep", () => {
    const fresh = snapshot("130.00", "20.00", [line(500, "ice", 1)]);
    const draft = run(
      { type: "edited", field: "cash", value: "5" },
      { type: "reverted" },
      { type: "loaded", date: day, snapshot: fresh },
    );
    expect(draft).toMatchObject({ cashInput: "130.00", baseline: fresh });
  });
});

describe("the version of the day the draft is based on", () => {
  const otherDevice = snapshot("130.00", "20.00", [line(500, "ice", 1)], "v2");
  const load: DraftEvent = { type: "loaded", date: day, snapshot: otherDevice };
  const typed: DraftEvent = { type: "edited", field: "cash", value: "5" };

  it("stays on the figures she saw when a refresh keeps what she typed, so the refresh cannot make an outdated save work", () => {
    expect(run(typed, load)).toMatchObject({ cashInput: "5", updatedAt: "v1", baseline: { updatedAt: "v2" } });
  });

  it("moves once the other device's figures are on screen", () => {
    expect(run(load).updatedAt).toBe("v2");
    expect(run(typed, load, { type: "reverted" })).toMatchObject({ cashInput: "130.00", updatedAt: "v2" });
  });

  it("remembers a save of unknown outcome until other figures are on screen", () => {
    const sent: DraftEvent = { type: "sent", date: day, updatedAt: "v1", unconfirmedKey: "k" };
    expect(run(typed, sent, load)).toMatchObject({ updatedAt: "v1", unconfirmedKey: "k" });
    expect(run(typed, sent, load, { type: "reverted" })).toMatchObject({ updatedAt: "v2", unconfirmedKey: null });
    expect(run(typed, sent, { type: "sent", date: day, updatedAt: "v2", unconfirmedKey: null })).toMatchObject({ updatedAt: "v2", unconfirmedKey: null });
    expect(run({ ...sent, date: "2026-05-16" })).toBe(loaded);
  });

  it("follows her own save, also when she typed during it, and her own delete", () => {
    const saved: DraftEvent = { type: "saved", date: day, snapshot: otherDevice };
    expect(run({ type: "saveStarted" }, typed, saved)).toMatchObject({ cashInput: "5", updatedAt: "v2" });
    expect(run({ type: "deleted", date: day }).updatedAt).toBeNull();
  });
});

describe("Cost Lines paid from today's cash", () => {
  const paid = (amountSen: number, note?: string, id?: number): CostLineItem => ({ ...line(amountSen, note, id), paidFromCash: true });

  it("works out Cash Left from the whole Cash Revenue stored, so no total has to add a cost back and no second figure can disagree", () => {
    expect(paidFromCashSen([paid(8000), line(5000, "gas"), paid(50, "ice")])).toBe(8050n);
    expect(cashLeftInput(50000, [paid(8000), line(5000, "gas")])).toBe("420");
    expect(cashLeftInput(50000, [line(8000)])).toBe("500");
    expect(cashLeftInput(8000, [paid(8000)])).toBe("");
  });

  it("counts ticking the box as an unsaved change, and unticking it as none", () => {
    const tick = (paidFromCash: boolean): DraftEvent => ({ type: "lineEdited", index: 0, patch: { paidFromCash } });
    expect(isDraftModified(run(tick(true)))).toBe(true);
    expect(isDraftModified(run(tick(true), tick(false)))).toBe(false);
  });

  it("merges a ticked line only with ticked lines, on save and on opening a row", () => {
    const lines = [paid(5000, "veg", 1), line(2000, "veg", 2), paid(3000, "veg", 3)];
    const shape = (l: CostLineItem) => [l.amountSen, Boolean(l.paidFromCash), l.ids];
    const merged = [[8000, true, [1, 3]], [2000, false, [2]]];
    expect(consolidateCostLines(lines).map(shape)).toEqual(merged);
    expect(toggleCostLineExpansion(lines, 1, null)).toMatchObject({ expandedIndex: 1 });
    expect(toggleCostLineExpansion(lines, 2, null)).toMatchObject({ expandedIndex: 0 });
  });

  it("opens the unticked line, not its ticked twin, when both exist", () => {
    const lines = [paid(5000, "veg"), line(2000, "veg"), line(1000, "veg")];
    expect(toggleCostLineExpansion(lines, 2, null)).toMatchObject({ expandedIndex: 1 });
  });

  it("does not give a line ticked during the save the id of the unticked one", () => {
    const [local] = rebaseCostLinesAfterSave([paid(500, "ice")], [line(500, "ice", 7)], true);
    expect(local.ids).toBeUndefined();
  });

  it("keeps a new line whose only entry is the tick", () => {
    const blank: CostLineItem = { category: "restock", amountSen: 0, amountInput: "", note: "", ids: [] };
    expect(createNewCostLine([{ ...blank, paidFromCash: true }])).toMatchObject({ reopenedPartial: true, expandedIndex: 0 });
    expect(createNewCostLine([blank])).toMatchObject({ reopenedPartial: false });
  });
});

describe("the question, the open row and the error markers", () => {
  const restock = line(8000, "veg", 1);
  const gas = line(2000, "gas", 2);
  const other: CostLineItem = { category: "other", amountSen: 1250, note: "ice", id: 3, ids: [3] };
  const three = snapshot("100", "20", [restock, gas, other], "v1");
  const nothing = { pendingDeleteIndex: null, expandedIndex: null, noteErrorIndex: null, costAmountErrorIndex: null };
  const pointingAt = (index: number): DailySheetDraft =>
    ({ ...newDraft(day, three), pendingDeleteIndex: index, expandedIndex: index, noteErrorIndex: index, costAmountErrorIndex: index });
  const from = (draft: DailySheetDraft, ...events: DraftEvent[]) => events.reduce(draftReducer, draft);
  const load = (costLines: CostLineItem[], cash = "100", date: BusinessDate = day): DraftEvent => ({ type: "loaded", date, snapshot: snapshot(cash, "20", costLines) });

  it("let go of the line when a refresh brings different rows", () => {
    expect(from(pointingAt(0), load([gas, other]))).toMatchObject({ ...nothing, costLines: [gas, other] });
  });

  it("open the only row a refresh leaves, or its unfinished one, and nothing else", () => {
    expect(from(pointingAt(2), load([gas]))).toMatchObject({ ...nothing, expandedIndex: 0 });
    expect(from(pointingAt(0), load([gas, line(0)]))).toMatchObject({ ...nothing, expandedIndex: 1 });
  });

  it("stay put when a refresh brings the same figures, also under new ids", () => {
    const at1 = { pendingDeleteIndex: 1, expandedIndex: 1, noteErrorIndex: 1, costAmountErrorIndex: 1 };
    const resaved = [restock, gas, other].map((l, i) => ({ ...l, id: 11 + i, ids: [11 + i] }));
    expect(from(pointingAt(1), load([restock, gas, other]))).toMatchObject(at1);
    expect(from(pointingAt(1), load(resaved))).toMatchObject({ ...at1, costLines: resaved });
    expect(from(newDraft(day, snapshot("100", "20", [gas])), { type: "rowToggled", index: 0 }, load([gas])).expandedIndex).toBeNull();
  });

  it("let go on another date, even one with the same figures", () => {
    expect(from(pointingAt(1), load([restock, gas, other], "100", "2026-05-16"))).toMatchObject(nothing);
  });

  it("stay on her rows when a refresh keeps what she typed", () => {
    const draft = from(pointingAt(1), { type: "edited", field: "cash", value: "5" }, load([gas]));
    expect(draft).toMatchObject({ pendingDeleteIndex: 1, expandedIndex: 1, costLines: [restock, gas, other] });
  });

  it("let go when a save returns different rows, and stay when it returns the same ones", () => {
    const saved = (costLines: CostLineItem[]): DraftEvent => ({ type: "saved", date: day, snapshot: snapshot("100", "20", costLines) });
    expect(from(pointingAt(0), { type: "saveStarted" }, saved([other, gas, restock]))).toMatchObject(nothing);
    expect(from(pointingAt(1), { type: "saveStarted" }, saved([restock, gas, other]))).toMatchObject({ expandedIndex: 1, pendingDeleteIndex: 1 });
  });

  it("keep the same line open after Discard, wherever it is in the saved rows", () => {
    const removedThenOpened = from(newDraft(day, three), { type: "lineRemoved", index: 0 }, { type: "rowToggled", index: 0 });
    expect(removedThenOpened.expandedIndex).toBe(0);
    expect(from(removedThenOpened, { type: "reverted" })).toMatchObject({ ...nothing, expandedIndex: 1 });
    expect(from(newDraft(day, three), { type: "lineEdited", index: 2, patch: { amountSen: 0, note: "" } }, { type: "reverted" }).expandedIndex).toBe(2);
  });

  it("close on Discard when another device saved since, as its rows cannot be matched to hers", () => {
    const resaved = [gas, restock, other].map((l, i) => ({ ...l, id: 11 + i, ids: [11 + i] }));
    const draft = from(pointingAt(1), { type: "lineEdited", index: 1, patch: { amountSen: 1 } }, load(resaved));
    expect(draft.expandedIndex).toBe(1);
    expect(from(draft, { type: "reverted" })).toMatchObject({ ...nothing, costLines: resaved });
  });

  it("close when the check before saving passes, and leave rows a refresh just brought", () => {
    expect(from(pointingAt(1), load([gas, other], "90"), { type: "saveChecked", error: null })).toMatchObject({ ...nothing, costLines: [gas, other] });
  });

  it("close a line that Discard throws away", () => {
    const added = from(newDraft(day, three), { type: "lineRemoved", index: 0 }, { type: "lineAdded", lines: [gas, other, line(0)], expandedIndex: 2 });
    expect(added.expandedIndex).toBe(2);
    expect(from(added, { type: "reverted" }).expandedIndex).toBeNull();
  });

  it("follow the open row when a line above it is removed, and close with their own line", () => {
    expect(from(pointingAt(2), { type: "lineRemoved", index: 0 })).toMatchObject({ ...nothing, expandedIndex: 1 });
    expect(from(pointingAt(1), { type: "lineRemoved", index: 1 })).toMatchObject(nothing);
    expect(from(pointingAt(0), { type: "lineRemoved", index: 2 })).toMatchObject({ ...nothing, expandedIndex: 0 });
  });

  it("follow their lines when opening a row merges the rows", () => {
    const unnamed: CostLineItem = { category: "other", amountSen: 1250, note: "" };
    const draft = from(
      newDraft(day, three),
      { type: "saveChecked", costLines: [gas, line(300, "gas"), unnamed, restock], error: { index: 2, field: "note" } },
      { type: "rowToggled", index: 3 },
    );
    expect(draft.costLines.map((l) => l.amountSen)).toEqual([2300, 1250, 8000]);
    expect(draft).toMatchObject({ ...nothing, expandedIndex: 2, noteErrorIndex: 1 });
  });

  it("clear a marker once its own field is edited, not another line's", () => {
    const flagged = (field: "amount" | "note") => from(newDraft(day, three), { type: "saveChecked", costLines: three.costLines, error: { index: 2, field } });
    expect(flagged("amount")).toMatchObject({ ...nothing, expandedIndex: 2, costAmountErrorIndex: 2 });
    expect(flagged("note")).toMatchObject({ ...nothing, expandedIndex: 2, noteErrorIndex: 2 });
    const edit = (index: number, patch: Partial<CostLineItem>): DraftEvent => ({ type: "lineEdited", index, patch });
    expect(from(flagged("note"), edit(2, { note: "i" })).noteErrorIndex).toBeNull();
    expect(from(flagged("note"), edit(2, { category: "gas" })).noteErrorIndex).toBeNull();
    expect(from(flagged("note"), edit(2, { amountSen: 5 })).noteErrorIndex).toBe(2);
    expect(from(flagged("note"), edit(1, { note: "x" }))).toMatchObject({ noteErrorIndex: 2, expandedIndex: 1 });
    expect(from(flagged("amount"), edit(2, { amountInput: "5" })).costAmountErrorIndex).toBeNull();
    expect(from(flagged("amount"), edit(2, { note: "i" })).costAmountErrorIndex).toBe(2);
  });

  it("all close when the day is deleted", () => {
    expect(from(pointingAt(1), { type: "deleted", date: day })).toMatchObject(nothing);
  });
});

describe("what a refresh does to the screen", () => {
  const fresh = snapshot("130.00", "20.00", [line(500, "ice", 1)]);
  const load: DraftEvent = { type: "loaded", date: day, snapshot: fresh };

  it("is decided from the edits before it, even one made in the same moment", () => {
    expect(run({ type: "edited", field: "cash", value: "5" }, load)).toMatchObject({ cashInput: "5", filledFrom: loaded.filledFrom });
    expect(run(load, { type: "edited", field: "cash", value: "5" })).toMatchObject({ cashInput: "5", filledFrom: fresh });
  });

  it("reports a refill each time the page data replaces the draft, also with the same figures", () => {
    const again = { ...loaded.baseline };
    expect(run({ type: "loaded", date: day, snapshot: again }).filledFrom).toBe(again);
  });
});
