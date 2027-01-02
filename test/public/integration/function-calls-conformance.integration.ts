import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const date = new Date("2024-04-10T12:15:19.123Z")

test("PostgreSQL resolves temporal binds and nullable nextval references in the same transaction", async () => {
  const refs = Table.make("qb_sequence_refs", { name: Column.text().pipe(Column.nullable) })
  const query = Q.select({
    next: Pg.Function.nextVal(refs.name),
    values: Pg.Function.call("array", 1, 2.5, null),
    year: Pg.Function.call("extract", "year", Q.literal(date)),
    missing: Pg.Function.call("extract", "epoch", null)
  }).pipe(Q.from(refs), Q.orderBy(refs.name))
  const result = await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary sequence qb_call_ids start with 9007199254740993")
    yield* sql.unsafe("create temporary table qb_sequence_refs (name text)")
    yield* sql.unsafe("insert into qb_sequence_refs values ('pg_temp.qb_call_ids'), (null)")
    expect<readonly object[]>(yield* Pg.Executor.make().execute(query)).toEqual([
      { next: "9007199254740993", year: "2024", missing: null, values: [1, 2.5, null] },
      { next: null, year: "2024", missing: null, values: [1, 2.5, null] }
    ])
    return yield* Effect.fail("rollback" as const)
  }).pipe(Pg.Executor.withTransaction({ isolationLevel: "read committed" }), Effect.result))
  expect(Result.isFailure(result) && result.failure).toBe("rollback")
})

test("MySQL extracts a compound unit and preserves the integer result", async () => {
  const query = Q.select({
    month: My.Function.call("extract", "year_month", date),
    missing: My.Function.call("extract", "year", null)
  })
  expect<readonly object[]>(await runMysql(My.Executor.make().execute(query))).toEqual([{ month: "202404", missing: null }])
})

test("SQLite binds Date literals and subsequent parameters and executes EXTRACT via strftime", async () => {
  const query = Q.select({
    year: Sq.Function.call("extract", "year", date),
    day: Sq.Function.call("extract", Q.literal("day"), Q.literal(date)),
    at: Q.literal(date),
    label: Sq.Function.call("lower", "EXAMPLE"),
    missing: Sq.Function.call("extract", "year", null)
  })
  const rows = await Effect.runPromise(Sq.Executor.make().execute(query)
    .pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  expect<readonly object[]>(rows).toEqual([{ year: 2024, day: 10, at: "2024-04-10T12:15:19.123", label: "example", missing: null }])
})
