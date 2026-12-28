import { createHash } from "node:crypto"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlSchema from "effect/sql/SqlSchema"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { runNodePath, runNodePlatform, type PlatformServices } from "../internal/node-platform.js"
import { configuredDatabaseUrl, type LoadedPostgresConfig } from "../internal/postgres-config.js"
import { parseQualifiedIdentifier, quote } from "../internal/postgres-identifier.js"
import { providePostgresUrl, resolveMigrationTable, withReadOnlySnapshot } from "../internal/postgres-runtime.js"
import { executePostgresScript, postgresStatements } from "../internal/postgres-script.js"
import type { SchemaChange } from "../internal/postgres-schema-diff.js"

const MIGRATION_UP_MARKER = "-- effect-db:up"
const MIGRATION_DOWN_MARKER = "-- effect-db:down"
const MIGRATION_CHECKSUM_PREFIX = "sha256"

const qualifyIdentifier = (value: string): string => {
  const parts = parseQualifiedIdentifier(value) ?? value.split(".").filter((part) => part.length > 0)
  return parts.map(quote).join(".")
}

const sanitizeName = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "migration"

const migrationSequence = (name: string): bigint | undefined => {
  const prefix = /^(\d+)_/.exec(name)?.[1]
  return prefix === undefined ? undefined : BigInt(prefix)
}

const orderMigrationNames = (names: readonly string[]): readonly string[] => {
  const entries = names.toSorted().map((name) => ({ name, sequence: migrationSequence(name) }))
  const numbered = entries.flatMap(({ name, sequence }) => sequence === undefined ? [] : [{ name, sequence }])
    .sort((left, right) => left.sequence < right.sequence ? -1 : left.sequence > right.sequence ? 1 : 0)
  // Keep legacy unnumbered files in their lexical positions.
  let index = 0
  return entries.map(({ name, sequence }) => sequence === undefined ? name : numbered[index++]!.name)
}

const migrationTableSql = (tableName: string): string =>
  `create table if not exists ${qualifyIdentifier(tableName)} (
    id bigint generated always as identity primary key,
    name text not null unique,
    checksum text,
    applied_at timestamptz not null default now()
  )`

const normalizeMigrationContents = (contents: string): string =>
  contents.replaceAll("\r\n", "\n")

const migrationChecksum = (contents: string): string =>
  `${MIGRATION_CHECKSUM_PREFIX}:${createHash("sha256").update(normalizeMigrationContents(contents), "utf8").digest("hex")}`

export interface MigrationFile {
  readonly name: string
  readonly path: string
  readonly sql: string
  readonly downSql?: string
  readonly checksum: string
}

export interface AppliedMigrationRow {
  readonly id: number
  readonly name: string
  readonly checksum: string | null
}

const EmptyRequest = Schema.Struct({})

const AppliedMigrationRowSchema = Schema.Struct({
  id: Schema.Union([
    Schema.Int,
    Schema.NumberFromString.check(Schema.isInt())
  ]),
  name: Schema.String,
  checksum: Schema.NullOr(Schema.String)
})

const renderStatements = (statements: readonly string[]): string =>
  statements
    .map((statement) => statement.endsWith(";") ? statement : `${statement};`)
    .join("\n")

const migrationMarkers = async (sql: string, bytes: Uint8Array) => {
  if (!sql.includes(MIGRATION_UP_MARKER) && !sql.includes(MIGRATION_DOWN_MARKER)) return []
  const { scan } = await import("libpg-query")
  const { tokens } = await scan(sql)
  const decoder = new TextDecoder()
  // Scanner positions refer to UTF-8 bytes.
  const newline = 0x0a
  const markers: { readonly section: "up" | "down"; readonly start: number; readonly end: number }[] = []
  for (const token of tokens) {
    if (token.tokenName !== "SQL_COMMENT") continue
    const comment = token.text.trimEnd()
    if (comment !== MIGRATION_UP_MARKER && comment !== MIGRATION_DOWN_MARKER) continue
    const start = token.start === 0 ? 0 : bytes.lastIndexOf(newline, token.start - 1) + 1
    if (decoder.decode(bytes.subarray(start, token.start)).trim() !== "") continue
    markers.push({
      section: comment === MIGRATION_UP_MARKER ? "up" : "down",
      start,
      end: bytes[token.end] === newline ? token.end + 1 : token.end
    })
  }
  return markers
}

