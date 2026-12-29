import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
import * as Aggregate from "effect-qb/aggregate"
import * as Pg from "effect-qb/postgres"
import { arrayAgg, percentileCont } from "effect-qb/postgres/aggregate"
import * as Bulk from "effect-qb/postgres/bulk"

export const readings = Table.make("sensor_readings", {
  id: Column.int().pipe(Column.primaryKey),
  payload: Pg.Column.jsonb(Schema.Struct({ value: Schema.NumberFromString }))
})

export const ingest = <E, R>(source: Stream.Stream<Table.InsertOf<typeof readings>, E, R>) =>
  Stream.run(source, Bulk.insertSink(readings, { batchSize: 2 }))

export const merge = (rows: readonly Table.InsertOf<typeof readings>[]) =>
  Pg.Bulk.upsert(readings, rows, {
    target: ["id"],
    update: { payload: Query.excluded(readings.payload) },
    returning: { id: readings.id, payload: readings.payload },
    maxParameters: 3
  })

export const descending = Aggregate.orderBy(readings.id, "desc")
export const report = Query.select({
  ids: arrayAgg(readings.id).pipe(descending),
  stored: Pg.Function.jsonbAgg(readings.payload).pipe(descending, Aggregate.filter(Query.gt(readings.id, 1))),
  median: percentileCont(0.5, readings.id)
}).pipe(Query.from(readings))
