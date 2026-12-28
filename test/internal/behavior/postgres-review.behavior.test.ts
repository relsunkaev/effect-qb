import { expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { join } from "node:path"

import {
  migrationDrift,
  readMigrationFiles,
  type MigrationFile
} from "../../../packages/database/src/postgres/migrate.js"

const file = (name: string): MigrationFile => ({ name, path: name, sql: "select 1", checksum: name })

test("ledger review reports all discrepancies in one pass", () => {
  const pending = file("0001_missing.sql")
  const changed = file("0002_changed.sql")
  const legacy = file("0003_legacy.sql")
  const appliedRows = [
    { id: 1, name: changed.name, checksum: "before" },
    { id: 2, name: "removed.sql", checksum: "orphan" },
    { id: 3, name: legacy.name, checksum: null }
  ]
  expect(migrationDrift({
    files: [pending, changed, legacy],
    appliedRows,
    appliedNames: new Set(appliedRows.map((row) => row.name)),
    pending: [pending]
  })).toEqual({
    pending: [pending.name],
    orphaned: ["removed.sql"],
    checksumMismatches: [changed.name],
    missingChecksums: [legacy.name],
    outOfOrder: [changed.name, legacy.name]
  })
})

test("reading an absent migrations directory leaves the filesystem unchanged", async () => {
  const workspace = await mkdtemp(join(process.cwd(), "test/.tmp-review-"))
  try {
    const absent = join(workspace, "migrations")
    expect(await readMigrationFiles(absent)).toEqual([])
    expect(await readdir(workspace)).toEqual([])
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