const parseMigrationSections = async (
  contents: string
): Promise<{
  readonly sql: string
  readonly downSql?: string
}> => {
  const normalized = normalizeMigrationContents(contents)
  if (!normalized.includes(MIGRATION_UP_MARKER)) {
    return { sql: normalized.trim() }
  }
  const bytes = new TextEncoder().encode(normalized)
  const markers = await migrationMarkers(normalized, bytes)
  if (!markers.some(({ section }) => section === "up")) {
    return { sql: normalized.trim() }
  }
  const decoder = new TextDecoder()
  const sections = { up: "", down: "" }
  let section: "up" | "down" = "up"
  let start = 0
  for (const marker of markers) {
    sections[section] += decoder.decode(bytes.subarray(start, marker.start))
    section = marker.section
    start = marker.end
  }
  sections[section] += decoder.decode(bytes.subarray(start))
  const downSql = sections.down.trim()
  return {
    sql: sections.up.trim(),
    ...(downSql.length > 0 ? { downSql } : {})
  }
}

export const renderMigrationFile = (
  changes: readonly SchemaChange[]
): string => {
  const upStatements = changes
    .map((change) => change.sql)
    .filter((statement): statement is string => statement !== undefined)
  // CREATE SCHEMA IF NOT EXISTS does not establish ownership of the namespace.
  const reversible = changes.every((change) =>
    change.kind === "createSchema" || (change.reversible && change.rollbackSql !== undefined))
  const downStatements = reversible
    ? [...changes]
      .reverse()
      .filter((change) => change.kind !== "createSchema")
      .map((change) => change.rollbackSql)
      .filter((statement): statement is string => statement !== undefined)
    : []
  const sections = [
    MIGRATION_UP_MARKER,
    renderStatements(upStatements)
  ]
  if (reversible && downStatements.length > 0) {
    sections.push(MIGRATION_DOWN_MARKER, renderStatements(downStatements))
  }
  return sections.join("\n")
}

const writeMigrationContentsEffect = (
  migrationsDir: string,
  name: string,
  contents: string
): Effect.Effect<string, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const directory = paths.resolve(migrationsDir)
    yield* fs.makeDirectory(directory, { recursive: true })
    const files = (yield* fs.readDirectory(directory)).filter((file) => file.endsWith(".sql"))
    const lastNumber = files.reduce((last, file) => {
      const sequence = migrationSequence(file) ?? 0n
      return sequence > last ? sequence : last
    }, 0n)
    const fileName = `${String(lastNumber + 1n).padStart(4, "0")}_${sanitizeName(name)}.sql`
    const filePath = paths.join(directory, fileName)
    yield* fs.writeFileString(filePath, `${contents}\n`, { flag: "wx" })
    return filePath
  })

export const writeMigrationFileEffect = (
  migrationsDir: string,
  name: string,
  changes: readonly SchemaChange[]
): Effect.Effect<string, unknown, FileSystem.FileSystem | Path.Path> =>
  writeMigrationContentsEffect(migrationsDir, name, renderMigrationFile(changes))

export interface SqlMigration {
  readonly up: string
  readonly down?: string
}

const validateSqlMigrationSection = (sql: string, section: "up" | "down") =>
  Effect.tryPromise(async () => {
    const normalized = normalizeMigrationContents(sql)
    if ((await migrationMarkers(normalized, new TextEncoder().encode(normalized))).length > 0) {
      throw new Error(`The ${section} SQL contains a reserved effect-db migration marker`)
    }
    if ((await postgresStatements(sql, { rejectTransactionControl: true })).length === 0) {
      throw new Error(`The ${section} SQL must contain a PostgreSQL statement`)
    }
    return normalized.trim()
  })

