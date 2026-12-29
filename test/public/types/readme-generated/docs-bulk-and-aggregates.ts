// Generated from docs/bulk-and-aggregates.md.
import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
import * as Aggregate from "effect-qb/aggregate"
import * as Pg from "effect-qb/postgres"
import * as Bulk from "effect-qb/postgres/bulk"
import { arrayAgg, jsonbAgg, percentileCont } from "effect-qb/postgres/aggregate"

const readings = Table.make("readings", {
  id: Column.int().pipe(Column.primaryKey),
  sensor: Column.text(),
  value: Column.int()
})
type Reading = Table.InsertOf<typeof readings>

const ingest = Bulk.insertStream(readings, { batchSize: 1_000 })
const source = Stream.make({ id: 1, sensor: "north", value: 7 })
const write = source.pipe(ingest)

const sink = Bulk.insertSink(readings, { batchSize: 1_000 })
const writeWithSink = source.pipe(Stream.run(sink))

const correct = (rows: readonly Reading[]) =>
  Bulk.upsert(readings, rows, {
    target: ["id"],
    update: { value: Query.excluded(readings.value) },
    returning: { id: readings.id, value: readings.value }
  })

const byId = Aggregate.orderBy(readings.id)
const positive = Aggregate.filter(Query.gt(readings.value, 0))

const report = Query.select({
  sensors: Query.count(readings.sensor).pipe(Aggregate.distinct),
  ids: arrayAgg(readings.id).pipe(byId),
  values: Query.coalesce(
    jsonbAgg(readings.value).pipe(positive, byId),
    Pg.Jsonb.buildArray()
  ),
  median: percentileCont(0.5, readings.value).pipe(positive)
}).pipe(Query.from(readings))

const run = Pg.Executor.make().execute(report)

export {}
