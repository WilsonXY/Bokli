import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach } from "vitest";
import { copyMigrationsBefore, migrationHashes } from "./migration-folder";
import { monthLockCases, type LockDb } from "./month-lock-cases";

const baseline = fs.mkdtempSync(path.join(os.tmpdir(), "bokli-lock-baseline-"));
copyMigrationsBefore("0009_month_close_protections", baseline);

let sqlite: Database.Database;
beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
});
afterEach(() => sqlite.close());
afterAll(() => fs.rmSync(baseline, { recursive: true, force: true }));
const db: LockDb = {
  async run(sql, ...values) {
    const statement = sqlite.prepare(sql);
    if (statement.reader) return statement.all(...values) as Record<string, string | number | null>[];
    statement.run(...values);
    return [];
  },
  async batch(statements) { sqlite.transaction(() => statements.forEach(sql => sqlite.exec(sql)))(); },
  async baseline() { migrate(drizzle(sqlite), { migrationsFolder: baseline }); },
  async expand() { migrate(drizzle(sqlite), { migrationsFolder: "drizzle" }); },
  migrations: migrationHashes(),
};
monthLockCases(() => db);
