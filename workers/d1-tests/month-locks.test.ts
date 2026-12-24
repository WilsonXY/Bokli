import { applyD1Migrations, env } from "cloudflare:test";
import { migrationsBefore } from "../../src/db/migrations-before";
import { monthLockCases, type LockDb, type SqlValue } from "../../src/db/month-lock-cases";

const db: LockDb = {
  async run(sql, ...values) {
    return (await env.BOKLI_TEST_DB.prepare(sql).bind(...values).all<Record<string, SqlValue>>()).results;
  },
  async batch(statements) { await env.BOKLI_TEST_DB.batch(statements.map(sql => env.BOKLI_TEST_DB.prepare(sql))); },
  async baseline() { await applyD1Migrations(env.BOKLI_TEST_DB, migrationsBefore(env.TEST_MIGRATIONS, "0009_month_close_protections")); },
  async expand() { await applyD1Migrations(env.BOKLI_TEST_DB, env.TEST_MIGRATIONS); },
  migrations: env.TEST_MIGRATIONS.map(migration => migration.name),
};
monthLockCases(() => db);
