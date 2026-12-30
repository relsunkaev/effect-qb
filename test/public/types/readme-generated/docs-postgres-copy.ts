// Generated from docs/postgres-copy.md.
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"

const readings = Table.make("readings", {
  id: Column.int().pipe(Pg.Column.identityAlways),
  sensor: Column.text(),
  details: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString })),
  note: Column.text().pipe(Column.nullable)
})

const ingest = <A, E, R>(driver: Copy.Driver<A, E, R>) =>
  Stream.make(
    { sensor: "north", details: { count: 42 }, note: "first\nreading" },
    { sensor: "south", details: { count: 0 }, note: null }
  ).pipe(
    Copy.insertStream(readings, {
      columns: ["sensor", "details", "note"],
      driver
    })
  )

export {}
