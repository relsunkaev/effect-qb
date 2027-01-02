import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import { Query as Q } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const values = Q.values([
  { id: 1, amount: null, enabled: true, label: "first" },
  { label: "second", enabled: false, amount: null, id: 2 },
  { id: 3, amount: 3.5, enabled: null, label: "third" }
]).pipe(Q.as("items"))
const arrays = Q.unnest({
  id: [1, 2, 3], amount: [null, null, 3.5], enabled: [true, false, null], label: ["first", "second", "third"]
}, "items")
const fromValues = Q.select({
  amount: values.amount, enabled: values.enabled, label: values.label
}).pipe(Q.from(values), Q.orderBy(values.id))
const fromArrays = Q.select({
  amount: arrays.amount, enabled: arrays.enabled, label: arrays.label
}).pipe(Q.from(arrays), Q.orderBy(arrays.id))
const expected = [
  { amount: null, enabled: true, label: "first" },
  { amount: null, enabled: false, label: "second" },
  { amount: 3.5, enabled: null, label: "third" }
] as const

test("PostgreSQL resolves each VALUES and UNNEST column past two leading NULLs", async () => {
  const db = Pg.Executor.make()
  expect(await runPostgres(db.execute(fromValues))).toEqual(expected)
  expect(await runPostgres(db.execute(fromArrays))).toEqual(expected)
})

test("MySQL decodes each nullable column of VALUES and UNNEST separately", async () => {
  const db = My.Executor.make()
  expect(await runMysql(db.execute(fromValues))).toEqual(expected)
  expect(await runMysql(db.execute(fromArrays))).toEqual(expected)
})

test("SQLite decodes each nullable column of VALUES and UNNEST separately", () => {
  const db = Sq.Executor.make()
  return Effect.runPromise(Effect.gen(function*() {
    expect(yield* db.execute(fromValues)).toEqual(expected)
    expect(yield* db.execute(fromArrays)).toEqual(expected)
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("PostgreSQL numeric promotion is independent of the first cell", async () => {
  const integer = Q.cast(1, Pg.Type.int4())
  const floating = Q.cast(2.5, Pg.Type.float8())
  const rows = Q.values([{ x: integer }, { x: floating }]).pipe(Q.as("v"))
  const columns = Q.unnest({ x: [floating, integer] }, "u")
  const db = Pg.Executor.make()
  const sortedRows = Q.select({ x: rows.x }).pipe(Q.from(rows), Q.orderBy(rows.x))
  const sortedColumns = Q.select({ x: columns.x }).pipe(Q.from(columns), Q.orderBy(columns.x))
  expect(await runPostgres(db.execute(sortedRows))).toEqual([{ x: 1 }, { x: 2.5 }])
  expect(await runPostgres(db.execute(sortedColumns))).toEqual([{ x: 1 }, { x: 2.5 }])
})

test("PostgreSQL accepts negative fractional series steps", async () => {
  const series = Pg.Query.generateSeries(2, 1, -0.5)
  const plan = Q.select({ n: series.value }).pipe(Q.from(series), Q.orderBy(series.value))
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([{ n: 1 }, { n: 1.5 }, { n: 2 }])
})

test("PostgreSQL uses the promoted decoder even when only a typed NULL supplies that type", async () => {
  const big = Q.cast(2, Pg.Type.int8())
  const absent = Q.cast(null, Pg.Type.float8())
  const rows = Q.values([{ x: big }, { x: absent }]).pipe(Q.as("v"))
  const columns = Q.unnest({ x: [absent, big] }, "u")
  const db = Pg.Executor.make()
  const sortedRows = Q.select({ x: rows.x }).pipe(Q.from(rows), Q.orderBy(rows.x))
  const sortedColumns = Q.select({ x: columns.x }).pipe(Q.from(columns), Q.orderBy(columns.x))
  expect(await runPostgres(db.execute(sortedRows))).toEqual([{ x: 2 }, { x: null }])
  expect(await runPostgres(db.execute(sortedColumns))).toEqual([{ x: 2 }, { x: null }])
})

test("PostgreSQL projects numeric literals alongside int8 values as floating-point numbers", async () => {
  const big = Q.cast(2, Pg.Type.int8())
  const rows = Q.values([{ x: big }, { x: 3 }] as const).pipe(Q.as("v"))
  const plan = Q.select({ x: rows.x }).pipe(Q.from(rows), Q.orderBy(rows.x))
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([{ x: 2 }, { x: 3 }])
})

test("a standalone scalar subquery may aggregate its own rows inside either source", async () => {
  const count = Q.scalar(Q.select({ n: Q.count(Q.cast(1, Pg.Type.int4())) }))
  const values = Q.values([{ count }]).pipe(Q.as("counts"))
  const arrays = Q.unnest({ count: [count] }, "counts")
  const db = Pg.Executor.make()
  const rows = await runPostgres(db.execute(Q.select({ n: values.count }).pipe(Q.from(values))))
  const columns = await runPostgres(db.execute(Q.select({ n: arrays.count }).pipe(Q.from(arrays))))
  expect(rows.map(row => Number(row.n))).toEqual([1])
  expect(columns.map(row => Number(row.n))).toEqual([1])
})
