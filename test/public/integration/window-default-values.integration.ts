import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { Aggregate, Query } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const ids = Query.values([{ id: 1, v: 7 }, { id: 1, v: 8 }, { id: 2, v: 9 }]).pipe(Query.as("ids"))
const spec = { orderBy: [{ value: ids.id }] } as const
const grouped = Query.select({
  id: ids.id,
  previous: Query.lag(Query.max(ids.v), { spec, default: 3 }),
  next: Query.lead(Query.min(ids.v), { spec, default: 10 })
}).pipe(Query.from(ids), Query.groupBy(ids.id), Query.orderBy(ids.id))
const expected = [{ id: 1, previous: 3, next: 9 }, { id: 2, previous: 8, next: 10 }]

test("PostgreSQL accepts window defaults outside the VALUES rows", async () => {
  const rows = await runPostgres(Pg.Executor.make().execute(grouped))
  expect(rows).toEqual(expected)
  expect(rows.every(Schema.is(Query.resultSchema(grouped)))).toBe(true)
})

test("MySQL accepts window defaults outside the VALUES rows", async () => {
  expect(await runMysql(Mysql.Executor.make().execute(grouped))).toEqual(expected)
})

test("SQLite accepts window defaults outside the VALUES rows", async () => {
  const rows = await Effect.runPromise(Sqlite.Executor.make().execute(grouped).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(rows).toEqual(expected)
})

test("PostgreSQL accepts new array elements as lag and lead defaults", async () => {
  const numbers = Pg.Function.arrayAgg(ids.v).pipe(Aggregate.orderBy(ids.v))
  const prev = Query.lag(numbers, { spec, default: [10] })
  const query = Query.select({
    prev, next: Query.lead(numbers, { spec, default: [] }), stored: Pg.Jsonb.toJsonb(prev)
  }).pipe(Query.from(ids), Query.groupBy(ids.id), Query.orderBy(ids.id))
  const rows = await runPostgres(Pg.Executor.make().execute(query))
  expect(rows).toEqual([
    { prev: [10], next: [9], stored: [10] },
    { prev: [7, 8], next: [], stored: [7, 8] }
  ])
  expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
})

test("UNNEST defaults can introduce a new string without replacing a null row", async () => {
  const data = Query.unnest({ id: [1, 2], label: [null, "blue"] }, "data")
  const spec = { orderBy: [{ value: data.id }] } as const
  const query = Query.select({
    previous: Query.lag(data.label, { spec, default: "start" }),
    next: Query.lead(data.label, { spec, default: "end" })
  }).pipe(Query.from(data), Query.orderBy(data.id))
  expect(await runPostgres(Pg.Executor.make().execute(query))).toEqual([
    { previous: "start", next: "blue" }, { previous: null, next: "end" }
  ])
})

test("nullable VALUES columns accept new defaults alongside exact literal columns", async () => {
  const data = Query.values([
    { id: 1, raw: null, exact: Query.literal(7) },
    { id: 2, raw: 8, exact: Query.literal(7) }
  ]).pipe(Query.as("data"))
  const spec = { orderBy: [{ value: data.id }] } as const
  const query = Query.select({
    raw: Query.lag(data.raw, { spec, default: 3 }),
    exact: Query.lead(data.exact, { spec, default: 7 })
  }).pipe(Query.from(data), Query.orderBy(data.id))
  const rows = await runPostgres(Pg.Executor.make().execute(query))
  expect(rows).toEqual([{ raw: 3, exact: 7 }, { raw: null, exact: 7 }])
  const valid = Schema.is(Query.resultSchema(query))
  expect(rows.every(valid)).toBe(true)
  expect(valid({ raw: 3, exact: 8 })).toBe(false)
  expect(valid({ raw: "3", exact: 7 })).toBe(false)
})

const samples = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("samples"))
const ordered = { orderBy: [{ value: samples.id }] } as const
const range = { ...ordered, frame: { unit: "range", start: { preceding: 1 } } } as const
const offsets = {
  current: Query.lead(samples.id, { spec: ordered, offset: 0 }),
  previous: Query.lag(samples.id, { spec: ordered, default: 0 })
}

test("PostgreSQL checks the current row, missing predecessor and legal empty frames", async () => {
  const query = Query.select({
    ...offsets,
    nearby: Pg.Function.over(Query.count(samples.id), range),
    peers: Pg.Function.over(Query.count(samples.id), { ...ordered, frame: { unit: "groups", start: "currentRow" } }),
    empty: Pg.Function.over(Query.count(samples.id), {
      ...ordered, frame: { unit: "rows", start: { preceding: 1 }, end: { preceding: 2 } }
    })
  }).pipe(Query.from(samples), Query.orderBy(samples.id))
  const rows = await runPostgres(Pg.Executor.make().execute(query))
  expect(rows.map(row => [row.current, row.previous, Number(row.nearby), Number(row.peers), Number(row.empty)]))
    .toEqual([[1, 0, 1, 1, 0], [2, 1, 2, 1, 0]])
  const valid = Schema.is(Query.resultSchema(query))
  expect(rows.every(valid)).toBe(true)
  expect(valid({ ...rows[0], previous: null })).toBe(false)
  expect(valid({ ...rows[1], current: null })).toBe(false)
})

test("MySQL applies numeric RANGE offsets and non-null window defaults", async () => {
  const query = Query.select({
    ...offsets, nearby: Mysql.Function.over(Query.count(samples.id), range)
  }).pipe(Query.from(samples), Query.orderBy(samples.id))
  const rows = await runMysql(Mysql.Executor.make().execute(query))
  expect(rows.map(row => [row.current, row.previous, Number(row.nearby)])).toEqual([[1, 0, 1], [2, 1, 2]])
  expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
})

test("MySQL preserves fractional RANGE keys in UNNEST and nested SELECTs before binding", async () => {
  const data = Query.unnest({ n: [1.125, 2.25] }, "fractions")
  const constant = Query.select({ n: Query.literal(3.5) }).pipe(Query.with("constant_key"))
  const frame = { unit: "range", start: { preceding: 1 } } as const
  const query = Query.select({
    n: data.n, key: constant.n,
    nearby: Mysql.Function.over(Query.count(data.n), { orderBy: [{ value: data.n }], frame }),
    peers: Mysql.Function.over(Query.count(data.n), { orderBy: [{ value: constant.n }], frame })
  }).pipe(Query.from(data), Query.crossJoin(constant), Query.orderBy(data.n))
  const rows = await runMysql(Mysql.Executor.make().execute(query))
  expect(rows.map(row => [row.n, row.key, Number(row.nearby), Number(row.peers)]))
    .toEqual([[1.125, 3.5, 1, 2], [2.25, 3.5, 1, 2]])
})