/** Adds authored SQL to the same numbered migration ledger as generated schema changes. */
export const writeSqlMigrationFileEffect = (
  migrationsDir: string,
  name: string,
  migration: SqlMigration
): Effect.Effect<string, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const up = yield* validateSqlMigrationSection(migration.up, "up")
    const down = migration.down === undefined ? [] : [MIGRATION_DOWN_MARKER, yield* validateSqlMigrationSection(migration.down, "down")]
    return yield* writeMigrationContentsEffect(migrationsDir, name, [MIGRATION_UP_MARKER, up, ...down].join("\n"))
  })

export const writeMigrationFile = (
  migrationsDir: string,
  name: string,
  changes: readonly SchemaChange[]
): Promise<string> =>
  runNodePlatform(writeMigrationFileEffect(migrationsDir, name, changes))

export const applyStatements = (
  statements: readonly string[]
): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql.withTransaction(
      Effect.forEach(
        statements,
        (statement) => executePostgresScript(statement),
        { discard: true }
      )
    ))

const readMigrationDirectory = (
  migrationsDir: string,
  appliedNames: ReadonlySet<string>
) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const directory = paths.resolve(migrationsDir)
    const entries = yield* fs.readDirectory(directory).pipe(
      Effect.catchIf((error) => error.reason._tag === "NotFound", () => Effect.succeed(undefined))
    )
    if (!entries) return undefined
    const names = entries.filter((file) => file.endsWith(".sql"))
    const pending: MigrationFile[] = []
    for (const name of orderMigrationNames(names)) {
      if (appliedNames.has(name)) {
        continue
      }
      const filePath = paths.join(directory, name)
      const contents = yield* fs.readFileString(filePath)
      const parsed = yield* Effect.tryPromise(() => parseMigrationSections(contents))
      pending.push({
        name,
        path: filePath,
        ...parsed,
        checksum: migrationChecksum(contents)
      })
    }
    return pending
  })

export const readPendingMigrationFilesEffect = (
  migrationsDir: string,
  appliedNames: ReadonlySet<string>
): Effect.Effect<ReadonlyArray<MigrationFile>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.map(readMigrationDirectory(migrationsDir, appliedNames), (files) => files ?? [])

export const readPendingMigrationFiles = (
  migrationsDir: string,
  appliedNames: ReadonlySet<string>
): Promise<ReadonlyArray<MigrationFile>> =>
  runNodePlatform(readPendingMigrationFilesEffect(migrationsDir, appliedNames))

export const readMigrationFilesEffect = (
  migrationsDir: string
): Effect.Effect<ReadonlyArray<MigrationFile>, unknown, FileSystem.FileSystem | Path.Path> =>
  readPendingMigrationFilesEffect(migrationsDir, new Set())

export const readMigrationFiles = (
  migrationsDir: string
): Promise<ReadonlyArray<MigrationFile>> =>
  runNodePlatform(readMigrationFilesEffect(migrationsDir))

export const ensureMigrationTable = (
  tableName: string
): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.gen(function*() {
      yield* Effect.asVoid(sql.unsafe(migrationTableSql(tableName)))
      yield* Effect.asVoid(sql.unsafe(`alter table ${qualifyIdentifier(tableName)} add column if not exists checksum text`))
      yield* Effect.asVoid(sql.unsafe(`alter table ${qualifyIdentifier(tableName)} alter column checksum drop not null`))
    }))

