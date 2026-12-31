import * as Effect from "effect/Effect"

import { migrationDrift, verifyMigrationFiles, withMigrationInspection } from "../postgres/migrate.js"
import type { LoadedPostgresConfig } from "./postgres-config.js"
import { databaseModel } from "./postgres-inspection.js"
import { withoutManagedMigrationTable } from "./postgres-migration-table.js"
import { planPostgresSchemaDiff } from "./postgres-schema-diff.js"
import { readSnapshot } from "./postgres-snapshot.js"
import { sourceModel } from "./postgres-source-discovery.js"
import { filterSchemaModel } from "./postgres-source-filter.js"

export const planFromSnapshot = (loaded: LoadedPostgresConfig, path: string) =>
  Effect.gen(function*() {
    const previous = yield* readSnapshot(path)
    const source = yield* sourceModel(loaded)
    const filtered = filterSchemaModel(previous, loaded.config.filter)
    return planPostgresSchemaDiff(source, withoutManagedMigrationTable(filtered, loaded.config.migrations.table))
  })

export const checkDatabase = (loaded: LoadedPostgresConfig, url: string) =>
  Effect.gen(function*() {
    const source = yield* sourceModel(loaded)
    return yield* withMigrationInspection(loaded, url, (state, table) => Effect.gen(function*() {
      const plan = planPostgresSchemaDiff(source, yield* databaseModel(loaded.config, table))
      const ledger = migrationDrift(state)
      const drift = plan.changes.length > 0 || Object.values(ledger).some((names) => names.length > 0)
      return { plan, ledger, drift }
    }))
  })

export const verifyDatabase = (loaded: LoadedPostgresConfig, disposableUrl: string, rollback: boolean) =>
  Effect.gen(function*() {
    const source = yield* sourceModel(loaded)
    return yield* verifyMigrationFiles(loaded, disposableUrl, (files, table) => Effect.gen(function*() {
      const plan = planPostgresSchemaDiff(source, yield* databaseModel(loaded.config, table))
      return { plan, migrations: files.map((file) => file.name), drift: plan.changes.length > 0 }
    }), { rollback })
  })
