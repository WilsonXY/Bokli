export function migrationsBefore<T extends { tag: string } | { name: string }>(migrations: T[], tag: string): T[] {
  const index = migrations.findIndex((migration) =>
    ("tag" in migration ? migration.tag : migration.name.replace(/\.sql$/, "")) === tag);
  if (index < 0) throw new Error(`No migration is named ${tag}`);
  return migrations.slice(0, index);
}
