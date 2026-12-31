import type { CatalogModel } from "./postgres-catalog-model.js"
import { objectKey, parseQualifiedIdentifier } from "./postgres-identifier.js"

/** Offline callers with no connection use PostgreSQL's conventional public schema. */
export const managedMigrationTableKey = (tableName: string): string => {
  const parts = parseQualifiedIdentifier(tableName) ?? tableName.split(".")
  return parts.length === 1
    ? objectKey(undefined, parts[0]!)
    : objectKey(parts[0], parts.slice(1).join("."))
}

export const withoutManagedMigrationTable = (
  model: CatalogModel,
  migrationTableName: string
): CatalogModel => {
  const ignoredKey = managedMigrationTableKey(migrationTableName)
  return {
    ...model,
    tables: model.tables.filter((table) => objectKey(table.schemaName, table.name) !== ignoredKey)
  }
}