const withLedgerLock = <A, E, R>(
  tableName: string,
  use: (table: string) => Effect.Effect<A, E, R>
): Effect.Effect<A, unknown, SqlClient.SqlClient | R> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql.withTransaction(Effect.gen(function*() {
      const table = yield* resolveMigrationTable(tableName)
      // Quoting an identifier must not change which runners contend.
      const key = parseQualifiedIdentifier(table)?.map(part =>
        /^[A-Za-z_][A-Za-z0-9_$]*$/.test(part) ? part : quote(part)).join(".") ?? table
      yield* sql.unsafe("select pg_advisory_xact_lock(hashtext($1), 0)", [key])
      return yield* use(table)
    })))

// A schema-qualified ledger must be available before the first migration
// runs, even when that migration creates the same schema IF NOT EXISTS.
const prepareLedger = (tableName: string) =>
  Effect.gen(function*() {
    const parts = parseQualifiedIdentifier(tableName)
    if (parts?.length === 2) {
      const sql = yield* SqlClient.SqlClient
      const [schema] = yield* sql.unsafe("select 1 from pg_catalog.pg_namespace where nspname = $1", [parts[0]])
      if (!schema) yield* sql.unsafe(`create schema if not exists ${quote(parts[0])}`)
    }
    yield* ensureMigrationTable(tableName)
  })

const withPreparedLedger = <A, E, R>(
  tableName: string,
  use: (table: string) => Effect.Effect<A, E, R>
) => withLedgerLock(tableName, (table) => Effect.gen(function*() {
  yield* prepareLedger(table)
  return yield* use(table)
}))

export const withMigrationLock = <A, E, R>(
  tableName: string,
  effect: Effect.Effect<A, E, R>
) => withPreparedLedger(tableName, () => effect)

export const readAppliedMigrationNames = (
  tableName: string
): Effect.Effect<ReadonlySet<string>, unknown, SqlClient.SqlClient> =>
  Effect.map(
    readAppliedMigrationRows(tableName),
    (rows) => new Set(rows.map((row) => row.name))
  )

const queryAppliedMigrationRows = (
  tableName: string,
  checksum: "checksum" | "null::text"
): Effect.Effect<ReadonlyArray<AppliedMigrationRow>, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    SqlSchema.findAll({
      Request: EmptyRequest,
      Result: AppliedMigrationRowSchema,
      // Ordering by the output alias would sort 10 before 2.
      execute: () => sql.unsafe(`select id::text as id, name, ${checksum} as checksum from ${qualifyIdentifier(tableName)} as ledger order by ledger.id`)
    })({}))

export const readAppliedMigrationRows = (tableName: string) =>
  queryAppliedMigrationRows(tableName, "checksum")

// Inspections must work before the first migration and with pre-checksum ledgers.
const inspectAppliedMigrationRows = (tableName: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const [ledger] = yield* sql.unsafe<{ has_checksum: boolean }>(`
      select bool_or(attname = 'checksum') as has_checksum
      from pg_catalog.pg_attribute
      where attrelid = pg_catalog.to_regclass($1) and attnum > 0 and not attisdropped
      group by attrelid
    `, [qualifyIdentifier(tableName)])
    if (!ledger) return []
    return yield* queryAppliedMigrationRows(tableName, ledger.has_checksum ? "checksum" : "null::text")
  })

const fileByName = (
  files: ReadonlyArray<MigrationFile>
): ReadonlyMap<string, MigrationFile> =>
  new Map(files.map((file) => [file.name, file] as const))

const checkedFiles = (
  rows: ReadonlyArray<AppliedMigrationRow>,
  files: ReadonlyArray<MigrationFile>
) => {
  const filesByName = fileByName(files)
  for (const row of rows) {
    const file = filesByName.get(row.name)
    if (file === undefined || row.checksum === null) {
      continue
    }
    if (row.checksum !== file.checksum) {
      throw new Error(
        `Migration checksum mismatch for '${row.name}': applied ${row.checksum} but current file is ${file.checksum}`
      )
    }
  }
  return filesByName
}

