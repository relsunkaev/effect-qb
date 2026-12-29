// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 740-756

// README.md:740-756
import { Aggregate, Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const readings = Table.make("readings", {
  id: Column.int().pipe(Column.primaryKey),
  sensor: Column.text(),
  value: Column.int()
})

const positive = Aggregate.filter(Query.gt(readings.value, 0))
const report = Query.select({
  sensors: Query.count(readings.sensor).pipe(Aggregate.distinct),
  values: Pg.Function.jsonbAgg(readings.value).pipe(positive, Aggregate.orderBy(readings.id)),
  median: Pg.Function.percentileCont(0.5, readings.value).pipe(positive)
}).pipe(Query.from(readings))

export {};
