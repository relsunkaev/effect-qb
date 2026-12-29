// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 1622-1643

// README.md:1622-1643
import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const readings = Table.make("readings", {
  id: Column.int().pipe(Column.primaryKey),
  sensor: Column.text(),
  value: Column.int()
})
type Reading = Table.InsertOf<typeof readings>

const ingest = Pg.Bulk.insertStream(readings, { batchSize: 1_000 })
const write = Stream.make({ id: 1, sensor: "north", value: 7 }).pipe(ingest)

const correct = (rows: readonly Reading[]) =>
  Pg.Bulk.upsert(readings, rows, {
    target: ["id"],
    update: { value: Query.excluded(readings.value) },
    returning: { id: readings.id, value: readings.value }
  })

export {};
