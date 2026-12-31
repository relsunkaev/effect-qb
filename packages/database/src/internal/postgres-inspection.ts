import * as Effect from "effect/Effect"

import type { EffectDbConfig } from "./postgres-config.js"
import { introspectPostgresSchema } from "./postgres-introspector.js"
import { withoutManagedMigrationTable } from "./postgres-migration-table.js"
import { resolveMigrationTable, withReadOnlySnapshot } from "./postgres-runtime.js"

export const databaseModel = (config: EffectDbConfig, table: string) =>
  Effect.map(introspectPostgresSchema(config.filter), (database) =>
    withoutManagedMigrationTable(database, table))

export const databaseSnapshot = (config: EffectDbConfig, url: string) =>
  withReadOnlySnapshot(url, Effect.flatMap(resolveMigrationTable(config.migrations.table), (table) =>
    databaseModel(config, table)))
