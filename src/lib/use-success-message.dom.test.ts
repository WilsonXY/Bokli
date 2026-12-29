import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSuccessMessage } from "./use-success-message";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const start = () => renderHook(() => useSuccessMessage(3000)).result;
const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

it("gives a second message its full time, even with the same text", () => {
  const hook = start();
  act(() => hook.current.showSuccessMessage("saved"));
  wait(2000);
  act(() => hook.current.showSuccessMessage("saved"));
  wait(2999);
  expect(hook.current.successMessage?.text).toBe("saved");
  wait(1);
  expect(hook.current.successMessage).toBeNull();
});

it("keeps the answer about an unconfirmed save on screen until it is closed", () => {
  const hook = start();
  act(() => hook.current.showSuccessMessage("saved"));
  act(() => hook.current.keepSuccessMessage("last add was saved"));
  wait(60_000);
  expect(hook.current.successMessage?.text).toBe("last add was saved");
  act(() => hook.current.dismissSuccessMessage());
  expect(hook.current.successMessage).toBeNull();
});

it("leaves no timer behind after a close or after leaving the screen", () => {
  const { result, unmount } = renderHook(() => useSuccessMessage(3000));
  act(() => result.current.showSuccessMessage("saved"));
  act(() => result.current.dismissSuccessMessage());
  expect(vi.getTimerCount()).toBe(0);
  act(() => result.current.showSuccessMessage("saved"));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
