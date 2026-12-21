import { afterAll, beforeAll, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertSeparateDatabases } from "../staging-db.mjs";

const wranglerConfig = JSON.parse(fs.readFileSync("workers/wrangler.json", "utf8"));
const state = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-staging-db-"));
const local = ["--local", "--persist-to", state];
const env = { ...process.env, STAGING_OWNER_EMAIL: "owner@example.invalid", WRANGLER_SEND_METRICS: "false", CI: "1" };
const run = (command, args) => spawnSync(command, args, { encoding: "utf8", env });
const staging = (action, extra = {}) => spawnSync("node", ["scripts/staging-db.mjs", action, ...local], { encoding: "utf8", env: { ...env, ...extra } });
const query = (sql) => {
  const result = run("node_modules/.bin/wrangler", ["d1", "execute", "BOKLI_DB", "--config", "workers/wrangler.json", "--env", "staging", ...local, "--json", "--command", sql]);
  if (result.status !== 0) throw new Error(result.stderr + result.stdout);
  return JSON.parse(result.stdout).at(-1).results;
};
const people = "SELECT u.id, u.role, e.email FROM users u JOIN user_emails e ON e.user_id=u.id ORDER BY u.id";

beforeAll(() => {
  const result = staging("reset");
  if (result.status !== 0) throw new Error(result.stderr + result.stdout);
}, 120000);
afterAll(() => fs.rmSync(state, { recursive: true, force: true }));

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
it("fills an empty database with fake people and books", () => {
  expect(query(people)).toEqual([
    { id: 1, role: "Operator", email: "operator@staging.invalid" },
    { id: 2, role: "Admin", email: "admin@staging.invalid" },
    { id: 3, role: "Admin", email: "owner@example.invalid" },
  ]);
  expect(query("SELECT count(*) AS n FROM daily_sheets")).toEqual([{ n: 3 }]);
}, 60000);
it("resets a used staging database, permanent history included", () => {
  query(`INSERT INTO daily_sheets(date,cash_sen,tng_sen) VALUES ('2020-01-05',1,1);
    INSERT INTO operating_expense_add_requests(idempotency_key,month,type,amount_sen,result) VALUES ('k','2020-01','rental',1,'{}')`);
  expect(() => query("DELETE FROM operating_expense_add_requests")).toThrow();
  const result = staging("reset");
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(query("SELECT count(*) AS n FROM operating_expense_add_requests")).toEqual([{ n: 0 }]);
  expect(query("SELECT count(*) AS n FROM daily_sheets")).toEqual([{ n: 3 }]);
  expect(query("SELECT count(*) AS n FROM d1_migrations")).toEqual([{ n: fs.readdirSync("drizzle").filter((f) => f.endsWith(".sql")).length }]);
}, 120000);
it("prepare keeps used data when every applied database step is still in the checkout", () => {
  query("INSERT INTO daily_sheets(date,cash_sen,tng_sen) VALUES ('2020-01-06',1,1)");
  const result = staging("prepare");
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(query("SELECT count(*) AS n FROM daily_sheets")).toEqual([{ n: 4 }]);
}, 60000);
it("prepare starts over when staging has a database step that was replaced before release", () => {
  query("CREATE TABLE replaced_step(id integer); INSERT INTO d1_migrations(name) VALUES ('0099_replaced.sql')");
  const result = staging("prepare");
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(query("SELECT name FROM sqlite_master WHERE name='replaced_step'")).toEqual([]);
  expect(query("SELECT name FROM d1_migrations WHERE name='0099_replaced.sql'")).toEqual([]);
  expect(query("SELECT count(*) AS n FROM daily_sheets")).toEqual([{ n: 3 }]);
}, 60000);
it("refuses a missing or malformed owner email before touching anything", () => {
  for (const email of ["", "not-an-email", "a'b@example.invalid"]) {
    const result = staging("reset", { STAGING_OWNER_EMAIL: email });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("STAGING_OWNER_EMAIL");
  }
  expect(query("SELECT count(*) AS n FROM daily_sheets")).toEqual([{ n: 3 }]);
}, 60000);
it("refuses to prepare or reset a database with people but no staging marker", () => {
  query("UPDATE user_emails SET email='mom@example.invalid' WHERE user_id=1");
  for (const action of ["prepare", "reset"]) {
    const result = staging(action);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("not the staging database");
  }
  expect(query("SELECT count(*) AS n FROM daily_sheets")).toEqual([{ n: 3 }]);
}, 60000);
