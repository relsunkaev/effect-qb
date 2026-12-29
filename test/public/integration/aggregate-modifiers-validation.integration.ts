import { deepStrictEqual } from "node:assert"
import { test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL computes a window over distinct array counts per group", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_window_inputs (id int, samples int[]) on commit drop")
    yield* sql.unsafe("insert into qb_window_inputs values (1, '{1}'), (1, '{1}'), (1, '{2}'), (2, '{1}')")
    const t = Table.make("qb_window_inputs", { id: Column.int(), samples: Column.int().pipe(Pg.Column.array()) })
    const n = Q.count(t.samples).pipe(Aggregate.distinct)
    const total = Q.over(Pg.Function.sum(n))
    const db = Pg.Executor.make()
    deepStrictEqual(yield* db.execute(Q.select({ total }).pipe(Q.from(t))), [{ total: "2" }])
    const groups = Q.select({ id: t.id, n, total }).pipe(Q.from(t), Q.groupBy(t.id), Q.orderBy(t.id))
    deepStrictEqual(yield* db.execute(groups), [{ id: 1, n: "2", total: "3" }, { id: 2, n: "1", total: "3" }])
  })))))

test("PostgreSQL orders DISTINCT timestamp values before encoding the JSON result", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_distinct_times (created timestamp) on commit drop")
    yield* sql.unsafe("insert into qb_distinct_times values ('2026-01-02'), ('2026-01-01'), ('2026-01-02')")
    const t = Table.make("qb_distinct_times", { created: Column.timestamp() })
    const times = Pg.Function.jsonbAgg(t.created).pipe(Aggregate.distinct, Aggregate.orderBy(t.created))
    const rows = yield* Pg.Executor.make().execute(Q.select({ times }).pipe(Q.from(t)))
    deepStrictEqual(rows, [{ times: ["2026-01-01T00:00:00", "2026-01-02T00:00:00"] }])
  })))))

test("PostgreSQL accepts grouped scalar functions and grouped aggregates inside a window", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_window_calls (id int, v int) on commit drop")
    yield* sql.unsafe("insert into qb_window_calls values (1, 2), (1, 3), (2, 2)")
    const t = Table.make("qb_window_calls", { id: Column.int(), v: Column.int() })
    const plus = Pg.Function.define({ name: "int4pl", parameters: [Type.int(), Type.int()], returns: Type.int() })
    const n = Q.over(Q.count(plus(Q.max(t.v), t.id)))
    const first = Pg.Function.firstValue(Q.max(t.v), { orderBy: [{ value: t.id }] })
    const rows = yield* Pg.Executor.make().execute(Q.select({ n, first }).pipe(Q.from(t), Q.groupBy(t.id)))
    deepStrictEqual(rows, [{ n: "2", first: 3 }, { n: "2", first: 3 }])
  })))))
