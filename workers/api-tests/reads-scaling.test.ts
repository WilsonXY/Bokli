import { applyD1Migrations, env, fetchMock } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { D1Database, D1DatabaseSession, D1PreparedStatement } from "@cloudflare/workers-types";
import worker from "../index";
import { jwks, seedIdentity, signingKey, token, type SigningKey } from "./jwt-fixtures";

interface CapturedQuery {
  sql: string;
  parameters: unknown[];
  rowsRead: number;
}

function measureRowsRead(binding: D1Database) {
  const queries: CapturedQuery[] = [];
  const original = new WeakMap<object, D1PreparedStatement>();
  const captured = new WeakMap<object, CapturedQuery>();
  function wrap(client: D1Database | D1DatabaseSession): D1Database | D1DatabaseSession {
    return new Proxy(client, {
      get(target, property) {
        if (property === "withSession" && "withSession" in target) {
          return (constraint: Parameters<D1Database["withSession"]>[0]) => wrap(target.withSession(constraint));
        }
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements.map((s) => original.get(s) ?? s));
            statements.forEach((s, i) => {
              const q = captured.get(s);
              if (q) q.rowsRead += results[i]?.meta?.rows_read ?? 0;
            });
            return results;
          };
        }
        if (property !== "prepare") {
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (query: string) => {
          const entry: CapturedQuery = { sql: query, parameters: [], rowsRead: 0 };
          queries.push(entry);
          const wrapStmt = (raw: D1PreparedStatement): D1PreparedStatement => {
            const proxy = new Proxy(raw, {
              get(t, p) {
                if (p === "bind") {
                  return (...args: unknown[]) => {
                    entry.parameters = args;
                    return wrapStmt(t.bind(...args));
                  };
                }
                const value = Reflect.get(t, p, t);
                if (typeof value !== "function") return value;
                return async (...args: unknown[]) => {
                  const res = await value.apply(t, args);
                  if (res && typeof res === "object" && "meta" in res) {
                    const meta = (res as { meta?: { rows_read?: number } }).meta;
                    entry.rowsRead += meta?.rows_read ?? 0;
                  }
                  return res;
                };
              },
            });
            original.set(proxy, raw);
            captured.set(proxy, entry);
            return proxy;
          };
          return wrapStmt(target.prepare(query));
        };
      },
    });
  }
  return { binding: wrap(binding) as D1Database, queries };
}

async function explainPlan(query: CapturedQuery): Promise<string[]> {
  const res = await env.BOKLI_DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
    .bind(...query.parameters)
    .all<{ detail: string }>();
  return res.results.map((r) => r.detail);
}

async function seedFiveYears() {
  const months: string[] = [];
  for (let y = 2021; y <= 2025; y++) {
    for (let m = 1; m <= 12; m++) {
      if (y === 2021 && m === 1) continue;
      months.push(`${y}-${String(m).padStart(2, "0")}`);
    }
  }
  months.push("2026-01");

  const categories = ["restock", "gas", "transport", "wages-daily", "maintenance"] as const;
  const opexTypes = ["rental", "utilities", "wages", "other"] as const;
  const statements: D1PreparedStatement[] = [];
  let sheetId = 0;

  for (let mi = 0; mi < months.length; mi++) {
    const month = months[mi];
    const sheetRows: string[] = [];
    const costRows: string[] = [];
    for (let d = 1; d <= 26; d++) {
      sheetId++;
      const date = `${month}-${String(d).padStart(2, "0")}`;
      sheetRows.push(`(${sheetId},'${date}',1000,500)`);
      for (let l = 0; l < 10; l++) {
        costRows.push(`(${sheetId},10,'${categories[l % categories.length]}','l-${l}')`);
      }
    }
    statements.push(env.BOKLI_DB.prepare(`INSERT INTO daily_sheets(id,date,cash_sen,tng_sen) VALUES ${sheetRows.join(",")}`));
    for (let i = 0; i < costRows.length; i += 130) {
      statements.push(
        env.BOKLI_DB.prepare(`INSERT INTO cost_lines(daily_sheet_id,amount_sen,category,note) VALUES ${costRows.slice(i, i + 130).join(",")}`),
      );
    }
    const opexRows = Array.from({ length: 5 }, (_, i) => `('${month}','${opexTypes[i % opexTypes.length]}',200,'op-${i}')`);
    statements.push(env.BOKLI_DB.prepare(`INSERT INTO operating_expenses(month,type,amount_sen,note) VALUES ${opexRows.join(",")}`));

    if (mi < 58) {
      const snapRev = month === "2024-06" ? 41000 : 39000;
      const snapGross = snapRev - 2600;
      const snapNet = snapGross - 1000;
      statements.push(
        env.BOKLI_DB.prepare(
          `INSERT INTO month_closes(month,revenue_sen,daily_cost_sen,gross_sen,operating_sen,net_sen,cash_on_hand_sen,tng_on_hand_sen,closed_at) VALUES ('${month}',${snapRev},2600,${snapGross},1000,${snapNet},22400,${snapNet - 22400},'2025-12-31T00:00:00Z')`,
        ),
      );
    } else if (mi === 58) {
      statements.push(
        env.BOKLI_DB.prepare(
          `INSERT INTO month_closes(month,revenue_sen,daily_cost_sen,gross_sen,operating_sen,net_sen,cash_on_hand_sen,tng_on_hand_sen,closed_at,reopened_at,reopen_reason) VALUES ('${month}',10000,500,9500,500,9000,5000,4000,'2025-12-31T00:00:00Z','2026-01-02T00:00:00Z','audit')`,
        ),
      );
    }
  }
  await env.BOKLI_DB.batch(statements);
}