export const verifyAppliedMigrationChecksums = (
  rows: ReadonlyArray<AppliedMigrationRow>,
  files: ReadonlyArray<MigrationFile>
): void => {
  checkedFiles(rows, files)
}

const checkedFilesEffect = (
  rows: ReadonlyArray<AppliedMigrationRow>,
  files: ReadonlyArray<MigrationFile>
) => Effect.try({ try: () => checkedFiles(rows, files), catch: (cause) => cause })

export const synchronizeAppliedMigrationChecksums = (
  tableName: string,
  rows: ReadonlyArray<AppliedMigrationRow>,
  files: ReadonlyArray<MigrationFile>
): Effect.Effect<ReadonlyArray<AppliedMigrationRow>, unknown, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    // Reject modified files before backfilling any legacy checksums.
    const byName = yield* checkedFilesEffect(rows, files)
    const updated: AppliedMigrationRow[] = []
    for (const row of rows) {
      const file = byName.get(row.name)
      if (row.checksum !== null || !file) {
        updated.push(row)
        continue
      }
      const sql = yield* SqlClient.SqlClient
      yield* sql.unsafe(
        `update ${qualifyIdentifier(tableName)} set checksum = $1 where id = $2`,
        [file.checksum, row.id]
      )
      updated.push({ ...row, checksum: file.checksum })
    }
    return updated
  })

export const loadAppliedMigrationRows = (
  tableName: string,
  files: ReadonlyArray<MigrationFile>
): Effect.Effect<ReadonlyArray<AppliedMigrationRow>, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(
    readAppliedMigrationRows(tableName),
    (rows) => synchronizeAppliedMigrationChecksums(tableName, rows, files)
  )

export const applyMigrationFiles = (
  tableName: string,
  files: ReadonlyArray<{
    readonly name: string
    readonly sql: string
    readonly checksum: string
  }>
): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(files, (file) =>
      Effect.andThen(
        executePostgresScript(file.sql),
        sql.unsafe(
          `insert into ${qualifyIdentifier(tableName)} (name, checksum) values ($1, $2)`,
          [file.name, file.checksum]
        )
      ), {
        discard: true
      }))

export const rollbackMigrationFiles = (
  tableName: string,
  files: ReadonlyArray<MigrationFile>
): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(files, (file) => {
      if (file.downSql === undefined) {
        return Effect.fail(new Error(`Migration '${file.name}' does not have a rollback section`))
      }
      return Effect.andThen(
        executePostgresScript(file.downSql),
        sql.unsafe(
          `delete from ${qualifyIdentifier(tableName)} where name = $1`,
          [file.name]
        )
      )
    }, {
      discard: true
    }))

export const deleteAppliedMigrationNames = (
  tableName: string,
  names: readonly string[]
): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(names, (name) =>
      sql.unsafe(
        `delete from ${qualifyIdentifier(tableName)} where name = $1`,
        [name]
      ), {
        discard: true
      }))

export const migrationFileLabel = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1)

export const migrationDirFromConfigEffect = (
  cwd: string,
  dir: string
): Effect.Effect<string, never, Path.Path> =>
  Effect.map(Path.Path, (paths) => paths.resolve(cwd, dir))

export const migrationDirFromConfig = (cwd: string, dir: string): string =>
  runNodePath(migrationDirFromConfigEffect(cwd, dir))

export interface PostgresMigrationState {
  readonly files: ReadonlyArray<MigrationFile>
  readonly directoryMissing?: boolean
  readonly appliedRows: ReadonlyArray<AppliedMigrationRow>
  readonly appliedNames: ReadonlySet<string>
  readonly pending: ReadonlyArray<MigrationFile>
}

