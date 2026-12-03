import { describe, it, expect } from "vitest";
import { API_ERROR_CODE_TO_KEY, DICTIONARY, translateApiError } from "./i18n";

const zh = DICTIONARY.zh;
const en = DICTIONARY.en;

/**
 * The API error protocol: the Worker attaches a stable `code` to every refusal,
 * and the client translates the code — never the English prose.
 */
describe("error codes: code -> i18n key mapping record", () => {
  const cases: Array<[string, keyof typeof zh]> = [
    ["unauthorized", "unauthorizedError"],
    ["forbidden", "forbiddenError"],
    ["monthClosed", "monthClosedError"],
    ["network", "networkError"],
    ["otherNoteRequired", "otherNoteRequired"],
    ["varianceNoteRequired", "varianceNoteRequired"],
    ["reopenReasonRequired", "reopenReasonRequired"],
    ["invalidAmount", "invalidAmount"],
    ["sheetChanged", "sheetChangedError"],
    // No dedicated user-facing case: these fall back to the generic save error.
    ["notFound", "saveError"],
    ["futureDate", "saveError"],
    ["saveError", "saveError"],
  ];

  for (const [code, key] of cases) {
    it(`maps code "${code}" to i18n key "${key}"`, () => {
      expect(API_ERROR_CODE_TO_KEY[code]).toBe(key);
      expect(translateApiError({ code }, zh)).toBe(zh[key]);
      expect(translateApiError({ code }, en)).toBe(en[key]);
    });
  }

  it("falls back to saveError for an unknown code", () => {
    expect(translateApiError({ code: "nonsense" }, zh)).toBe(zh.saveError);
  });

  it("prefers the code over prose that would match a different case", () => {
    // Prose says "closed" (would match monthClosedError); the code wins.
    expect(
      translateApiError(
        {
          error: "A reason is required to reopen a closed month",
          code: "reopenReasonRequired",
        },
        zh,
      ),
    ).toBe(zh.reopenReasonRequired);
  });

  it("an explicitly-generic direct 400 body beats the prose fallback", () => {
    // "Field 'amountSen' is required" prose-contains "amount", so the codeless
    // fallback renders it as invalidAmount; the explicit code keeps it generic.
    const body = { error: "Field 'amountSen' is required", code: "saveError" };
    expect(translateApiError(body, zh)).toBe(zh.saveError);
    expect(translateApiError(body.error, zh)).toBe(zh.invalidAmount);
  });

  it("still substring-matches codeless prose (legacy fallback)", () => {
    expect(translateApiError("Unauthorized", zh)).toBe(zh.unauthorizedError);
    expect(translateApiError({ error: "Unauthorized" }, zh)).toBe(
      zh.unauthorizedError,
    );
    expect(translateApiError("Request body must be a JSON object", zh)).toBe(
      zh.saveError,
    );
  });

  it("returns saveError for an empty or missing error", () => {
    expect(translateApiError(undefined, zh)).toBe(zh.saveError);
    expect(translateApiError(null, zh)).toBe(zh.saveError);
    expect(translateApiError("", zh)).toBe(zh.saveError);
    expect(translateApiError({}, zh)).toBe(zh.saveError);
  });
});

/**
 * Regression: an Operating Expense "other" missing-note error used to be
 * substring-matched to the Reconciliation variance message, because both English
 * strings contain "note is required". The structured code keeps them apart.
 */
describe("regression: opex 'other' note error is not the variance message", () => {
  const opex = { error: "Note is required for other", code: "otherNoteRequired" };

  it("maps to otherNoteRequired via the code, in zh and en", () => {
    expect(translateApiError(opex, zh)).toBe(zh.otherNoteRequired);
    expect(translateApiError(opex, en)).toBe(en.otherNoteRequired);
  });

  it("the codeless prose alone would have collided with varianceNoteRequired", () => {
    expect(translateApiError("Note is required when Operating Expense type is 'other'", zh)).toBe(zh.varianceNoteRequired);
  });

  it("the month-close variance error still maps to varianceNoteRequired", () => {
    expect(translateApiError({ error: "A note is required when Reconciliation has a mismatch", code: "varianceNoteRequired" }, zh)).toBe(zh.varianceNoteRequired);
  });
});
