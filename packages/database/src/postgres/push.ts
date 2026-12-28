import type { SchemaModel } from "effect-qb/postgres/metadata"
import * as Effect from "effect/Effect"

import { objectKey } from "./catalog.js"
import { parseQualifiedIdentifier } from "../internal/postgres-schema-sql.js"
import { introspectPostgresSchema } from "../internal/postgres-introspector.js"
import { runNodePlatform, type PlatformServices } from "../internal/node-platform.js"
import type { EffectDbConfig } from "../internal/postgres-config.js"
import { providePostgresUrl } from "../internal/postgres-runtime.js"
import { planPostgresSchemaDiff, type SchemaChange, type SchemaPlan } from "../internal/postgres-schema-diff.js"
import type { ExecutableChange } from "../internal/postgres-operation.js"
import { discoverSourceSchemaEffect, type DiscoveredSourceSchema } from "../internal/postgres-source-discovery.js"
import { filterDiscoveredSourceSchema } from "../internal/postgres-source-filter.js"

export { planPostgresSchemaDiff }
export type { SchemaChange, SchemaPlan, ExecutableChange, ChangeRisk, LockEstimate } from "../internal/postgres-operation.js"

export const summarizeSelectedPostgresPlan = (
  label: string,
  changes: readonly SchemaChange[]
): readonly string[] =>
  changes.length === 0
    ? [`${label}: none`]
    : [
        `${label}:`,
        ...changes.map((change) => `  - ${change.summary}`)
      ]

export const selectedPostgresSchemaChanges = (
  plan: SchemaPlan,
  allowDestructive: boolean
): readonly ExecutableChange[] =>
  allowDestructive
    ? plan.executableChanges
    : plan.safeChanges

export const skippedPostgresSchemaChanges = (
  plan: SchemaPlan,
  allowDestructive: boolean
): readonly SchemaChange[] =>
  allowDestructive
    ? plan.manualChanges
    : plan.unsafeChanges

export const managedMigrationTableKey = (tableName: string): string => {
  const parts = parseQualifiedIdentifier(tableName) ?? tableName.split(".")
  return parts.length === 1
    ? objectKey(undefined, parts[0]!)
    : objectKey(parts[0], parts.slice(1).join("."))
}

export const withoutManagedMigrationTable = (
  model: SchemaModel,
  migrationTableName: string
): SchemaModel => {
  const ignoredKey = managedMigrationTableKey(migrationTableName)
  return {
    ...model,
    tables: model.tables.filter((table) => objectKey(table.schemaName, table.name) !== ignoredKey)
  }
}

export const loadPostgresSchemaPlanEffect = (
  cwd: string,
  config: EffectDbConfig,
  databaseUrl: string
): Effect.Effect<{
  readonly plan: SchemaPlan
  readonly discovered: DiscoveredSourceSchema
}, unknown, PlatformServices> =>
  Effect.gen(function*() {
    const discovered = filterDiscoveredSourceSchema(
      yield* discoverSourceSchemaEffect(cwd, config.source),
      config.filter
    )
    const database = withoutManagedMigrationTable(
      yield* providePostgresUrl(databaseUrl, introspectPostgresSchema(config.filter)),
      config.migrations.table
    )
    return {
      plan: planPostgresSchemaDiff(discovered.model, database),
      discovered
    }
  })

export const loadPostgresSchemaPlan = (
  cwd: string,
  config: EffectDbConfig,
  databaseUrl: string
): Promise<{
  readonly plan: SchemaPlan
  readonly discovered: DiscoveredSourceSchema
}> =>
  runNodePlatform(loadPostgresSchemaPlanEffect(cwd, config, databaseUrl))
