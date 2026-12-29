import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Database, D1DatabaseSession, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";
import { sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { expect, it } from "vitest";
import { migrationsBefore } from "../../src/db/migrations-before";
import { monthTotalsQuery, type MonthTotals } from "../month-figures";
import { runOperation } from "../writes";
import { momActor, seedIdentity } from "./jwt-fixtures";

const dialect = new SQLiteSyncDialect();

async function seedYears(startYear: number, yearCount: number) {
  const monthCount = yearCount * 12;
  await env.BOKLI_DB.batch([
    env.BOKLI_DB.prepare(`
      WITH RECURSIVE
        months(m) AS (SELECT 0 UNION ALL SELECT m + 1 FROM months WHERE m + 1 < ?),
        days(d) AS (SELECT 1 UNION ALL SELECT d + 1 FROM days WHERE d < 26)
      INSERT INTO daily_sheets(date, cash_sen, tng_sen)
      SELECT printf('%04d-%02d-%02d', ? + (m / 12), (m % 12) + 1, d), 1000, 500
      FROM months CROSS JOIN days
    `).bind(monthCount, startYear),
    env.BOKLI_DB.prepare(`
      WITH RECURSIVE lines(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM lines WHERE n < 9)
      INSERT INTO cost_lines(daily_sheet_id, amount_sen, category, note)
      SELECT s.id, 100, 'gas', 'line-' || lines.n
      FROM daily_sheets s CROSS JOIN lines
      WHERE s.date >= printf('%04d-01-01', ?) AND s.date <= printf('%04d-12-31', ?)
    `).bind(startYear, startYear + yearCount - 1),
    env.BOKLI_DB.prepare(`
      WITH RECURSIVE
        months(m) AS (SELECT 0 UNION ALL SELECT m + 1 FROM months WHERE m + 1 < ?),
        items(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM items WHERE n < 4)
      INSERT INTO operating_expenses(month, type, amount_sen, note)
      SELECT printf('%04d-%02d', ? + (m / 12), (m % 12) + 1), 'rental', 200, 'exp-' || items.n
      FROM months CROSS JOIN items
    `).bind(monthCount, startYear),
  ]);
}

function measureRowsRead(binding: D1Database) {
  let rowsRead = 0;
  const original = new WeakMap<object, D1PreparedStatement>();
  const record = (result: D1Result) => {
    if (typeof result.meta?.rows_read !== "number") throw new Error("Missing D1 meta.rows_read");
    rowsRead += result.meta.rows_read;
  };
  const wrap = (client: D1Database | D1DatabaseSession): D1Database | D1DatabaseSession =>
    new Proxy(client, {
      get(target, property) {
        if (property === "withSession" && "withSession" in target) {
          return (constraint: Parameters<D1Database["withSession"]>[0]) => wrap(target.withSession(constraint));
        }
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements.map((s) => original.get(s) ?? s));
            results.forEach(record);
            return results;
          };
        }
        if (property !== "prepare") {
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (query: string) => {
          const wrapStatement = (raw: D1PreparedStatement): D1PreparedStatement => {
            const proxy = new Proxy(raw, {
              get(t, p) {
                if (p === "bind") return (...args: unknown[]) => wrapStatement(t.bind(...args));
                const value = Reflect.get(t, p, t);
                if (typeof value !== "function") return value;
                if (p === "all" || p === "run") {
                  return async (...args: unknown[]) => {
                    const result = (await value.apply(t, args)) as D1Result;
                    record(result);
                    return result;
                  };
                }
                if (p === "first" || p === "raw") {
                  return () => {
                    throw new Error(`Unmeasured D1 statement method: ${String(p)}`);
                  };
                }
                return value.bind(t);
              },
            });
            original.set(proxy, raw);
            return proxy;
          };
          return wrapStatement(target.prepare(query));
        };
      },
    });

  return {
    binding: wrap(binding) as D1Database,
    get rowsRead() {
      return rowsRead;
    },
  };
}

