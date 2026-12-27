import { applyD1Migrations, env } from "cloudflare:test";
import { emailMappingCases } from "../../src/db/email-mapping-cases";
import { migrationsBefore } from "../../src/db/migrations-before";
import type { SqlValue } from "../../src/db/month-lock-cases";
emailMappingCases(()=>({
  async run(sql,...values){return (await env.BOKLI_TEST_DB.prepare(sql).bind(...values).all<Record<string,SqlValue>>()).results;},
  async batch(statements){await env.BOKLI_TEST_DB.batch(statements.map(s=>env.BOKLI_TEST_DB.prepare(s)));},
  async baseline(){await applyD1Migrations(env.BOKLI_TEST_DB,migrationsBefore(env.TEST_MIGRATIONS,"0010_user_email_mapping"));},
  async expand(){await applyD1Migrations(env.BOKLI_TEST_DB,env.TEST_MIGRATIONS);},
  migrations:env.TEST_MIGRATIONS.map(migration=>migration.name),
}));
