import * as Effect from "effect/Effect"
import type { CatalogModel } from "./postgres-catalog-graph.js"

import { objectKey } from "./postgres-catalog-refs.js"
import type { EffectDbConfig } from "./postgres-config.js"
import { parseQualifiedIdentifier } from "./postgres-identifier.js"
import { introspectPostgresSchema } from "./postgres-introspector.js"
import { resolveMigrationTable, withReadOnlySnapshot } from "./postgres-runtime.js"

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

export const databaseModel = (config: EffectDbConfig, table: string) =>
  Effect.map(introspectPostgresSchema(config.filter), (database) =>
    withoutManagedMigrationTable(database, table))

export const databaseSnapshot = (config: EffectDbConfig, url: string) =>
  withReadOnlySnapshot(url, Effect.flatMap(resolveMigrationTable(config.migrations.table), (table) =>
    databaseModel(config, table)))
