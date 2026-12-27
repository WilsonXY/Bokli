import { expect, it } from "vitest";
import { migrationsBefore } from "./migrations-before";

it("keeps what comes before the named migration, from the journal or from D1", () => {
  expect(migrationsBefore([{ tag: "0000_a" }, { tag: "0001_b" }, { tag: "0002_c" }], "0001_b")).toEqual([{ tag: "0000_a" }]);
  expect(migrationsBefore([{ name: "0000_a.sql" }, { name: "0001_b.sql" }], "0001_b")).toEqual([{ name: "0000_a.sql" }]);
});

it("refuses a migration name that does not exist", () => {
  expect(() => migrationsBefore([{ tag: "0000_a" }], "0001_b")).toThrow("0001_b");
});
