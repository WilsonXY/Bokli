import { describe, it, expect } from "vitest";
import { DICTIONARY, translateApiError } from "./i18n";

const zh = DICTIONARY.zh;
const en = DICTIONARY.en;

describe("translateApiError", () => {
  it.each<[string, keyof typeof zh]>([
    ["invalidIdentity", "unauthorizedError"],
    ["identityChanged", "unauthorizedError"],
    ["unknownIdentity", "forbiddenError"],
    ["forbidden", "forbiddenError"],
    ["monthClosed", "monthClosedError"],
    ["network", "networkError"],
    ["outcomeUnknown", "outcomeUnknownError"],
    ["otherNoteRequired", "otherNoteRequired"],
    ["varianceNoteRequired", "varianceNoteRequired"],
    ["reopenReasonRequired", "reopenReasonRequired"],
    ["invalidAmount", "invalidAmount"],
    ["moneyRange", "invalidAmount"],
    ["sheetChanged", "sheetChangedError"],
    ["expenseChanged", "expenseChangedError"],
    ["closeChanged", "closeChangedError"],
    ["notFound", "saveError"],
    ["futureDate", "saveError"],
    ["maintenance", "saveError"],
    ["operationConflict", "saveError"],
    ["saveError", "saveError"],
  ])('shows code "%s" as "%s"', (code, key) => {
    expect(zh[key]).toBeTruthy();
    expect(translateApiError({ code }, zh)).toBe(zh[key]);
    expect(translateApiError({ code }, en)).toBe(en[key]);
  });

  it.each(["nonsense", "constructor", ""])('shows the general save error for the unknown code "%s"', (code) => {
    expect(translateApiError({ code }, zh)).toBe(zh.saveError);
  });

  it("never reads the English text: two unrelated errors both said 'note is required' and one showed the other's message", () => {
    expect(translateApiError({ code: "saveError", error: "Field 'amountSen' is required" }, zh)).toBe(zh.saveError);
    expect(translateApiError({ code: "nonsense", error: "Unauthorized: month closed, note is required" }, zh)).toBe(zh.saveError);
  });
});
