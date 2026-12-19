import { describe, expect, it } from "vitest";
import { draftReducer, isDraftModified, newDraft, type CostLineItem, type DailySheetDraft, type DraftEvent } from "./daily-sheet-draft";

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
      { type: "edited", field: "costLines", lines: [line(500, "ice", 1), line(300, "gas")] },
      { type: "saveStarted" },
      { type: "edited", field: "costLines", lines: (prev) => prev.map((l, i) => (i === 1 ? { ...l, amountSen: 350 } : l)) },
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
    const draft = run({ type: "saveStarted" }, { type: "tidied", costLines: [line(500, "ice", 1)] });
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
      { type: "edited", field: "costLines", lines: [] },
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

  it("stays on the figures she saw when a refresh keeps what she typed", () => {
    expect(run(typed, load)).toMatchObject({ cashInput: "5", updatedAt: "v1", baseline: { updatedAt: "v2" } });
  });

  it("moves once the other device's figures are on screen", () => {
    expect(run(load).updatedAt).toBe("v2");
    expect(run(typed, load, { type: "reverted" })).toMatchObject({ cashInput: "130.00", updatedAt: "v2" });
  });

  it("remembers a save of unknown outcome until other figures are on screen", () => {
    const unconfirmed = { date: day, updatedAt: "v1", costLines: [] };
    const sent: DraftEvent = { type: "sent", date: day, updatedAt: "v1", unconfirmed };
    expect(run(typed, sent, load)).toMatchObject({ updatedAt: "v1", unconfirmed });
    expect(run(typed, sent, load, { type: "reverted" })).toMatchObject({ updatedAt: "v2", unconfirmed: null });
    expect(run(typed, sent, { type: "sent", date: day, updatedAt: "v2", unconfirmed: null })).toMatchObject({ updatedAt: "v2", unconfirmed: null });
    expect(run({ ...sent, date: "2026-05-16" })).toBe(loaded);
  });

  it("follows her own save, also when she typed during it, and her own delete", () => {
    const saved: DraftEvent = { type: "saved", date: day, snapshot: otherDevice };
    expect(run({ type: "saveStarted" }, typed, saved)).toMatchObject({ cashInput: "5", updatedAt: "v2" });
    expect(run({ type: "deleted", date: day }).updatedAt).toBeNull();
  });
});
