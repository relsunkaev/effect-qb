import { Argument, Command, Flag } from "effect/cli"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Runtime from "effect/Runtime"
import * as Terminal from "effect/Terminal"

import { resolveDatabaseUrl } from "./internal/postgres-config.js"
import { migrationFileLabel } from "./internal/postgres-migration.js"
import {
  reviewPlan, selectedPostgresSchemaChanges, skippedPostgresSchemaChanges, summarizeSelectedPostgresPlan
} from "./internal/postgres-plan-summary.js"

// Parsing flags and help should not initialize SQL parsers, discovery or database clients.
const inspection = Effect.promise(() => import("./internal/postgres-inspection.js"))
const discovery = Effect.promise(() => import("./internal/postgres-source-discovery.js"))
const review = Effect.promise(() => import("./internal/postgres-review.js"))
const snapshots = Effect.promise(() => import("./internal/postgres-snapshot.js"))
const schemaPlans = Effect.promise(() => import("./postgres/push.js"))
const migrations = Effect.promise(() => import("./postgres/migrate.js"))
const migrationFiles = Effect.promise(() => import("./internal/postgres-migration-files.js"))

const outputLines = (lines: readonly string[]) =>
  lines.length === 0
    ? Effect.void
    : Effect.flatMap(Terminal.Terminal, (terminal) => terminal.display(`${lines.join("\n")}\n`))

const logInfoLines = (lines: readonly string[]) =>
  Effect.forEach(lines, (line) => Effect.logInfo(line), { discard: true })

const logWarningLines = (lines: readonly string[]) =>
  Effect.forEach(lines, (line) => Effect.logWarning(line), { discard: true })

const configOption = Flag.String("config").pipe(
  Flag.optional,
  Flag.withAlias("c"),
  Flag.withDescription("Path to effectdb.config.ts")
)

const urlOption = Flag.Redacted("url").pipe(
  Flag.map(Redacted.value),
  Flag.optional,
  Flag.withDescription("Override the Postgres connection URL")
)

const formatOption = Flag.Literals("format", ["text", "json"]).pipe(
  Flag.withDefault("text"),
  Flag.withDescription("Output a human-readable summary or a versioned JSON report")
)

const dryRunOption = Flag.Boolean("dry-run").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print the computed plan without writing")
)

const allowDestructiveOption = Flag.Boolean("allow-destructive").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Include destructive SQL instead of safe-only changes")
)

const nameOption = Flag.String("name").pipe(
  Flag.optional,
  Flag.withDescription("Migration name")
)

const stepsOption = Flag.Int("steps").pipe(
  Flag.optional,
  Flag.withDescription("Number of applied migrations to roll back")
)

const loadConfig = (explicitConfigPath: Option.Option<string>) =>
  Effect.gen(function*() {
    const { loadPostgresConfigEffect } = yield* Effect.promise(() => import("./internal/postgres-config-loader.js"))
    const loaded = yield* loadPostgresConfigEffect(process.cwd(), Option.getOrUndefined(explicitConfigPath))
    yield* Effect.logDebug("loaded database config", { cwd: loaded.cwd, path: loaded.path })
    return loaded
  })

const outputJson = (value: unknown) => outputLines([JSON.stringify(value)])

class DriftDetected extends Error {
  override readonly [Runtime.errorExitCode] = 2
}

export const push = Command.make(
  "push",
  {
    config: configOption,
    url: urlOption,
    dryRun: dryRunOption,
    allowDestructive: allowDestructiveOption,
    format: formatOption
  },
  ({ config, url, dryRun, allowDestructive, format }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const databaseUrl = resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      const { loadPostgresSchemaPlanEffect } = yield* schemaPlans
      const { plan, discovered } = yield* loadPostgresSchemaPlanEffect(loaded.cwd, loaded.config, databaseUrl)
      const selected = selectedPostgresSchemaChanges(plan, allowDestructive)
      const skipped = skippedPostgresSchemaChanges(plan, allowDestructive)
      if (format === "json") {
        yield* outputJson({ ...reviewPlan(plan, allowDestructive), dryRun })
      } else {
        yield* outputLines([
          `discovered ${discovered.model.tables.length} table(s) and ${discovered.model.enums.length} enum(s)`,
          ...summarizeSelectedPostgresPlan("planned changes", plan.changes),
          ...(dryRun && skipped.length > 0 ? summarizeSelectedPostgresPlan("skipped changes", skipped) : [])
        ])
      }
      if (dryRun) return
      if (selected.length > 0) {
        const { providePostgresUrl } = yield* Effect.promise(() => import("./internal/postgres-runtime.js"))
        const { applyStatements } = yield* Effect.promise(() => import("./internal/postgres-script.js"))
        yield* providePostgresUrl(
          databaseUrl,
          applyStatements(selected.map((change) => change.sql))
        )
        yield* Effect.logInfo(`applied ${selected.length} statement(s)`)
      } else {
        yield* Effect.logInfo("no executable statements selected")
      }
      if (skipped.length > 0) {
        yield* logWarningLines(summarizeSelectedPostgresPlan("skipped changes", skipped))
      }
    })
)

