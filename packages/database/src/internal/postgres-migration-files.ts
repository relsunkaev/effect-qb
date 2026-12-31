import { createHash } from "node:crypto"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"

import { runNodePath } from "./node-path.js"
import { runNodePlatform } from "./node-platform.js"
import { MIGRATION_DOWN_MARKER, MIGRATION_UP_MARKER, renderMigrationFile, type MigrationFile } from "./postgres-migration.js"
import type { SchemaChange } from "./postgres-operation.js"
import { postgresStatements } from "./postgres-script.js"

const MIGRATION_CHECKSUM_PREFIX = "sha256"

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

const normalizeMigrationContents = (contents: string): string =>
  contents.replaceAll("\r\n", "\n")

const migrationChecksum = (contents: string): string =>
  `${MIGRATION_CHECKSUM_PREFIX}:${createHash("sha256").update(normalizeMigrationContents(contents), "utf8").digest("hex")}`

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

export const readMigrationDirectory = (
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

export const migrationDirFromConfigEffect = (
  cwd: string,
  dir: string
): Effect.Effect<string, never, Path.Path> =>
  Effect.map(Path.Path, (paths) => paths.resolve(cwd, dir))

export const migrationDirFromConfig = (cwd: string, dir: string): string =>
  runNodePath(migrationDirFromConfigEffect(cwd, dir))