it("uses indexed range and foreign-key lookups and keeps rows_read O(single month) across 5 years", async () => {
  await applyD1Migrations(env.BOKLI_DB, env.TEST_MIGRATIONS);
  await seedIdentity();

  await seedYears(2025, 1);
  await env.BOKLI_DB.batch([
    env.BOKLI_DB.prepare("INSERT INTO daily_sheets(date, cash_sen, tng_sen) VALUES ('2025-05-31', 777, 0)"),
    env.BOKLI_DB.prepare("INSERT INTO daily_sheets(date, cash_sen, tng_sen) VALUES ('2025-06-30', 1000, 500)"),
  ]);
  const compiled = dialect.sqlToQuery(monthTotalsQuery(sql`${"2025-06"}`));
  const oneYearTotals = await env.BOKLI_DB.prepare(compiled.sql).bind(...compiled.params).all<MonthTotals>();
  const oneYearRowsRead = oneYearTotals.meta.rows_read;

  await seedYears(2021, 4);

  const plan = await env.BOKLI_DB.prepare(`EXPLAIN QUERY PLAN ${compiled.sql}`)
    .bind(...compiled.params)
    .all<{ detail: string }>();
  const planLines = plan.results.map((r) => r.detail);

  const fiveYearTotals = await env.BOKLI_DB.prepare(compiled.sql).bind(...compiled.params).all<MonthTotals>();
  const fiveYearRowsRead = fiveYearTotals.meta.rows_read;

  const mayCompiled = dialect.sqlToQuery(monthTotalsQuery(sql`${"2025-05"}`));
  const mayTotals = await env.BOKLI_DB.prepare(mayCompiled.sql).bind(...mayCompiled.params).all<MonthTotals>();

  const emptyCompiled = dialect.sqlToQuery(monthTotalsQuery(sql`${"2020-01"}`));
  const emptyTotals = await env.BOKLI_DB.prepare(emptyCompiled.sql).bind(...emptyCompiled.params).all<MonthTotals>();

  const measured = measureRowsRead(env.BOKLI_DB);
  const closeResult = await runOperation(measured.binding, momActor, "month.close", "scaling-close-2025-06", {
    month: "2025-06",
    cashOnHandSen: 13500,
    tngOnHandSen: 0,
    note: null,
  });

  expect(fiveYearTotals.results).toEqual([
    { month: "2025-06", cash: "27000", tng: "13500", cost: "26000", operating: "1000", sheetCount: "27" },
  ]);
  expect(mayTotals.results).toEqual([
    { month: "2025-05", cash: "26777", tng: "13000", cost: "26000", operating: "1000", sheetCount: "27" },
  ]);
  expect(emptyTotals.results).toEqual([
    { month: "2020-01", cash: "0", tng: "0", cost: "0", operating: "0", sheetCount: "0" },
  ]);
  expect(closeResult.status).toBe(201);
  expect(closeResult.body.close).toMatchObject({
    month: "2025-06",
    revenueSen: 40500,
    dailyCostSen: 26000,
    grossSen: 14500,
    operatingSen: 1000,
    netSen: 13500,
  });

  const planText = planLines.join("\n");
  expect(planText).toMatch(/SEARCH \w+ USING INDEX uq_daily_sheets_date/);
  expect(planText).toMatch(/SEARCH \w+ USING INDEX ix_cost_lines_sheet/);
  expect(planText).toMatch(/SEARCH \w+ USING INDEX ix_operating_expenses_month/);
  expect(planText).not.toMatch(/\bSCAN (?:daily_sheets|cost_lines|l|operating_expenses|e)\b/);

  expect(oneYearRowsRead).toBeGreaterThan(0);
  expect(fiveYearRowsRead).toBe(oneYearRowsRead);
  expect(fiveYearRowsRead).toBeLessThan(1000);
  expect(measured.rowsRead).toBeGreaterThan(fiveYearRowsRead);
  expect(measured.rowsRead).toBeLessThan(1500);
}, 60000);

it("counts a Daily Sheet stored with an odd date before the database checked dates, so it cannot vanish from a Month Close", async () => {
  await applyD1Migrations(env.BOKLI_DB, migrationsBefore(env.TEST_MIGRATIONS, "0015_value_checks"));
  const inside = ["2024-02", "2024-02-00", "2024-02-01", "2024-02-29", "2024-02-31", "2024-02-31T08:00", "2024-02-32", "2024-02é"];
  const outside = ["2023-02-28", "2024-01-31", "2024-01-31T23:59", "2024-03-01", "2024-2-15", " 2024-02-15"];
  await env.BOKLI_DB.batch([...inside, ...outside].flatMap((date, i) => [
    env.BOKLI_DB.prepare("INSERT INTO daily_sheets(id, date, cash_sen, tng_sen) VALUES (?, ?, ?, 1)").bind(i + 1, date, 2 ** i),
    env.BOKLI_DB.prepare("INSERT INTO cost_lines(daily_sheet_id, amount_sen, category) VALUES (?, ?, 'gas')").bind(i + 1, 2 ** i),
  ]));
  await applyD1Migrations(env.BOKLI_DB, env.TEST_MIGRATIONS);
  const compiled = dialect.sqlToQuery(monthTotalsQuery(sql`${"2024-02"}`));
  const totals = await env.BOKLI_DB.prepare(compiled.sql).bind(...compiled.params).all<MonthTotals>();
  const sum = String(2 ** inside.length - 1), count = String(inside.length);
  expect(totals.results).toEqual([{ month: "2024-02", cash: sum, tng: count, cost: sum, operating: "0", sheetCount: count }]);

  const malformedMonth = dialect.sqlToQuery(monthTotalsQuery(sql`${"2024-02-31"}`));
  const none = await env.BOKLI_DB.prepare(malformedMonth.sql).bind(...malformedMonth.params).all<MonthTotals>();
  expect(none.results).toEqual([{ month: "2024-02-31", cash: "0", tng: "0", cost: "0", operating: "0", sheetCount: "0" }]);
});
