import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Index, PrimaryKey, Query, Table, Type, Unique } from "effect-qb"
import * as Aggregate from "effect-qb/aggregate"
import * as Pg from "effect-qb/postgres"
import { arrayAgg, percentileCont } from "effect-qb/postgres/aggregate"
import * as Bulk from "effect-qb/postgres/bulk"

export const readings = Table.make("sensor_readings", {
  id: Column.int().pipe(Column.primaryKey),
  payload: Pg.Column.jsonb(Schema.Struct({ value: Schema.NumberFromString }))
})

export const sink = Bulk.insertSink(readings, { batchSize: 2 })
export const insertStream = Bulk.insertStream(readings, { batchSize: 2 })
export const ingest = <E, R>(source: Stream.Stream<Table.InsertOf<typeof readings>, E, R>) =>
  Stream.run(source, sink)

export const update = { payload: Query.excluded(readings.payload) }

export const merge = (rows: readonly Table.InsertOf<typeof readings>[]) =>
  Pg.Bulk.upsert(readings, rows, {
    target: ["id"],
    update,
    returning: { id: readings.id, payload: readings.payload },
    maxParameters: 3
  })

export const descending = Aggregate.orderBy(readings.id, "desc")
export const report = Query.select({
  ids: arrayAgg(readings.id).pipe(descending),
  stored: Pg.Function.jsonbAgg(readings.payload).pipe(descending, Aggregate.filter(Query.gt(readings.id, 1))),
  median: percentileCont(0.5, readings.id)
}).pipe(Query.from(readings))

export const sum = Pg.Function.sum(readings.id)
export const summary = Query.select({
  total: sum.pipe(Aggregate.filter(Query.gt(readings.id, 1))),
  means: Pg.Function.avg(readings.id).pipe(Aggregate.distinct),
  group: Pg.Jsonb.buildObject({ ids: arrayAgg(readings.id) }),
  groups: Pg.Jsonb.buildArray(arrayAgg(readings.id))
}).pipe(Query.from(readings))

export const base = Table.make("index_probe", { code: Column.text(), amount: Column.int() })
export const byCode = Index.make((t: typeof base) => t.code)
export const uniqueByCode = Unique.make((t: typeof base) => t.code)
export const deferred = uniqueByCode.pipe(Pg.Unique.deferrable)
export const primary = PrimaryKey.make((t: typeof base) => t.code)
export const byAmount = byCode.pipe(Index.named("amount_idx"), Pg.Index.using("btree"), Pg.Index.uniqueIndex, Pg.Index.key(t => t.amount))
export const indexed = base.pipe(byAmount)

const plus = Pg.Function.define({ name: "int4pl", parameters: [Type.int(), Type.int()], returns: Type.int() })
const count = Pg.Function.defineAggregate({
  name: "count", parameters: [Type.int()], returns: Pg.Type.int8(), nullability: "never"
})
export const distinctOne = count(1).pipe(Aggregate.distinct)
export const grouped = Query.select({
  n: Query.over(Query.count(plus(Query.max(readings.id), readings.id))),
  first: Pg.Function.firstValue(Query.max(readings.id), { orderBy: [{ value: readings.id }] })
}).pipe(Query.from(readings), Query.groupBy(readings.id))
