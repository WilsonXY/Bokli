import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps the retired SQLite services' answers frozen, so a Worker bug cannot become the expected answer", () => {
  const checksum = createHash("sha256").update(readFileSync("workers/api-tests/reference-cases.json")).digest("hex");
  expect(
    checksum,
    "workers/api-tests/reference-cases.json changed. It holds the frozen answers of the retired SQLite services: undo the edit and fix the Worker instead. Never regenerate it from the Worker's output, or a Worker bug becomes the expected answer.",
  ).toBe("faff12da32d6f165c5895783a6af4b9217fb05740a985d4670c4f7b8ddf0d2a6");
});
