#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { seedSql } from "./cloud-local.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.join(root, "workers/wrangler.json");
const OPERATOR = "operator@staging.invalid";
const ADMIN = "admin@staging.invalid";
const MARKER = "staging_marker";

export function assertSeparateDatabases(config) {
  const { staging, production } = config.env;
  const shared = staging.d1_databases.some((s) => production.d1_databases.some((p) =>
    s.database_id === p.database_id || s.database_name === p.database_name));
  if (shared || staging.name === production.name) throw new Error("REFUSED: staging points at production's Worker or database");
}

function main(action, target) {
  if (!["prepare", "reset"].includes(action)) throw new Error("usage: staging-db.mjs prepare|reset [--local --persist-to <dir>]");
  assertSeparateDatabases(JSON.parse(fs.readFileSync(configPath, "utf8")));
  const owner = process.env.STAGING_OWNER_EMAIL ?? "";
  if (!/^[!-&(-?A-~]+@[!-&(-?A-~]+\.[!-&(-?A-~]+$/.test(owner) || owner !== owner.toLowerCase() || owner.length > 254) throw new Error("Set STAGING_OWNER_EMAIL to the email you sign in to staging with, in lowercase");
  const where = target.length ? target : ["--remote"];
  const d1 = (...args) => {
    const result = spawnSync(path.join(root, "node_modules/.bin/wrangler"),
      ["d1", ...args, "--config", configPath, "--env", "staging", ...where], { encoding: "utf8", env: { ...process.env, CI: "1" } });
    if (result.status !== 0) throw new Error(`wrangler d1 ${args[0]} failed\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  const query = (sql) => JSON.parse(d1("execute", "BOKLI_DB", "--json", "--command", sql)).at(-1).results;

  const tables = query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'")
    .map((row) => row.name);
  if (tables.length && !tables.includes(MARKER)) throw new Error(`REFUSED: this is not the staging database (it has tables but no ${MARKER})`);
  if (action === "prepare") {
    const replaced = tables.includes("d1_migrations") && query("SELECT name FROM d1_migrations").some(({ name }) => !fs.existsSync(path.join(root, "drizzle", name)));
    const filled = tables.includes("user_emails") && query(`SELECT count(*) AS n FROM user_emails WHERE email='${OPERATOR}'`)[0].n === 1;
    if (replaced || !filled) console.log("::warning::Staging had no usable data from an earlier run, so new database steps ran on an empty database, not on used data");
    if (tables.length && !replaced) return d1("migrations", "apply", "BOKLI_DB");
  }

  query(`PRAGMA defer_foreign_keys=on; CREATE TABLE IF NOT EXISTS ${MARKER}(id integer);
    ${tables.filter((name) => name !== MARKER).map((name) => `DROP TABLE "${name}";`).join(" ")}`);
  d1("migrations", "apply", "BOKLI_DB");
  query(`${seedSql(OPERATOR, ADMIN)}
    INSERT INTO users(id,username,password_hash,role) VALUES (3,'owner','cloud-access-only','Admin');
    INSERT INTO user_emails(email,user_id) VALUES ('${owner}',3);`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [action, ...target] = process.argv.slice(2);
    main(action, target);
    console.log(`staging database: ${action} done`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
