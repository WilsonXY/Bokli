import { afterEach, expect, it, vi } from "vitest";
import { tryStorage } from "./browser-storage";

afterEach(() => vi.restoreAllMocks());

it("returns what storage holds", () => {
  expect(tryStorage(() => "en")).toBe("en");
});

it("carries on without the value when the browser blocks storage, and says so in the console", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const blocked = new DOMException("denied", "SecurityError");
  expect(tryStorage(() => { throw blocked; })).toBeNull();
  expect(warn).toHaveBeenCalledWith("Browser storage is unavailable:", blocked);
});