let key: SigningKey;
beforeAll(async () => {
  key = await signingKey();
});
beforeEach(async () => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
  await applyD1Migrations(env.BOKLI_DB, env.TEST_MIGRATIONS);
  await seedIdentity();
});
afterEach(() => {
  vi.useRealTimers();
  fetchMock.assertNoPendingInterceptors();
  fetchMock.deactivate();
});

it("skips closed months and uses indexed date ranges on multi-year dashboard, expenses, and close reads", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-15T04:00:00Z"));
  await seedFiveYears();
  const jwt = await token(key);

  async function measure(path: string) {
    const measured = measureRowsRead(env.BOKLI_DB);
    jwks([key]);
    const response = await worker.fetch(
      new Request(`https://synthetic.invalid/api/cloud-v1/${path}`, {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      }),
      { ...env, BOKLI_DB: measured.binding },
    );
    expect(response.status, path).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    const plans = await Promise.all(measured.queries.map(explainPlan));
    const totalRowsRead = measured.queries.reduce((sum, q) => sum + q.rowsRead, 0);
    return { body, queries: measured.queries, plans, totalRowsRead };
  }

  const dashDefault = await measure("dashboard");
  const dashClosed = await measure("dashboard?month=2024-06");
  const dashReopened = await measure("dashboard?month=2025-12");
  const expDefault = await measure("expenses");
  const closeDefault = await measure("close");
  const closeClosed = await measure("close?month=2024-06");

  expect(dashDefault.body.activeMonth).toBe("2026-01");
  expect(dashDefault.body.tiles).toHaveLength(60);
  expect(dashDefault.body.split).toEqual({ cashSen: 26000, tngSen: 13000, totalSen: 39000 });
  expect(dashClosed.body.activeMonth).toBe("2024-06");
  expect(dashClosed.body.split).toEqual({ cashSen: 26000, tngSen: 13000, totalSen: 39000 });
  expect(dashClosed.body.tile).toMatchObject({ month: "2024-06", status: "closed", revenueSen: 41000, dailyCostSen: 2600, netSen: 37400, balanced: true });
  expect(dashReopened.body.tile).toMatchObject({ month: "2025-12", status: "reopened", revenueSen: 39000, dailyCostSen: 2600, operatingSen: 1000, netSen: 35400 });
  expect(expDefault.body.availableMonths).toHaveLength(60);
  expect(closeDefault.body.availableMonths).toHaveLength(60);
  expect(closeClosed.body.closeRecord).toMatchObject({ month: "2024-06", revenueSen: 41000, balanced: true });

  for (const [label, result] of [["dashboard", dashDefault], ["dashboard?month=2024-06", dashClosed]] as const) {
    const readPlans = result.plans.slice(1);
    for (const [idx, plan] of readPlans.entries()) {
      const text = plan.join("\n");
      expect(text, `${label} query ${idx + 1} must not full-scan cost_lines, daily_sheets, or operating_expenses:\n${text}`).not.toMatch(/SCAN (?:cost_lines|l|daily_sheets|s|operating_expenses)\b/);
      expect(text, `${label} query ${idx + 1} must use uq_daily_sheets_date:\n${text}`).toContain("uq_daily_sheets_date");
      expect(text, `${label} query ${idx + 1} must use ix_cost_lines_sheet:\n${text}`).toContain("ix_cost_lines_sheet");
    }
    expect(result.plans[1].join("\n"), `${label} monthsQuery must use ix_operating_expenses_month`).toContain("ix_operating_expenses_month");
    for (const idx of [2, 3]) {
      const text = result.plans[idx].join("\n");
      expect(text, `${label} query ${idx} must use indexed date range:\n${text}`).toContain("uq_daily_sheets_date (date>? AND date<?)");
    }
  }

  const expMonthListPlan = expDefault.plans[1].join("\n");
  expect(expMonthListPlan, `expenses monthList must not touch cost_lines:\n${expMonthListPlan}`).not.toContain("cost_lines");
  expect(expMonthListPlan, `expenses monthList must not full-scan operating_expenses:\n${expMonthListPlan}`).not.toMatch(/SCAN operating_expenses\b/);
  expect(expMonthListPlan, `expenses monthList must use uq_daily_sheets_date:\n${expMonthListPlan}`).toContain("uq_daily_sheets_date (date<?)");
  expect(expMonthListPlan, `expenses monthList must use ix_operating_expenses_month:\n${expMonthListPlan}`).toContain("ix_operating_expenses_month (month<?)");
  const expListPlan = expDefault.plans[2].join("\n");
  expect(expListPlan, `expenses list active subquery must use bounded uq_daily_sheets_date:\n${expListPlan}`).toContain("uq_daily_sheets_date (date<?)");

  const closeMonthListPlan = closeDefault.plans[1].join("\n");
  expect(closeMonthListPlan, `close monthList must not touch cost_lines:\n${closeMonthListPlan}`).not.toContain("cost_lines");
  expect(closeMonthListPlan, `close monthList must not full-scan operating_expenses:\n${closeMonthListPlan}`).not.toMatch(/SCAN operating_expenses\b/);
  expect(closeMonthListPlan, `close monthList must use uq_daily_sheets_date:\n${closeMonthListPlan}`).toContain("uq_daily_sheets_date (date<?)");
  expect(closeMonthListPlan, `close monthList must use ix_operating_expenses_month:\n${closeMonthListPlan}`).toContain("ix_operating_expenses_month (month<?)");

  expect(dashDefault.totalRowsRead, "dashboard total rows_read > 0").toBeGreaterThan(0);
  expect(dashDefault.queries[1].rowsRead, "dashboard monthsQuery rows_read > 0").toBeGreaterThan(0);
  expect(dashDefault.queries[2].rowsRead, "dashboard trend rows_read > 0").toBeGreaterThan(0);
  expect(dashDefault.queries[3].rowsRead, "dashboard category rows_read > 0").toBeGreaterThan(0);
  expect(expDefault.queries[1].rowsRead, "expenses month-list rows_read > 0").toBeGreaterThan(0);
  expect(expDefault.queries[2].rowsRead, "expenses list rows_read > 0").toBeGreaterThan(0);
  expect(closeDefault.queries[1].rowsRead, "close month-list rows_read > 0").toBeGreaterThan(0);

  expect(dashDefault.totalRowsRead, "dashboard total rows_read").toBeLessThan(8000);
  expect(dashDefault.queries[2].rowsRead, "dashboard trend rows_read").toBeLessThan(800);
  expect(dashDefault.queries[3].rowsRead, "dashboard category rows_read").toBeLessThan(800);
  expect(dashClosed.totalRowsRead, "closed-month dashboard total rows_read").toBeLessThan(8000);
  expect(expDefault.queries[1].rowsRead, "expenses month-list rows_read").toBeLessThan(2500);
  expect(expDefault.queries[2].rowsRead, "expenses list rows_read").toBeLessThan(50);
  expect(closeDefault.queries[1].rowsRead, "close month-list rows_read").toBeLessThan(2500);

  const closedSheet = await env.BOKLI_DB.prepare("SELECT id FROM daily_sheets WHERE date='2022-05-01'").first<{ id: number }>();
  expect(closedSheet).not.toBeNull();
  const extraRows = Array.from({ length: 500 }, (_, i) => `(${closedSheet!.id},10,'gas','extra-${i}')`);
  const extraInserts: D1PreparedStatement[] = [
    env.BOKLI_DB.prepare("UPDATE month_closes SET reopened_at='2026-01-02T00:00:00Z' WHERE month='2022-05'"),
  ];
  for (let i = 0; i < extraRows.length; i += 100) {
    extraInserts.push(
      env.BOKLI_DB.prepare(`INSERT INTO cost_lines(daily_sheet_id,amount_sen,category,note) VALUES ${extraRows.slice(i, i + 100).join(",")}`),
    );
  }
  extraInserts.push(env.BOKLI_DB.prepare("UPDATE month_closes SET reopened_at=NULL WHERE month='2022-05'"));
  await env.BOKLI_DB.batch(extraInserts);

  const dashAfter = await measure("dashboard");
  const expAfter = await measure("expenses");
  const closeAfter = await measure("close");
  expect(dashAfter.totalRowsRead, "dashboard ignores closed-month Cost Lines").toBe(dashDefault.totalRowsRead);
  expect(expAfter.queries[1].rowsRead, "expenses monthList ignores closed-month Cost Lines").toBe(expDefault.queries[1].rowsRead);
  expect(expAfter.queries[2].rowsRead, "expenses list ignores closed-month Cost Lines").toBe(expDefault.queries[2].rowsRead);
  expect(closeAfter.queries[1].rowsRead, "close monthList ignores closed-month Cost Lines").toBe(closeDefault.queries[1].rowsRead);
}, 60000);