export const pull = Command.make(
  "pull",
  {
    config: configOption,
    url: urlOption,
    dryRun: dryRunOption
  },
  ({ config, url, dryRun }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const databaseUrl = resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      const { discoverConfiguredSource } = yield* discovery
      const { databaseSnapshot } = yield* inspection
      const discovered = yield* discoverConfiguredSource(loaded.cwd, loaded.config)
      const database = yield* databaseSnapshot(loaded.config, databaseUrl)
      const { planPostgresPullEffect, applyPullPlanEffect, summarizePullPlanEffect } =
        yield* Effect.promise(() => import("./postgres/pull.js"))
      const plan = yield* planPostgresPullEffect(
        loaded.cwd, loaded.config.source, discovered, database, loaded.config.filter
      )
      if (plan.updates.length === 0) {
        return yield* Effect.logInfo("schema definitions are already up to date")
      }
      yield* outputLines(yield* summarizePullPlanEffect(loaded.cwd, plan))
      if (!dryRun) {
        yield* applyPullPlanEffect(plan)
        yield* Effect.logInfo(`updated ${plan.updates.length} file(s)`)
      }
    })
)

export const snapshot = Command.make(
  "snapshot",
  {
    config: configOption,
    url: urlOption,
    source: Flag.Boolean("source").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Capture local schema declarations instead of connecting to PostgreSQL")
    ),
    out: Flag.String("out").pipe(Flag.optional, Flag.withDescription("Write a new file instead of stdout"))
  },
  ({ config, url, source, out }) =>
    Effect.gen(function*() {
      if (source && Option.isSome(url)) return yield* Effect.fail(new Error("Use --source or --url, not both"))
      const loaded = yield* loadConfig(config)
      const model = source
        ? yield* (yield* discovery).sourceModel(loaded)
        : yield* (yield* inspection).databaseSnapshot(loaded.config, resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url)))
      const { encodeSnapshot } = yield* snapshots
      const document = yield* encodeSnapshot(model)
      if (Option.isNone(out)) return yield* (yield* Terminal.Terminal).display(document)
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(out.value, document, { flag: "wx" })
      yield* Effect.logInfo(`wrote ${out.value}`)
    })
)

export const diff = Command.make(
  "diff",
  {
    from: Argument.String("from"),
    to: Argument.String("to"),
    format: formatOption
  },
  ({ from, to, format }) =>
    Effect.gen(function*() {
      const { diffSnapshots } = yield* snapshots
      const plan = yield* diffSnapshots(from, to)
      return format === "json"
        ? yield* outputJson(reviewPlan(plan, false))
        : yield* outputLines(summarizeSelectedPostgresPlan("planned changes", plan.changes))
    })
)

export const check = Command.make(
  "check",
  { config: configOption, url: urlOption, format: formatOption },
  ({ config, url, format }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const { checkDatabase } = yield* review
      const { plan, ledger, drift } = yield* checkDatabase(
        loaded, resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      )
      if (format === "json") {
        yield* outputJson({ ...reviewPlan(plan, false), ledger, drift })
      } else {
        yield* outputLines([
          ...summarizeSelectedPostgresPlan("schema drift", plan.changes),
          ...Object.entries(ledger).map(([kind, names]) => `${kind}: ${names.join(", ") || "none"}`)
        ])
      }
      if (drift) return yield* Effect.fail(new DriftDetected("Schema or migration ledger drift detected"))
    })
)

