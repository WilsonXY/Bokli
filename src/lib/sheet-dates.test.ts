import { beforeEach, expect, it, vi } from "vitest";
import type { BusinessMonth } from "./datetime";

const cloudRead = vi.fn();
vi.mock("./cloud-client", () => ({ cloudRead: (...args: unknown[]) => cloudRead(...args) }));

let store: typeof import("./sheet-dates");
let React: typeof import("react");
let renderToStaticMarkup: typeof import("react-dom/server").renderToStaticMarkup;
beforeEach(async () => {
  vi.resetModules();
  cloudRead.mockReset();
  store = await import("./sheet-dates");
  React = await import("react");
  ({ renderToStaticMarkup } = await import("react-dom/server"));
});
function datesOf(month: BusinessMonth): string[] | undefined {
  let seen: ReadonlySet<string> | undefined;
  renderToStaticMarkup(React.createElement(() => {
    seen = store.useSheetDates(month, false);
    return null;
  }));
  return seen && [...seen];
}

it("reads a month once and keeps it for the page load", async () => {
  cloudRead.mockResolvedValue({ month: "2026-05", dates: ["2026-05-02"] });
  await Promise.all([store.loadSheetDates("2026-05"), store.loadSheetDates("2026-05")]);
  await store.loadSheetDates("2026-05");
  expect(cloudRead).toHaveBeenCalledTimes(1);
  expect(cloudRead).toHaveBeenCalledWith("sheet-dates", "?month=2026-05");
  expect(datesOf("2026-05")).toEqual(["2026-05-02"]);
  expect(datesOf("2026-04")).toBeUndefined();
});

it("a failed read shows no dates and is tried again next time", async () => {
  cloudRead.mockRejectedValueOnce(new Error("offline"));
  await store.loadSheetDates("2026-05");
  expect(datesOf("2026-05")).toBeUndefined();
  cloudRead.mockResolvedValueOnce({ month: "2026-05", dates: ["2026-05-03"] });
  await store.loadSheetDates("2026-05");
  expect(datesOf("2026-05")).toEqual(["2026-05-03"]);
});

it("a refresh after a save reads the month again and drops an older reply still in flight", async () => {
  let answerOld!: (v: unknown) => void;
  cloudRead.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)));
  const old = store.loadSheetDates("2026-05");
  cloudRead.mockResolvedValueOnce({ month: "2026-05", dates: ["2026-05-02", "2026-05-09"] });
  await store.refreshSheetDates("2026-05");
  answerOld({ month: "2026-05", dates: ["2026-05-02"] });
  await old;
  expect(datesOf("2026-05")).toEqual(["2026-05-02", "2026-05-09"]);
  cloudRead.mockResolvedValueOnce({ month: "2026-05", dates: ["2026-05-02"] });
  await store.refreshSheetDates("2026-05");
  expect(datesOf("2026-05")).toEqual(["2026-05-02"]);
  expect(cloudRead).toHaveBeenCalledTimes(3);
});
