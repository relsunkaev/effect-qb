import * as Effect from "effect/Effect"

import { databaseSnapshot } from "../internal/postgres-inspection.js"
import { runNodePlatform, type PlatformServices } from "../internal/node-platform.js"
import type { EffectDbConfig } from "../internal/postgres-config.js"
import { planPostgresSchemaDiff, type SchemaChange, type SchemaPlan } from "../internal/postgres-schema-diff.js"
import type { ExecutableChange } from "../internal/postgres-operation.js"
import { discoverSourceSchemaEffect, type DiscoveredSourceSchema } from "../internal/postgres-source-discovery.js"
import { filterDiscoveredSourceSchema } from "../internal/postgres-source-filter.js"

export { managedMigrationTableKey, withoutManagedMigrationTable } from "../internal/postgres-inspection.js"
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
    const database = yield* databaseSnapshot(config, databaseUrl)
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