export const migrateGenerate = Command.make(
  "generate",
  {
    config: configOption,
    url: urlOption,
    allowDestructive: allowDestructiveOption,
    name: nameOption,
    from: Flag.String("from").pipe(Flag.optional, Flag.withDescription("Plan offline from a catalog snapshot")),
    dryRun: dryRunOption,
    format: formatOption
  },
  ({ config, url, allowDestructive, name, from, dryRun, format }) =>
    Effect.gen(function*() {
      if (Option.isSome(from) && Option.isSome(url)) return yield* Effect.fail(new Error("Use --from or --url, not both"))
      const loaded = yield* loadConfig(config)
      const plan = Option.isSome(from)
        ? yield* (yield* review).planFromSnapshot(loaded, from.value)
        : (yield* (yield* schemaPlans).loadPostgresSchemaPlanEffect(
            loaded.cwd, loaded.config, resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
          )).plan
      const selected = selectedPostgresSchemaChanges(plan, allowDestructive)
      const skipped = skippedPostgresSchemaChanges(plan, allowDestructive)
      if (format === "json") {
        yield* outputJson({ ...reviewPlan(plan, allowDestructive), dryRun })
      } else if (dryRun) {
        yield* outputLines([
          ...summarizeSelectedPostgresPlan("selected changes", selected),
          ...summarizeSelectedPostgresPlan("skipped changes", skipped)
        ])
      }
      if (dryRun) return
      if (selected.length === 0) {
        yield* Effect.logInfo("no executable migration changes selected")
      } else {
        const { migrationDirFromConfigEffect, writeMigrationFileEffect } = yield* migrationFiles
        const migrationsDir = yield* migrationDirFromConfigEffect(loaded.cwd, loaded.config.migrations.dir)
        const filePath = yield* writeMigrationFileEffect(
          migrationsDir,
          Option.getOrElse(name, () => allowDestructive ? "schema_destructive" : "schema_safe"),
          selected
        )
        yield* Effect.logInfo(`wrote ${migrationFileLabel(filePath)}`)
      }
      if (skipped.length > 0) {
        yield* logWarningLines(summarizeSelectedPostgresPlan("skipped changes", skipped))
      }
    })
)

const migrateNew = Command.make(
  "new",
  {
    config: configOption,
    name: Flag.String("name").pipe(Flag.withDescription("Migration name")),
    upFile: Flag.String("up-file").pipe(Flag.withDescription("SQL file to apply")),
    downFile: Flag.String("down-file").pipe(Flag.optional, Flag.withDescription("SQL file to roll back"))
  },
  ({ config, name, upFile, downFile }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const fs = yield* FileSystem.FileSystem
      const { migrationDirFromConfigEffect, writeSqlMigrationFileEffect } = yield* migrationFiles
      const directory = yield* migrationDirFromConfigEffect(loaded.cwd, loaded.config.migrations.dir)
      const up = yield* fs.readFileString(upFile)
      const migration = Option.isSome(downFile) ? { up, down: yield* fs.readFileString(downFile.value) } : { up }
      const file = yield* writeSqlMigrationFileEffect(directory, name, migration)
      yield* outputLines([file])
    })
)

const migrateUp = Command.make(
  "up",
  {
    config: configOption,
    url: urlOption
  },
  ({ config, url }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const databaseUrl = resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      const { withPostgresMigrationState, applyMigrationFiles } = yield* migrations
      const applied = yield* withPostgresMigrationState(
        loaded,
        databaseUrl,
        ({ pending }, table) => Effect.gen(function*() {
          if (pending.length > 0) {
            yield* applyMigrationFiles(table, pending)
          }
          return pending
        })
      )
      if (applied.length === 0) {
        return yield* Effect.logInfo("no pending migrations")
      }
      yield* logInfoLines([
        `applied ${applied.length} migration(s)`,
        ...applied.map((file) => `  - ${file.name}`)
      ])
    })
)

const migrateStatus = Command.make(
  "status",
  {
    config: configOption,
    url: urlOption
  },
  ({ config, url }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const databaseUrl = resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      const { loadPostgresMigrationStateEffect } = yield* migrations
      const { appliedRows, pending } = yield* loadPostgresMigrationStateEffect(loaded, databaseUrl)
      yield* outputLines([
        `applied migrations (${appliedRows.length}):`,
        ...appliedRows.map((row) => `  - ${row.name}`),
        `pending migrations (${pending.length}):`,
        ...pending.map((file) => `  - ${file.name}`)
      ])
    })
)

