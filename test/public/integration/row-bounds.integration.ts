import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Checked, Column, Executor, Query as Q, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const accounts = Table.make("qb_row_bounds", { org: Column.int(), login: Column.text().pipe(Column.nullable), id: Column.int() })
  .pipe(Unique.make(a => [a.org, a.login]))
const ids = Q.select({ id: accounts.id }).pipe(Q.from(accounts), Q.where(Q.eq(accounts.org, 1)))
const find = (login: string) => Checked.strictScalar(ids.pipe(Q.where(Q.eq(accounts.login, login))))
// MySQL temporary tables may only be opened once in a statement.
const found = Q.select({ id: find("alice") })
const absent = Q.select({ id: find("nobody") })
const nullableKey = ids.pipe(Q.where(Q.isNotDistinctFrom(accounts.login, null)))
const rawFilter = Q.select({ id: Q.literal(1) }).pipe(Q.from(accounts), Q.having(Q.literal(true)))

const exercise = (
  lookup: Effect.Effect<Q.ResultRow<typeof found>, unknown, SqlClient.SqlClient>,
  missing: Effect.Effect<Q.ResultRow<typeof absent>, unknown, SqlClient.SqlClient>,
  duplicates: Effect.Effect<Q.ResultRows<typeof nullableKey>, unknown, SqlClient.SqlClient>,
  engine: Effect.Effect<void, unknown, SqlClient.SqlClient>
) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const result = yield* Effect.result(sql.withTransaction(Effect.gen(function*() {
    yield* sql.unsafe("create temporary table qb_row_bounds (org integer not null, login varchar(60), id integer not null, unique(org, login))")
    yield* sql.unsafe("insert into qb_row_bounds values (1,'alice',1),(2,'alice',2),(1,null,3),(1,null,4)")
    expect(yield* lookup).toEqual({ id: 1 })
    expect(yield* missing).toEqual({ id: null })
    expect(yield* duplicates).toHaveLength(2)
    yield* engine
    return yield* Effect.fail("rollback" as const)
  })))
  expect(Result.isFailure(result) && result.failure).toBe("rollback")
})

test("PostgreSQL composite lookups are scalar while an opaque set-returning call may emit many rows", () => {
  const db = Pg.Executor.make()
  const series = Q.select({ n: Pg.Function.call("generate_series", Q.cast(1, Pg.Type.int4()), Q.cast(2, Pg.Type.int4())) })
  return runPostgres(exercise(
    db.execute(found).pipe(Executor.exactlyOne),
    db.execute(absent).pipe(Executor.exactlyOne),
    db.execute(nullableKey),
    Effect.gen(function*() {
      expect(yield* db.execute(series)).toHaveLength(2)
    })
  ))
})

test("MySQL HAVING without an aggregate can preserve every input row", () => {
  const db = My.Executor.make()
  return runMysql(exercise(
    db.execute(found).pipe(Executor.exactlyOne),
    db.execute(absent).pipe(Executor.exactlyOne),
    db.execute(nullableKey),
    Effect.gen(function*() {
      expect(yield* db.execute(rawFilter)).toHaveLength(4)
    })
  ))
})

test("SQLite treats negative offsets as zero and emits one ungrouped aggregate over empty input", () => {
  const db = Sq.Executor.make()
  const total = Q.select({ n: Q.count(accounts.id) }).pipe(Q.from(accounts), Q.where(false))
  return Effect.runPromise(exercise(
    db.execute(found).pipe(Executor.exactlyOne),
    db.execute(absent).pipe(Executor.exactlyOne),
    db.execute(nullableKey),
    Effect.gen(function*() {
      expect(yield* db.execute(total.pipe(Q.limit(-1), Q.offset(-1)))).toHaveLength(1)
      expect(yield* db.execute(total.pipe(Q.limit(-1), Q.offset(1)))).toEqual([])
    })
  ).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})
