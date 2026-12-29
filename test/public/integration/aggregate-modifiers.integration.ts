import { deepStrictEqual } from "node:assert"
import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

const readings = Table.make("qb_aggregate_modifiers", { id: Column.int(), score: Column.int() })
const filtered = Aggregate.filter(Q.gt(readings.id, 1))
const count = Q.count(readings.score).pipe(Aggregate.distinct)
const prepare = Statement.make({ min: readings.id }, ({ min }) => Q.select({
  count: count.pipe(Aggregate.orderBy(readings.score), Aggregate.filter(Q.gt(readings.id, min))),
  maximum: Q.max(readings.score).pipe(Aggregate.filter(Q.gt(readings.id, min)))
}).pipe(Q.from(readings)))

const seed = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("create temporary table qb_aggregate_modifiers (id int primary key, score int)")
  yield* sql.unsafe("insert into qb_aggregate_modifiers values (1, 1), (2, 20), (3, 20), (4, 40), (5, 80)")
})

test("PostgreSQL computes an interpolated percentile inside the filtered group", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const db = Pg.Executor.make().pipe(Pg.Executor.readOnly)
    const statement = db.prepare(prepare)
    deepStrictEqual(yield* statement.execute({ min: 1 }), [{ count: "3", maximum: 80 }])
    deepStrictEqual(yield* statement.execute({ min: 5 }), [{ count: "0", maximum: null }])
    const star = Pg.Function.defineAggregate({
      name: "count", parameters: [], returns: Pg.Type.int8(), readOnly: true, nullability: "never"
    })
    const query = Q.select({
      n: star().pipe(filtered),
      score: Pg.Function.sum(readings.score).pipe(filtered, Aggregate.distinct),
      median: Pg.Function.percentileCont(0.5, readings.score).pipe(filtered),
      high: Pg.Function.percentileCont(0.25, readings.score, "desc").pipe(filtered),
      missing: Pg.Function.percentileCont(0.5, readings.score).pipe(Aggregate.filter(Q.gt(readings.id, 5))),
      top: Pg.Function.jsonbAgg(readings.id).pipe(Aggregate.orderBy(readings.score, "desc"), filtered)[0]!
    }).pipe(Q.from(readings))
    const rows = yield* db.execute(query)
    deepStrictEqual(rows, [{ n: "4", score: "140", median: 30, high: 50, missing: null, top: 5 }])
    expect(rows.every(Schema.is(Q.resultSchema(query)))).toBe(true)
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("drop table qb_aggregate_modifiers")
  })))))

test("SQLite compiles aggregate ordering and applies FILTER per aggregate and inside OVER", () =>
  Effect.runPromise(Effect.gen(function*() {
    yield* seed
    const db = Sq.Executor.make()
    const statement = db.prepare(prepare)
    deepStrictEqual(yield* statement.execute({ min: 1 }), [{ count: "3", maximum: 80 }])
    deepStrictEqual(yield* statement.execute({ min: 5 }), [{ count: "0", maximum: null }])
    const query = Q.select({ n: Q.over(Q.count(readings.score).pipe(filtered)) }).pipe(Q.from(readings))
    deepStrictEqual(yield* db.execute(query), Array(5).fill({ n: "4" }))
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

test("MySQL counts distinct inputs and computes the distinct sum", () =>
  runMysql(My.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const query = Q.select({ n: count, sum: My.Function.sum(readings.score).pipe(Aggregate.distinct) }).pipe(Q.from(readings))
    deepStrictEqual(yield* My.Executor.make().execute(query), [{ n: "4", sum: "141" }])
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("drop temporary table qb_aggregate_modifiers")
  }))))
