import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Table } from "#standard"
import * as Pg from "#postgres"
import * as Mysql from "#mysql"
import * as Sqlite from "#sqlite"
import * as Errors from "effect-qb/errors"
import { runMysql, runPostgres } from "./helpers.ts"

test("PostgreSQL deferred duplicates fail at commit with the same predicate as ordinary writes", async () => {
  let finished = false
  const result = await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`create temporary table qb_deferred_unique (
      id int constraint qb_unique_id unique deferrable initially deferred
    ) on commit drop`)
    yield* sql.unsafe("insert into qb_deferred_unique values (1), (1)")
    finished = true
  }).pipe(Pg.Executor.withNormalizedTransaction, Effect.result))
  expect(finished).toBe(true)
  if (Result.isSuccess(result) || !Errors.isUniqueViolation(result.failure)) throw new Error("Expected a duplicate")
  expect(result.failure.constraintName).toBe("qb_unique_id")
})

test("PostgreSQL isolation setup precedes the body and a failed savepoint can be recovered", async () => {
  const rows = await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const failed = yield* sql.unsafe("do $$ begin raise exception using errcode = '40001'; end $$")
      .pipe(Pg.Executor.withNormalizedTransaction, Effect.result)
    expect(Result.isFailure(failed) && Errors.isSerializationFailure(failed.failure)).toBe(true)
    return yield* sql.unsafe("show transaction_isolation")
  }).pipe(Pg.Executor.withNormalizedTransaction({ isolationLevel: "serializable" })))
  expect(rows).toEqual([{ transaction_isolation: "serializable" }])
})

test("MySQL preserves executor metadata and rolls back only the failed savepoint", async () => {
  const items = Table.make("qb_savepoint_items", { id: Column.int().pipe(Column.primaryKey) })
  const rows = await runMysql(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_savepoint_items (id int primary key)")
    return yield* Effect.gen(function*() {
      yield* sql.unsafe("insert into qb_savepoint_items values (1)")
      const result = yield* Effect.gen(function*() {
        yield* sql.unsafe("insert into qb_savepoint_items values (2)")
        yield* Mysql.Executor.make().execute(Query.insert(items, { id: 1 }))
      }).pipe(Mysql.Executor.withNormalizedTransaction, Effect.result)
      if (Result.isSuccess(result) || !Errors.isUniqueViolation(result.failure)) throw new Error("Expected a duplicate")
      expect(result.failure.query?.sql).toContain("qb_savepoint_items")
      return yield* sql.unsafe("select id from qb_savepoint_items")
    }).pipe(Effect.ensuring(sql.unsafe("drop temporary table qb_savepoint_items").pipe(Effect.orDie)))
  }).pipe(Mysql.Executor.withNormalizedTransaction))
  expect(rows).toEqual([{ id: 1 }])
})

test("SQLite preserves the extended codes for body and deferred commit errors", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("pragma foreign_keys = on")
    yield* sql.unsafe("create table parent (id integer primary key)")
    yield* sql.unsafe("create table child (id int references parent(id) deferrable initially deferred)")
    yield* sql.unsafe("insert into parent values (1)")
    const duplicate = yield* sql.unsafe("insert into parent values (1)")
      .pipe(Sqlite.Executor.withNormalizedTransaction, Effect.result)
    expect(Result.isFailure(duplicate) && Errors.isUniqueViolation(duplicate.failure)).toBe(true)
    let finished = false
    const deferred = yield* Effect.gen(function*() {
      yield* sql.unsafe("insert into child values (2)")
      finished = true
    }).pipe(Sqlite.Executor.withNormalizedTransaction, Effect.result)
    expect(finished).toBe(true)
    expect(Result.isFailure(deferred) && Errors.isForeignKeyViolation(deferred.failure)).toBe(true)
    expect(yield* sql.unsafe("select id from child")).toEqual([])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})
