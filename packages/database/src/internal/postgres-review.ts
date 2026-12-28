import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as SqlClient from "effect/sql/SqlClient"
import type { SchemaModel } from "effect-qb/postgres/metadata"

import * as Catalog from "../postgres/catalog.js"
import {
  migrationDrift,
  verifyMigrationFiles,
  withMigrationInspection
} from "../postgres/migrate.js"
import {
  selectedPostgresSchemaChanges,
  skippedPostgresSchemaChanges,
  withoutManagedMigrationTable,
  type SchemaPlan
} from "../postgres/push.js"
import type { LoadedPostgresConfig } from "./postgres-config.js"
import { introspectPostgresSchema } from "./postgres-introspector.js"
import { providePostgresUrl } from "./postgres-runtime.js"
import { planPostgresSchemaDiff } from "./postgres-schema-diff.js"
import { discoverSourceSchemaEffect } from "./postgres-source-discovery.js"
import { filterDiscoveredSourceSchema, filterSchemaModel } from "./postgres-source-filter.js"

export const sourceModel = ({ cwd, config }: LoadedPostgresConfig) =>
  Effect.map(discoverSourceSchemaEffect(cwd, config.source), (discovered) =>
    filterDiscoveredSourceSchema(discovered, config.filter).model)

const databaseModel = ({ config }: LoadedPostgresConfig) =>
  Effect.map(introspectPostgresSchema(config.filter), (database) =>
    withoutManagedMigrationTable(database, config.migrations.table))

export const databaseSnapshot = (loaded: LoadedPostgresConfig, url: string) =>
  providePostgresUrl(url, Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("set transaction isolation level repeatable read, read only")
      return yield* databaseModel(loaded)
    }))))

export const encodeSnapshot = (model: SchemaModel) =>
  Effect.try(() => Catalog.encode(Catalog.fromModel(model)))

const readSnapshot = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const input = yield* fs.readFileString(path)
    return yield* Catalog.decodeEffect(input).pipe(
      Effect.map(Catalog.toModel),
      Effect.mapError((cause) => new Error(`Invalid schema snapshot '${path}'`, { cause }))
    )
  })

export const diffSnapshots = (from: string, to: string) =>
  Effect.gen(function*() {
    const previous = yield* readSnapshot(from)
    const next = yield* readSnapshot(to)
    return planPostgresSchemaDiff(next, previous)
  })

export const planFromSnapshot = (loaded: LoadedPostgresConfig, path: string) =>
  Effect.gen(function*() {
    const previous = yield* readSnapshot(path)
    const source = yield* sourceModel(loaded)
    const filtered = filterSchemaModel(previous, loaded.config.filter)
    return planPostgresSchemaDiff(source, withoutManagedMigrationTable(filtered, loaded.config.migrations.table))
  })

export const reviewPlan = (plan: SchemaPlan, allowDestructive: boolean) => ({
  version: 1,
  dialect: "postgres",
  changes: plan.changes,
  selected: selectedPostgresSchemaChanges(plan, allowDestructive).map((change) => change.id),
  skipped: skippedPostgresSchemaChanges(plan, allowDestructive).map((change) => change.id)
})

export const checkDatabase = (loaded: LoadedPostgresConfig, url: string) =>
  Effect.gen(function*() {
    const source = yield* sourceModel(loaded)
    return yield* withMigrationInspection(loaded, url, (state) => Effect.gen(function*() {
      const plan = planPostgresSchemaDiff(source, yield* databaseModel(loaded))
      const ledger = migrationDrift(state)
      const drift = plan.changes.length > 0 || Object.values(ledger).some((names) => names.length > 0)
      return { plan, ledger, drift }
    }))
  })

export const verifyDatabase = (loaded: LoadedPostgresConfig, disposableUrl: string, rollback: boolean) =>
  Effect.gen(function*() {
    const source = yield* sourceModel(loaded)
    return yield* verifyMigrationFiles(loaded, disposableUrl, (files) => Effect.gen(function*() {
      const plan = planPostgresSchemaDiff(source, yield* databaseModel(loaded))
      return { plan, migrations: files.map((file) => file.name), drift: plan.changes.length > 0 }
    }), { rollback })
  })
