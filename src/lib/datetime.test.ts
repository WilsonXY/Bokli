import { describe, expect, expectTypeOf, it } from "vitest";

import {
  formatKlDate,
  formatKlDateTime,
  getTodayInKualaLumpur,
  isFutureDateInKL,
  type BusinessDate,
  type BusinessMonth,
} from "./datetime";

describe("formatKlDateTime", () => {
  it("formats exact production UTC timestamp in Asia/Kuala_Lumpur time", () => {
    expect(formatKlDateTime("2026-09-09T14:14:35.989Z")).toBe("2026-09-09 22:14:35");
  });

  it("handles KL date rollover when UTC date differs from KL date", () => {
    expect(formatKlDateTime("2026-09-09T17:00:00.000Z")).toBe("2026-09-10 01:00:00");
  });

  it("handles pre-midnight edge in KL time", () => {
    expect(formatKlDateTime("2026-09-09T15:59:59.000Z")).toBe("2026-09-09 23:59:59");
  });

  it("defensively returns unparseable string unchanged", () => {
    expect(formatKlDateTime("not-a-date")).toBe("not-a-date");
    expect(formatKlDateTime("")).toBe("");
  });
});

describe("formatKlDate", () => {
  it("formats date in Asia/Kuala_Lumpur with date rollover", () => {
    expect(formatKlDate("2026-09-09T17:00:00.000Z")).toBe("2026-09-10");
  });

  it("formats date matching same calendar day in KL", () => {
    expect(formatKlDate("2026-09-09T14:14:35.989Z")).toBe("2026-09-09");
  });

  it("defensively returns unparseable or empty string unchanged", () => {
    expect(formatKlDate("")).toBe("");
    expect(formatKlDate("not-a-date")).toBe("not-a-date");
  });
});

describe("getTodayInKualaLumpur", () => {
  it("returns KL date as YYYY-MM-DD", () => {
    expect(getTodayInKualaLumpur(new Date("2026-09-07T15:30:00.000Z"))).toBe("2026-09-07");
  });

  it("rolls over at KL midnight while UTC is still the previous day", () => {
    expect(getTodayInKualaLumpur(new Date("2026-09-07T15:59:59.999Z"))).toBe("2026-09-07");
    expect(getTodayInKualaLumpur(new Date("2026-09-07T16:00:00.000Z"))).toBe("2026-09-08");
  });

  it("zero-pads month and day", () => {
    expect(getTodayInKualaLumpur(new Date("2026-01-04T00:00:00.000Z"))).toBe("2026-01-04");
  });

  it("returns a YYYY-MM-DD string when called without arguments", () => {
    expect(getTodayInKualaLumpur()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("isFutureDateInKL", () => {
  it("compares against the KL date, not the UTC date", () => {
    const now = new Date("2026-09-07T16:15:00.000Z");
    expect(isFutureDateInKL("2026-09-07", now)).toBe(false);
    expect(isFutureDateInKL("2026-09-08", now)).toBe(false);
    expect(isFutureDateInKL("2026-09-09", now)).toBe(true);
  });
});

import { formatWeekday } from "./datetime";

describe("formatWeekday", () => {
  it("names the weekday of a YYYY-MM-DD date in both languages", () => {
    expect(formatWeekday("2026-11-26", "zh")).toBe("周四");
    expect(formatWeekday("2026-11-26", "en")).toBe("Thu");
    expect(formatWeekday("2026-08-31", "en")).toBe("Mon");
  });

  it("returns an empty string for a malformed date", () => {
    expect(formatWeekday("2026-11", "en")).toBe("");
    expect(formatWeekday("not-a-date", "zh")).toBe("");
  });
});

it("keeps a business date and a month apart in typecheck, where only the first seven characters of a date make a month", () => {
  expectTypeOf<BusinessDate>().not.toExtend<BusinessMonth>();
  expectTypeOf<BusinessMonth>().not.toExtend<BusinessDate>();
  expectTypeOf<string>().not.toExtend<BusinessMonth>();
  expectTypeOf(getTodayInKualaLumpur().slice(0, 7)).toEqualTypeOf<BusinessMonth>();
  expectTypeOf("2026-05-15T10:00:00.000Z".slice(0, 7)).toEqualTypeOf<string>();
});