export const migrateDown = Command.make(
  "down",
  {
    config: configOption,
    url: urlOption,
    dryRun: dryRunOption,
    steps: stepsOption
  },
  ({ config, url, dryRun, steps }) =>
    Effect.gen(function*() {
      const stepCount = Option.getOrElse(steps, () => 1)
      if (!Number.isSafeInteger(stepCount) || stepCount < 1) {
        return yield* Effect.fail(new Error("--steps must be a positive safe integer"))
      }
      const loaded = yield* loadConfig(config)
      const databaseUrl = resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      const { withPostgresMigrationState, rollbackMigrationFiles } = yield* migrations
      const selected = yield* withPostgresMigrationState(loaded, databaseUrl, ({ appliedRows, files }, table) =>
        Effect.gen(function*() {
          const applied = appliedRows.slice(-stepCount).reverse()
          const fileByName = new Map(files.map((file) => [file.name, file]))
          const selected = []
          for (const row of applied) {
            const file = fileByName.get(row.name)
            if (file === undefined) {
              return yield* Effect.fail(new Error(`Migration file '${row.name}' is missing from '${loaded.config.migrations.dir}'`))
            }
            if (file.downSql === undefined) {
              return yield* Effect.fail(new Error(`Migration '${row.name}' does not have a rollback section`))
            }
            selected.push(file)
          }
          if (selected.length > 0 && !dryRun) {
            yield* rollbackMigrationFiles(table, selected)
          }
          return selected
        }), { readOnly: dryRun }
      )
      if (selected.length === 0) {
        return yield* Effect.logInfo("no applied migrations")
      }
      yield* outputLines([
        `rollback migrations (${selected.length}):`,
        ...selected.map((file) => `  - ${file.name}`)
      ])
      if (!dryRun) {
        yield* Effect.logInfo(`rolled back ${selected.length} migration(s)`)
      }
    })
)

export const migrateRepair = Command.make(
  "repair",
  {
    config: configOption,
    url: urlOption,
    dryRun: dryRunOption
  },
  ({ config, url, dryRun }) =>
    Effect.gen(function*() {
      const loaded = yield* loadConfig(config)
      const databaseUrl = resolveDatabaseUrl(loaded.config, Option.getOrUndefined(url))
      const { withPostgresMigrationState, deleteAppliedMigrationNames } = yield* migrations
      const orphanNames = yield* withPostgresMigrationState(loaded, databaseUrl, ({ appliedRows, files, directoryMissing }, table) =>
        Effect.gen(function*() {
          if (directoryMissing && appliedRows.length > 0) {
            return yield* Effect.fail(new Error(`Migration directory '${loaded.config.migrations.dir}' is missing. Refusing to remove ledger entries.`))
          }
          const fileNames = new Set(files.map((file) => file.name))
          const orphanNames = appliedRows.map((row) => row.name).filter((name) => !fileNames.has(name))
          if (orphanNames.length > 0 && !dryRun) {
            yield* deleteAppliedMigrationNames(table, orphanNames)
          }
          return orphanNames
        }), { readOnly: dryRun }
      )
      if (orphanNames.length === 0) {
        return yield* Effect.logInfo("migration ledger is already aligned")
      }
      yield* outputLines([
        `repairing ${orphanNames.length} orphaned migration record(s):`,
        ...orphanNames.map((name) => `  - ${name}`)
      ])
      if (!dryRun) {
        yield* Effect.logInfo(`repaired ${orphanNames.length} migration record(s)`)
      }
    })
)

export const migrateVerify = Command.make(
  "verify",
  {
    config: configOption,
    disposableUrl: Flag.Redacted("disposable-url").pipe(
      Flag.optional,
      Flag.withDescription("Empty PostgreSQL database for replay. Defaults to EFFECTDB_DISPOSABLE_URL")
    ),
    rollback: Flag.Boolean("rollback").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Exercise every down migration after validating the forward schema")
    ),
    format: formatOption
  },
  ({ config, disposableUrl, rollback, format }) =>
    Effect.gen(function*() {
      const target = Option.isSome(disposableUrl)
        ? Redacted.value(disposableUrl.value)
        : process.env.EFFECTDB_DISPOSABLE_URL
      if (!target) return yield* Effect.fail(new Error("Set EFFECTDB_DISPOSABLE_URL or pass --disposable-url for verification"))
      const loaded = yield* loadConfig(config)
      const { verifyDatabase } = yield* review
      const { plan, migrations, drift } = yield* verifyDatabase(loaded, target, rollback)
      if (format === "json") {
        yield* outputJson({ ...reviewPlan(plan, false), migrations, rollback, drift })
      } else {
        yield* outputLines([
          `replayed ${migrations.length} migration(s)${rollback ? " and their rollback scripts" : ""}`,
          ...summarizeSelectedPostgresPlan("schema drift", plan.changes)
        ])
      }
      if (drift) return yield* Effect.fail(new DriftDetected("Replayed migrations differ from the declared schema"))
    })
)

const migrate = Command.make("migrate", {}, () => Effect.void).pipe(
  Command.withSubcommands([migrateGenerate, migrateNew, migrateStatus, migrateUp, migrateDown, migrateRepair, migrateVerify])
)

export const root = Command.make("effectdb", {}, () => Effect.void).pipe(
  Command.withSubcommands([push, pull, migrate, snapshot, diff, check])
)
