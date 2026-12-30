import { sumSen, type Sen } from "../src/lib/money";
import type { BusinessDate, BusinessMonth } from "../src/lib/datetime";
import { ApiError } from "./api-error";

type Kind<T> = (value: unknown) => T;

function refuse(): never { throw new ApiError(503,"invalidRecord"); }

export const text: Kind<string> = value => typeof value === "string" ? value : refuse();
const shaped = <T extends string>(shape: RegExp): Kind<T> => value => typeof value === "string" && shape.test(value) ? value as T : refuse();
export const businessDate = shaped<BusinessDate>(/^\d{4}-\d{2}-\d{2}$/);
export const businessMonth = shaped<BusinessMonth>(/^\d{4}-\d{2}$/);
export const flag: Kind<boolean> = value => value === 0 || value === 1 ? value === 1 : refuse();
const decimal = shaped<string>(/^-?\d+$/);
export const bigInteger: Kind<bigint> = value => sumSen([BigInt(decimal(value))]);
export const sen: Kind<Sen> = value => Number(bigInteger(value));
export const integer: Kind<number> = value => {
  const result = Number(decimal(value));
  return Number.isSafeInteger(result) ? result : Number(bigInteger(value));
};
export const id: Kind<number> = value => {
  const result = integer(value);
  return result > 0 ? result : refuse();
};
export const oneOf = <T extends string>(values: readonly T[]): Kind<T> => value => values.find(allowed => allowed === value) ?? refuse();
export const nullable = <T>(kind: Kind<T>): Kind<T | null> => value => value === null ? null : kind(value);

export function rowReader<C extends Record<string,Kind<unknown>>>(columns: C) {
  return (row: unknown) => {
    const checked: Record<string,unknown> = {};
    for (const name in columns) checked[name] = columns[name]((row as Record<string,unknown> | null)?.[name]);
    return checked as { [K in keyof C]: ReturnType<C[K]> };
  };
}
