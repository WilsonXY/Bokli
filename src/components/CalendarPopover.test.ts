import { beforeEach, describe, it, expect, vi } from "vitest";
import type ReactType from "react";

vi.mock("@/lib/cloud-client", () => ({
  cloudRead: async (_page: string, query: string) =>
    query === "?month=2026-05" ? { month: "2026-05", dates: ["2026-05-03", "2026-05-15", "2026-05-20"] } : Promise.reject(new Error("offline")),
}));
// Fresh modules per test: the saved-dates cache lives for a page load, so one
// test's dots never reach another.
let React: typeof ReactType;
let ReactDOMServer: typeof import("react-dom/server");
let CalendarPopover: typeof import("./CalendarPopover").CalendarPopover;
let loadSheetDates: typeof import("@/lib/sheet-dates").loadSheetDates;
beforeEach(async () => {
  vi.resetModules();
  React = (await import("react")).default;
  ReactDOMServer = (await import("react-dom/server")).default;
  ({ CalendarPopover } = await import("./CalendarPopover"));
  ({ loadSheetDates } = await import("@/lib/sheet-dates"));
});

// Helper to find React elements matching a predicate in a rendered VDOM tree
function findReactElements(
  node: any,
  predicate: (elem: ReactType.ReactElement<any>) => boolean,
): ReactType.ReactElement<any>[] {
  const matches: ReactType.ReactElement<any>[] = [];
  function traverse(current: any) {
    if (!current) return;
    if (React.isValidElement(current)) {
      if (predicate(current)) {
        matches.push(current);
      }
      const children = (current.props as any)?.children;
      if (Array.isArray(children)) {
        children.forEach(traverse);
      } else if (children) {
        traverse(children);
      }
    } else if (Array.isArray(current)) {
      current.forEach(traverse);
    }
  }
  traverse(node);
  return matches;
}