const migrationState = (loaded: LoadedPostgresConfig, table: string, readOnly: boolean) =>
  Effect.gen(function*() {
    const { dir } = loaded.config.migrations
    const directory = yield* migrationDirFromConfigEffect(loaded.cwd, dir)
    const entries = yield* readMigrationDirectory(directory, new Set())
    const files = entries ?? []
    const appliedRows = readOnly
      ? yield* inspectAppliedMigrationRows(table)
      : yield* loadAppliedMigrationRows(table, files)
    const appliedNames = new Set(appliedRows.map((row) => row.name))
    const pending = files.filter((file) => !appliedNames.has(file.name))
    return { files, directoryMissing: entries === undefined, appliedRows, appliedNames, pending }
  })

/** All catalog and ledger queries in the callback see the same read-only snapshot. */
export const withMigrationInspection = <A, E, R>(
  loaded: LoadedPostgresConfig,
  databaseUrl: string,
  use: (state: PostgresMigrationState, table: string) => Effect.Effect<A, E, R>
) => withReadOnlySnapshot(databaseUrl, Effect.gen(function*() {
  const table = yield* resolveMigrationTable(loaded.config.migrations.table)
  return yield* use(yield* migrationState(loaded, table, true), table)
}))

export const withPostgresMigrationState = <A, E, R>(
  loaded: LoadedPostgresConfig,
  databaseUrl: string,
  use: (state: PostgresMigrationState, table: string) => Effect.Effect<A, E, R>,
  options: { readonly readOnly?: boolean } = {}
) => {
  if (options.readOnly) {
    return withMigrationInspection(loaded, databaseUrl, (state, table) => Effect.gen(function*() {
      yield* checkedFilesEffect(state.appliedRows, state.files)
      return yield* use(state, table)
    }))
  }
  return providePostgresUrl(databaseUrl, withPreparedLedger(loaded.config.migrations.table, (table) =>
    Effect.flatMap(migrationState(loaded, table, false), (state) => use(state, table))))
}

export const loadPostgresMigrationStateEffect = (
  loaded: LoadedPostgresConfig,
  databaseUrl: string
): Effect.Effect<PostgresMigrationState, unknown, PlatformServices> =>
  withPostgresMigrationState(loaded, databaseUrl, Effect.succeed, { readOnly: true })

export const loadPostgresMigrationState = (
  loaded: LoadedPostgresConfig,
  databaseUrl: string
): Promise<PostgresMigrationState> =>
  runNodePlatform(loadPostgresMigrationStateEffect(loaded, databaseUrl))

export interface MigrationDrift {
  readonly pending: readonly string[]
  readonly orphaned: readonly string[]
  readonly checksumMismatches: readonly string[]
  readonly missingChecksums: readonly string[]
  readonly outOfOrder: readonly string[]
}

/** Review the complete ledger without changing legacy rows or stopping at the first mismatch. */
export const migrationDrift = (state: PostgresMigrationState): MigrationDrift => {
  const files = fileByName(state.files)
  const orphaned: string[] = []
  const checksumMismatches: string[] = []
  const missingChecksums: string[] = []
  const outOfOrder: string[] = []
  let position = 0
  for (const row of state.appliedRows) {
    const file = files.get(row.name)
    if (file === undefined) {
      orphaned.push(row.name)
      continue
    }
    if (state.files[position++] !== file) outOfOrder.push(row.name)
    if (row.checksum === null) missingChecksums.push(row.name)
    else if (row.checksum !== file.checksum) checksumMismatches.push(row.name)
  }
  return {
    pending: state.pending.map((file) => file.name),
    orphaned,
    checksumMismatches,
    missingChecksums,
    outOfOrder
  }
}

const databaseHost = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, "")

const verificationDatabase = (loaded: LoadedPostgresConfig, url: string): string => {
  const target = URL.parse(url)
  if (!target || !["postgres:", "postgresql:"].includes(target.protocol) || !target.hostname) {
    throw new Error("Verification requires an explicit PostgreSQL URL for a disposable database")
  }
  const name = decodeURIComponent(target.pathname.slice(1))
  if (!name || ["postgres", "template0", "template1"].includes(name)) {
    throw new Error("Verification requires a dedicated disposable database")
  }
  const configured = configuredDatabaseUrl(loaded.config)
  if (configured) {
    const main = URL.parse(configured)
    if (main && decodeURIComponent(main.pathname.slice(1)) === name &&
      databaseHost(main) === databaseHost(target) && (main.port || "5432") === (target.port || "5432")) {
      throw new Error("The disposable database must differ from the configured database")
    }
  }
  return name
}

