import type { SchemaChange } from "./postgres-operation.js"

export const MIGRATION_UP_MARKER = "-- effect-db:up"
export const MIGRATION_DOWN_MARKER = "-- effect-db:down"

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

export interface PostgresMigrationState {
  readonly files: ReadonlyArray<MigrationFile>
  readonly directoryMissing?: boolean
  readonly appliedRows: ReadonlyArray<AppliedMigrationRow>
  readonly appliedNames: ReadonlySet<string>
  readonly pending: ReadonlyArray<MigrationFile>
}

export const migrationFileLabel = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1)

const renderStatements = (statements: readonly string[]): string =>
  statements
    .map((statement) => statement.endsWith(";") ? statement : `${statement};`)
    .join("\n")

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

const fileByName = (
  files: ReadonlyArray<MigrationFile>
): ReadonlyMap<string, MigrationFile> =>
  new Map(files.map((file) => [file.name, file] as const))

export const checkedFiles = (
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