describe("CalendarPopover", () => {
  describe("popover open and close states", () => {
    it("renders nothing when isOpen is false", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(CalendarPopover, {
          date: "2026-05-15",
          todayKl: "2026-05-20",
          isOpen: false,
          onClose: vi.fn(),
          onSelectDate: vi.fn(),
        }),
      );
      expect(html).toBe("");
    });

    it("renders dialog and calendar structure when isOpen is true", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(CalendarPopover, {
          date: "2026-05-15",
          todayKl: "2026-05-20",
          isOpen: true,
          onClose: vi.fn(),
          onSelectDate: vi.fn(),
        }),
      );
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain('aria-label="选择日期"');
      expect(html).toContain("z-[45]");
      expect(html).toContain("2026年 5月");
      // Single Tab stop inside day grid via roving tabIndex
      const tabZeroDayButtons =
        html.match(/<button[^>]*tabindex="0"[^>]*aria-label="2026-05-\d{2}"/g) ?? [];
      expect(tabZeroDayButtons).toHaveLength(1);
      expect(tabZeroDayButtons[0]).toContain('aria-label="2026-05-15"');
    });
  });

  describe("future dates disabled and past/today dates enabled", () => {
    it("disables future dates and marks them not selectable", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(CalendarPopover, {
          date: "2026-05-15",
          todayKl: "2026-05-20",
          isOpen: true,
          onClose: vi.fn(),
          onSelectDate: vi.fn(),
        }),
      );

      // Past date (2026-05-15) and today (2026-05-20) are not disabled
      const btn15 = html.match(/<button[^>]*aria-label="2026-05-15"[^>]*>/)?.[0];
      expect(btn15).toBeDefined();
      expect(btn15).not.toContain("disabled");

      const btn20 = html.match(/<button[^>]*aria-label="2026-05-20"[^>]*>/)?.[0];
      expect(btn20).toBeDefined();
      expect(btn20).not.toContain("disabled");

      // Future dates (2026-05-21, 2026-05-31) must have disabled attribute and cursor-not-allowed
      const btn21 = html.match(/<button[^>]*aria-label="2026-05-21"[^>]*>/)?.[0];
      expect(btn21).toBeDefined();
      expect(btn21).toContain("disabled");
      expect(btn21).toContain("cursor-not-allowed");

      const btn31 = html.match(/<button[^>]*aria-label="2026-05-31"[^>]*>/)?.[0];
      expect(btn31).toBeDefined();
      expect(btn31).toContain("disabled");
    });

    it("disables next-month button when currently viewing todayKl month", () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(CalendarPopover, {
          date: "2026-05-15",
          todayKl: "2026-05-20",
          isOpen: true,
          onClose: vi.fn(),
          onSelectDate: vi.fn(),
        }),
      );
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="下个月"/);
    });
  });

  describe("date selection callbacks", () => {
    it("fires onSelectDate and onClose when a valid past or today date is selected", () => {
      const onSelectDate = vi.fn();
      const onClose = vi.fn();

      let tree: any = null;
      function TestWrapper() {
        tree = CalendarPopover({
          date: "2026-05-15",
          todayKl: "2026-05-20",
          isOpen: true,
          onClose,
          onSelectDate,
        });
        return tree;
      }

      ReactDOMServer.renderToStaticMarkup(React.createElement(TestWrapper));

      const dayButtons = findReactElements(
        tree,
        (el) => el.type === "button" && Boolean(el.props?.["aria-label"]?.match(/^\d{4}-\d{2}-\d{2}$/)),
      );

      // Select valid past date 2026-05-10
      const pastButton = dayButtons.find((btn) => btn.props["aria-label"] === "2026-05-10");
      expect(pastButton).toBeDefined();
      expect(pastButton?.props.disabled).toBe(false);

      pastButton?.props.onClick();
      expect(onSelectDate).toHaveBeenCalledWith("2026-05-10");
      expect(onClose).toHaveBeenCalledTimes(1);

      // Select today 2026-05-20
      const todayButton = dayButtons.find((btn) => btn.props["aria-label"] === "2026-05-20");
      expect(todayButton).toBeDefined();
      expect(todayButton?.props.disabled).toBe(false);

      todayButton?.props.onClick();
      expect(onSelectDate).toHaveBeenCalledWith("2026-05-20");
      expect(onClose).toHaveBeenCalledTimes(2);

      // Future date 2026-05-25 must have disabled=true
      const futureButton = dayButtons.find((btn) => btn.props["aria-label"] === "2026-05-25");
      expect(futureButton).toBeDefined();
      expect(futureButton?.props.disabled).toBe(true);
    });
  });

  describe("saved Daily Sheet dots", () => {
    const render = (date: string) =>
      ReactDOMServer.renderToStaticMarkup(
        React.createElement(CalendarPopover, { date, todayKl: "2026-05-20", isOpen: true, onClose: vi.fn(), onSelectDate: vi.fn() }),
      );
    const button = (html: string, day: string) => html.match(new RegExp(`<button[^>]*aria-label="${day}"[^>]*>.*?</button>`))?.[0] ?? "";

    it("marks each saved date with a dot and a screen-reader description, and no other date", async () => {
      await loadSheetDates("2026-05");
      const html = render("2026-05-15");
      const hintId = html.match(/<span id="([^"]+)" hidden="">已录入<\/span>/)?.[1];
      expect(hintId).toBeDefined();
      for (const day of ["2026-05-03", "2026-05-15", "2026-05-20"]) {
        expect(button(html, day), day).toContain(`aria-describedby="${hintId}"`);
        expect(button(html, day), day).toMatch(/<span aria-hidden="true" data-saved-dot="true"/);
      }
      expect(html.match(/data-saved-dot/g)).toHaveLength(3);
      expect(button(html, "2026-05-04")).not.toContain("aria-describedby");
      // The dot is laid over the cell: same cell box, selected/today styling untouched.
      expect(button(html, "2026-05-15")).toContain("bg-brand-cta text-brand-cta-ink");
      expect(button(html, "2026-05-15")).toContain("bg-brand-cta-ink"); // white dot on the green selected day
      expect(button(html, "2026-05-20")).toContain("border border-brand-broccoli");
      expect(button(html, "2026-05-03")).toMatch(/class="relative h-12 [^"]*".*absolute/);
    });

    it("shows no dots, and no error, when the month could not be read", async () => {
      await loadSheetDates("2026-05"); // another month's dates must not show here
      await loadSheetDates("2026-04");
      const html = render("2026-04-15");
      expect(html).not.toContain("data-saved-dot");
      expect(html).not.toContain("aria-describedby");
      expect(html).toContain("2026年 4月");
    });
  });
});
