import type { SaveInput, SaveOutcome } from "./cloud-client";
import type { CloudOperation } from "./cloud-contract";
import type { Sen } from "./money";

export type PlainSen<T> = T extends Sen
  ? number
  : T extends (...args: infer A) => infer R
    ? (...args: PlainSen<A>) => R
    : T extends object
      ? { [K in keyof T]: PlainSen<T[K]> }
      : T;

export type PlainSave = <O extends CloudOperation>(operation: O, input: PlainSen<SaveInput<O>>) => Promise<SaveOutcome<O>>;

export const plainSen = <T>(typed: T) => typed as unknown as PlainSen<T>;
