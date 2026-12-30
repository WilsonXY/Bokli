import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertSeparateDatabases } from "../staging-db.mjs";

const wranglerConfig = JSON.parse(fs.readFileSync("workers/wrangler.json", "utf8"));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-staging-db-"));
const seeded = path.join(root, "seeded");
const d1Folder = "v3/d1/miniflare-D1DatabaseObject";
const env = { ...process.env, STAGING_OWNER_EMAIL: "owner@example.invalid", WRANGLER_SEND_METRICS: "false", CI: "1" };
const run = (command, args, extra = {}) => new Promise((resolve) => {
  execFile(command, args, { encoding: "utf8", env: { ...env, ...extra } }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
});
function database(name, { empty = false } = {}) {
  const state = path.join(root, name);
  if (!empty && fs.existsSync(seeded)) fs.cpSync(seeded, state, { recursive: true });
  const local = ["--local", "--persist-to", state];
  const open = (use) => {
    const file = fs.readdirSync(path.join(seeded, d1Folder)).find((name) => /^[0-9a-f]{64}\.sqlite$/.test(name));
    fs.mkdirSync(path.join(state, d1Folder), { recursive: true });
    const sqlite = new Database(path.join(state, d1Folder, file));
    try { return use(sqlite); } finally { sqlite.close(); }
  };
  return {
    staging: (action, extra) => run("node", ["scripts/staging-db.mjs", action, ...local], extra),
    query: (sql) => open((sqlite) => sqlite.prepare(sql).all()),
    change: (sql) => open((sqlite) => sqlite.exec(sql)),
  };
}
const sheets = "SELECT count(*) AS n FROM daily_sheets";
const addSheet = "INSERT INTO daily_sheets(date,cash_sen,tng_sen) VALUES ('2020-01-05',1,1)";

beforeAll(async () => {
  const result = await database("seeded").staging("reset");
  if (result.status !== 0) throw new Error(result.stderr + result.stdout);
}, 60000);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it("staging in the real config has its own Worker and database", () => {
  expect(() => assertSeparateDatabases(wranglerConfig)).not.toThrow();
  expect(wranglerConfig.env.staging.triggers).toBeUndefined();
  expect(wranglerConfig.env.production.vars.ACCESS_TEST_SERVICE_IDS).toBeUndefined();
});
it.each([
  ["database id", (c) => { c.env.staging.d1_databases[0].database_id = c.env.production.d1_databases[0].database_id; }],
  ["database name", (c) => { c.env.staging.d1_databases[0].database_name = c.env.production.d1_databases[0].database_name; }],
  ["Worker name", (c) => { c.env.staging.name = c.env.production.name; }],
  ["extra production binding", (c) => { c.env.staging.d1_databases.push({ ...c.env.production.d1_databases[0], binding: "OTHER" }); }],
])("refuses a config where staging shares production's %s", (_name, change) => {
  const config = structuredClone(wranglerConfig);
  change(config);
  expect(() => assertSeparateDatabases(config)).toThrow(/production/);
});

describe.concurrent("on a local database", { timeout: 120000 }, () => {
  it("fills an empty database with fake people and books", ({ expect }) => {
    const { query } = database("filled");
    expect(query("SELECT u.id, u.role, e.email FROM users u JOIN user_emails e ON e.user_id=u.id ORDER BY u.id")).toEqual([
      { id: 1, role: "Operator", email: "operator@staging.invalid" },
      { id: 2, role: "Admin", email: "admin@staging.invalid" },
      { id: 3, role: "Admin", email: "owner@example.invalid" },
    ]);
    expect(query(sheets)).toEqual([{ n: 3 }]);
  });
  it("resets used data, with a closed month and permanent history", async ({ expect }) => {
    const { query, change, staging } = database("used");
    change(`${addSheet};
      INSERT INTO operating_expense_add_requests(idempotency_key,month,type,amount_sen,result) VALUES ('k','2020-01','rental',1,'{}');
      INSERT INTO month_closes(month,revenue_sen,daily_cost_sen,gross_sen,operating_sen,net_sen,cash_on_hand_sen,tng_on_hand_sen)
        SELECT DISTINCT substr(date,1,7),0,0,0,0,0,0,0 FROM daily_sheets`);
    expect(() => change("DELETE FROM operating_expense_add_requests")).toThrow();
    expect(() => change("DELETE FROM cost_lines")).toThrow(/BOKLI_MONTH_LOCKED/);
    const result = await staging("reset");
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(query(`SELECT (SELECT count(*) FROM operating_expense_add_requests) AS requests, (SELECT count(*) FROM month_closes) AS closes,
      (${sheets}) AS sheets, (SELECT count(*) FROM d1_migrations) AS steps`))
      .toEqual([{ requests: 0, closes: 0, sheets: 3, steps: fs.readdirSync("drizzle").filter((f) => f.endsWith(".sql")).length }]);
  });
  it("prepare keeps used data and applies a missing database step", async ({ expect }) => {
    const { query, change, staging } = database("prepared");
    const repeatable = "0013_expense_changed_code.sql";
    change(`${addSheet}; DELETE FROM d1_migrations WHERE name='${repeatable}'`);
    const result = await staging("prepare");
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).not.toContain("::warning::");
    expect(query(sheets)).toEqual([{ n: 4 }]);
    expect(query(`SELECT name FROM d1_migrations WHERE name='${repeatable}'`)).toEqual([{ name: repeatable }]);
  });
  it("prepare starts over when staging has a database step that was replaced before release", async ({ expect }) => {
    const { query, change, staging } = database("replaced");
    change("CREATE TABLE replaced_step(id integer); INSERT INTO d1_migrations(name) VALUES ('0099_replaced.sql')");
    const result = await staging("prepare");
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("::warning::");
    expect(query("SELECT name FROM sqlite_master WHERE name='replaced_step' UNION ALL SELECT name FROM d1_migrations WHERE name='0099_replaced.sql'")).toEqual([]);
    expect(query(sheets)).toEqual([{ n: 3 }]);
  });
  it("prepare warns when an interrupted reset left nothing to rehearse on", async ({ expect }) => {
    const { query, change, staging } = database("interrupted", { empty: true });
    change("CREATE TABLE staging_marker(id integer)");
    for (const left of ["only the marker", "empty tables"]) {
      const result = await staging("prepare");
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(result.stdout, left).toContain("::warning::");
    }
    expect(query(sheets)).toEqual([{ n: 0 }]);
  });
  it("prepare warns when every Daily Sheet was deleted, even with the test logins present", async ({ expect }) => {
    const { change, staging } = database("no-sheets");
    change("DELETE FROM daily_sheets");
    const result = await staging("prepare");
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("::warning::");
  });
  it("run after run works on a brand new database", async ({ expect }) => {
    const { query, staging } = database("brand-new", { empty: true });
    for (const action of ["prepare", "reset", "prepare"]) {
      const result = await staging(action);
      expect(result.status, result.stderr + result.stdout).toBe(0);
    }
    expect(query(sheets)).toEqual([{ n: 3 }]);
  });
  it("refuses a missing, malformed or not normalized owner email", async ({ expect }) => {
    const { staging } = database("owner");
    for (const email of ["", "not-an-email", "a'b@example.invalid", "Owner@example.invalid", " owner@example.invalid", "a@b@example.invalid"]) {
      const result = await staging("reset", { STAGING_OWNER_EMAIL: email });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("STAGING_OWNER_EMAIL");
    }
  });
  it.each([
    ["books and people", "DROP TABLE staging_marker"],
    ["books but no people", "DROP TABLE staging_marker; DELETE FROM user_emails; DELETE FROM users"],
  ])("refuses to prepare or reset an unmarked database with %s", async (name, sql) => {
    const { query, change, staging } = database(name.replaceAll(/\W/g, "-"));
    change(sql);
    for (const action of ["prepare", "reset"]) {
      const result = await staging(action);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("not the staging database");
    }
    expect(query(sheets)).toEqual([{ n: 3 }]);
  });
});
