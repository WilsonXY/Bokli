import { applyD1Migrations, env } from "cloudflare:test";
import { eq, sql } from "drizzle-orm";
import { costLines, dailySheets, monthCloseEvents } from "../../src/db/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { sheetFixture, costLineFixtures } from "./fixtures";
import { createD1Adapter } from "../d1";

describe("explicit D1 binding", () => {
  it("rejects a missing binding rather than falling back to SQLite", () => {
    expect(() => createD1Adapter(undefined)).toThrow("D1 binding is required");
  });
});

const tables = [
  "cloud_operation_receipts", "cloud_write_guard", "legacy_expense_receipt_owners",
  "cost_lines", "daily_sheets", "login_attempts", "month_close_events",
  "month_closes", "operating_expense_add_requests", "operating_expenses", "user_emails", "users",
].sort();

beforeEach(async () => {
  // Each test really starts empty; a leaked schema/persistence path fails here.
  const existing = await env.BOKLI_TEST_DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_cf_METADATA'",
  ).all();
  expect(existing.results).toEqual([]);
  await applyD1Migrations(env.BOKLI_TEST_DB, env.TEST_MIGRATIONS);
});

it("bootstraps an empty local D1 from every current migration", async () => {
  const db = env.BOKLI_TEST_DB;
  expect((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('d1_migrations', '_cf_METADATA') ORDER BY name").all()).results.map((row) => row.name)).toEqual(tables);
  expect((await db.prepare("SELECT name FROM d1_migrations ORDER BY name").all()).results.map((row) => row.name)).toEqual(env.TEST_MIGRATIONS.map((migration) => migration.name));
  for (const table of tables) {
    // Only the fixed test-owned identifiers above enter SQL text.
    expect(await db.prepare(`SELECT count(*) AS count FROM ${table}`).first("count")).toBe(table === "cloud_write_guard" ? 1 : 0);
  }
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  expect(await db.prepare("PRAGMA quick_check").first("quick_check")).toBe("ok");
  // Reapply with synthetic rows present: schema, full rows and records stay put.
  const adapter = createD1Adapter(db);
  await adapter.insert(dailySheets).values(sheetFixture);
  await adapter.insert(costLines).values(costLineFixtures);
  const sheetsBefore = await adapter.select().from(dailySheets);
  const linesBefore = await adapter.select().from(costLines).orderBy(costLines.id);
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  expect((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('d1_migrations', '_cf_METADATA') ORDER BY name").all()).results.map((row) => row.name)).toEqual(tables);
  expect(await adapter.select().from(dailySheets)).toEqual(sheetsBefore);
  expect(await adapter.select().from(costLines).orderBy(costLines.id)).toEqual(linesBefore);
  expect(await db.prepare("SELECT count(*) FROM d1_migrations").first("count(*)")).toBe(env.TEST_MIGRATIONS.length);
});

it("commits a prepared Drizzle batch with bound values and ordered results", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  const note = "synthetic '); DROP TABLE daily_sheets; --";
  const [sheets, lines] = await db.batch([
    db.insert(dailySheets).values({ id: 41, date: "2026-01-02", cashSen: 1234, tngSen: 567, note }).returning(),
    db.insert(costLines).values({ dailySheetId: 41, amountSen: 250, category: "restock" }).returning(),
  ]);
  expect(sheets[0]).toMatchObject({ id: 41, date: "2026-01-02", cashSen: 1234, tngSen: 567, note });
  expect(lines[0]).toMatchObject({ dailySheetId: 41, amountSen: 250, category: "restock" });
  expect(await db.select().from(dailySheets).where(eq(dailySheets.id, 41))).toEqual(sheets);
  expect(await db.select().from(costLines)).toEqual(lines);
});

it("rolls back the whole batch on a foreign key failure", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  await expect(db.batch([
    db.insert(dailySheets).values({ id: 41, date: "2026-01-02", cashSen: 1234 }),
    db.insert(costLines).values({ dailySheetId: 999, amountSen: 250, category: "restock" }),
    db.insert(dailySheets).values({ id: 42, date: "2026-01-03", cashSen: 4321 }),
  ])).rejects.toThrow(/FOREIGN KEY constraint failed/);
  expect(await db.select().from(dailySheets)).toEqual([]);
  expect(await db.select().from(costLines)).toEqual([]);
});

it("rolls back a CHECK failure without leaving a newly created Daily Sheet", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  await expect(db.batch([
    db.insert(dailySheets).values({ id: 41, date: "2026-01-02", cashSen: 1234 }),
    db.insert(costLines).values({ dailySheetId: 41, amountSen: 250, category: "restock" }),
    db.insert(costLines).values({ dailySheetId: 41, amountSen: 0, category: "gas" }),
  ])).rejects.toThrow(/CHECK constraint failed/);
  expect(await db.select().from(dailySheets)).toEqual([]);
  expect(await db.select().from(costLines)).toEqual([]);
});

it("rolls back a trigger abort and restores the entire existing payload", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  await db.insert(dailySheets).values(sheetFixture);
  await db.insert(costLines).values(costLineFixtures);
  const originalSheets = await db.select().from(dailySheets);
  const originalLines = await db.select().from(costLines).orderBy(costLines.id);
  // Test-owned trigger only. PR1 introduces no production lock schema or code.
  await env.BOKLI_TEST_DB.prepare(`CREATE TRIGGER foundation_abort BEFORE INSERT ON cost_lines
    WHEN NEW.note = 'abort-fixture'
    BEGIN SELECT RAISE(ABORT, 'FOUNDATION_TEST_ABORT'); END`).run();
  const failure = await db.batch([
    db.update(dailySheets).set({ cashSen: 9999, tngSen: 8888, note: "replacement" }).where(eq(dailySheets.id, 41)),
    db.delete(costLines).where(eq(costLines.dailySheetId, 41)),
    db.insert(costLines).values({ dailySheetId: 41, amountSen: 777, category: "other", note: "new valid line" }),
    db.insert(monthCloseEvents).values({ month: "2026-01", action: "close", at: "2026-01-31", snapshot: "synthetic" }),
    db.insert(costLines).values({ dailySheetId: 41, amountSen: 888, category: "other", note: "abort-fixture" }),
    db.insert(dailySheets).values({ date: "2026-01-03", cashSen: 4321 }),
  ]).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(String((failure as Error).cause ?? failure)).toContain("FOUNDATION_TEST_ABORT");
  expect(await db.select().from(dailySheets)).toEqual(originalSheets);
  expect(await db.select().from(costLines).orderBy(costLines.id)).toEqual(originalLines);
  expect(await db.select().from(monthCloseEvents)).toEqual([]);
  expect((await env.BOKLI_TEST_DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});

it("rolls back a uniqueness failure and preserves the earlier complete Daily Sheet", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  await db.insert(dailySheets).values({ id: 41, date: "2026-01-02", cashSen: 1234 });
  const original = await db.select().from(dailySheets);
  await expect(db.batch([
    db.update(dailySheets).set({ cashSen: 9999 }).where(eq(dailySheets.id, 41)),
    db.insert(dailySheets).values({ date: "2026-01-02", cashSen: 4321 }),
  ])).rejects.toThrow(/UNIQUE constraint failed/);
  expect(await db.select().from(dailySheets)).toEqual(original);
});

it("enforces the existing cascading Cost Line foreign key", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  await db.batch([
    db.insert(dailySheets).values({ id: 41, date: "2026-01-02", cashSen: 1234 }),
    db.insert(costLines).values({ dailySheetId: 41, amountSen: 250, category: "restock" }),
  ]);
  await db.batch([db.delete(dailySheets).where(eq(dailySheets.id, 41))]);
  expect(await db.select().from(dailySheets)).toEqual([]);
  expect(await db.select().from(costLines)).toEqual([]);
});

it("rolls back earlier batch statements on an SQL error", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  const failure = await db.batch([
    db.insert(dailySheets).values({ id: 41, date: "2026-01-02" }),
    db.run(sql`INSERT INTO foundation_missing_table VALUES (1)`),
  ]).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(String((failure as Error).cause ?? failure)).toContain("no such table");
  expect(await db.select().from(dailySheets)).toEqual([]);
});

it("starts another test with no synthetic rows or test-only triggers", async () => {
  const db = createD1Adapter(env.BOKLI_TEST_DB);
  expect(await db.select().from(dailySheets)).toEqual([]);
  expect(await db.select().from(costLines)).toEqual([]);
  const expected = env.TEST_MIGRATIONS.flatMap(migration => migration.queries.flatMap(query =>
    [...query.matchAll(/CREATE TRIGGER (\w+)/g)].map(match => ({ name: match[1] })))).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  expect((await env.BOKLI_TEST_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all()).results).toEqual(expected);
});