const assertEmptyDatabase = (name: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const [target] = yield* sql.unsafe<{ database: string; empty: boolean }>(`
      select current_database() as database, not exists (
        select 1 from pg_catalog.pg_namespace n
        where n.nspname not in ('pg_catalog', 'information_schema')
          and n.nspname !~ '^pg_'
          and (
            exists (select 1 from pg_catalog.pg_class c where c.relnamespace = n.oid)
            or exists (select 1 from pg_catalog.pg_type t where t.typnamespace = n.oid)
            or exists (select 1 from pg_catalog.pg_proc p where p.pronamespace = n.oid)
          )
      ) as empty
    `)
    if (target?.database !== name || target.empty !== true) {
      return yield* Effect.fail(new Error("Verification requires an empty disposable database matching the explicit URL"))
    }
  })

/**
 * Run the real ledger and migration SQL in a disposable database. Even a successful
 * inspection leaves through the transaction's rollback path. Use only trusted files.
 */
export const verifyMigrationFiles = <A, E, R>(
  loaded: LoadedPostgresConfig,
  disposableUrl: string,
  inspect: (files: readonly MigrationFile[], table: string) => Effect.Effect<A, E, R>,
  options: { readonly rollback?: boolean } = {}
) => {
  class Verified {
    constructor(readonly result: A) {}
  }
  return Effect.gen(function*() {
    const database = yield* Effect.try({
      try: () => verificationDatabase(loaded, disposableUrl),
      catch: (cause) => cause
    })
    const { table: ledger, dir } = loaded.config.migrations
    const directory = yield* migrationDirFromConfigEffect(loaded.cwd, dir)
    const files = yield* readMigrationFilesEffect(directory)
    if (files.length === 0) return yield* Effect.fail(new Error("No migrations to verify"))
    const replay = withLedgerLock(ledger, (table) => Effect.gen(function*() {
      yield* assertEmptyDatabase(database)
      yield* prepareLedger(table)
      yield* applyMigrationFiles(table, files)
      const sql = yield* SqlClient.SqlClient
      yield* sql.unsafe("set constraints all immediate")
      const result = yield* inspect(files, table)
      if (options.rollback) {
        // A real "down" starts a new transaction. Restore the initially
        // deferred constraints after checking pending forward writes.
        const deferred = yield* sql.unsafe<{ schema: string; name: string }>(`
          select distinct n.nspname as schema, c.conname as name
          from pg_catalog.pg_constraint c
          join pg_catalog.pg_namespace n on n.oid = c.connamespace
          where c.condeferred
        `)
        if (deferred.length > 0) {
          const names = deferred.map(({ schema, name }) => `${quote(schema)}.${quote(name)}`)
          yield* sql.unsafe(`set constraints ${names.join(", ")} deferred`)
        }
        yield* rollbackMigrationFiles(table, [...files].reverse())
        yield* sql.unsafe("set constraints all immediate")
        yield* sql.unsafe(`drop table ${qualifyIdentifier(table)}`)
        yield* assertEmptyDatabase(database)
      }
      return yield* Effect.fail(new Verified(result))
    }))
    return yield* providePostgresUrl(disposableUrl, replay).pipe(
      Effect.catchCause((cause) => {
        const reason = cause.reasons.length === 1 ? cause.reasons[0] : undefined
        return reason && Cause.isFailReason(reason) && reason.error instanceof Verified
          ? Effect.succeed(reason.error.result)
          : Effect.failCause(cause)
      })
    )
  })
}
