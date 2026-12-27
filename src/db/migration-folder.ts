import { readMigrationFiles } from "drizzle-orm/migrator";
import fs from "node:fs";
import path from "node:path";
import { migrationsBefore } from "./migrations-before";

export function copyMigrationsBefore(tag: string, target: string) {
  fs.cpSync("drizzle", target, { recursive: true });
  const journalPath = path.join(target, "meta/_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
  journal.entries = migrationsBefore(journal.entries, tag);
  fs.writeFileSync(journalPath, JSON.stringify(journal));
}

export const migrationHashes = () => readMigrationFiles({ migrationsFolder: "drizzle" }).map((migration) => migration.hash);
