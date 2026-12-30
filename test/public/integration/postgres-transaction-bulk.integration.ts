import { expect, test } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Table } from "#standard"
import * as Pg from "#postgres"
import { unsafeAny } from "../../helpers/unsafe.ts"
import { runPostgres } from "./helpers.ts"

const serializable = Pg.Executor.withTransaction({ isolationLevel: "serializable" })

test("array-valued insert rows retain their boundaries, including an empty array", async () => {
  const items = Table.make("list_items", {
    id: Column.int(), tags: Column.text().pipe(Pg.Column.array())
  })
  // Plain JS callers can supply nested arrays even though they are not SQL literals.
  const source = Query.unnest(unsafeAny({ id: [1, 2], tags: [["red", "blue"], []] }), "input")
  await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table list_items (id int, tags text[]) on commit drop")
    const insert = Query.insert(items).pipe(Query.from(unsafeAny(source)))
    yield* Pg.Executor.make().execute(unsafeAny(insert))
    const rows = yield* sql.unsafe("select id, cardinality(tags) as size, tags[2] as second from list_items order by id")
    expect(rows).toEqual([{ id: 1, size: 2, second: "blue" }, { id: 2, size: 0, second: null }])
  }).pipe(serializable))
})

test("postgres sets isolation on the ambient connection and rejects changes at a savepoint", async () => {
  const result = await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql.unsafe<{ transaction_isolation: string }>("SHOW transaction_isolation")
    const nested = yield* Effect.result(serializable(Effect.void))
    return { isolation: rows[0]?.transaction_isolation, nested }
  }).pipe(serializable))
  expect(result.isolation).toBe("serializable")
  expect(Result.isFailure(result.nested) && result.nested.failure).toEqual({
    _tag: "TransactionIsolationError",
    reason: "nested-transaction",
    isolationLevel: "serializable"
  })
})

test("postgres exposes a COMMIT conflict as a SerializationFailureError", async () => {
  await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create table qb_serializable_commit (id int primary key, active boolean not null)")
    yield* sql.unsafe("insert into qb_serializable_commit values (1, true), (2, true)")
    const firstRead = yield* Deferred.make<void>()
    const secondRead = yield* Deferred.make<void>()
    const secondUpdated = yield* Deferred.make<void>()
    const firstSettled = yield* Deferred.make<void>()
    let secondBodyCompleted = false

    const first = Effect.gen(function*() {
      yield* sql.unsafe("select count(*) from qb_serializable_commit where active")
      yield* Deferred.succeed(firstRead, undefined)
      yield* Deferred.await(secondRead)
      yield* sql.unsafe("update qb_serializable_commit set active = false where id = 1")
      yield* Deferred.await(secondUpdated)
    }).pipe(serializable, Effect.ensuring(Deferred.succeed(firstSettled, undefined)), Effect.result)

    const second = Effect.gen(function*() {
      yield* sql.unsafe("select count(*) from qb_serializable_commit where active")
      yield* Deferred.succeed(secondRead, undefined)
      yield* Deferred.await(firstRead)
      yield* sql.unsafe("update qb_serializable_commit set active = false where id = 2").pipe(
        Effect.ensuring(Deferred.succeed(secondUpdated, undefined))
      )
      yield* Deferred.await(firstSettled)
      secondBodyCompleted = true
    }).pipe(serializable, Effect.result)

    const [committed, aborted] = yield* Effect.all([first, second], { concurrency: "unbounded" })
    expect(Result.isSuccess(committed)).toBe(true)
    expect(secondBodyCompleted).toBe(true)
    expect(Result.isFailure(aborted) && aborted.failure).toBeInstanceOf(Pg.Errors.SerializationFailureError)
    const rows = yield* sql.unsafe("select id, active from qb_serializable_commit order by id")
    expect(rows).toEqual([{ id: 1, active: false }, { id: 2, active: true }])
  }).pipe(Effect.ensuring(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("drop table if exists qb_serializable_commit").pipe(Effect.orDie)
  }))))
})

test("postgres retries the entire transaction after a SerializationFailureError", async () => {
  let attempts = 0
  const result = await runPostgres(Effect.gen(function*() {
    const executor = Pg.Executor.make()
    const sql = yield* SqlClient.SqlClient
    attempts++
    if (attempts === 1) {
      yield* sql.unsafe("do $$ begin raise exception using errcode = '40001', message = 'retry test'; end $$")
    }
    return yield* executor.execute(Query.select({ value: Query.literal("retried") }))
  }).pipe(serializable, Effect.retry({ times: 1, while: (error) => error instanceof Pg.Errors.SerializationFailureError })))
  expect(result).toEqual([{ value: "retried" }])
  expect(attempts).toBe(2)
})

test("postgres bulk inserts respect the bind budget and preserve writes and rollback", async () => {
  const docs = Table.make("qb_bulk_insert", {
    id: Column.int().pipe(Column.primaryKey),
    label: Column.text().pipe(Column.default(Query.literal("default label"))),
    data: Column.json(Schema.Struct({ amount: Schema.NumberFromString }))
  })
  const executor = Pg.Executor.make()
  await runPostgres(Effect.gen(function*() {
    yield* executor.execute(Query.createTable(docs))
    yield* Pg.Executor.insertMany(docs, [
      { id: 1, data: { amount: 10 } },
      { id: 2, data: { amount: 20 } },
      { id: 3, label: "explicit", data: { amount: 30 } },
      { id: 4, data: { amount: 40 } }
    ], { maxParameters: 3 })
    const invalidBudget = yield* Effect.result(Pg.Executor.insertMany(docs, [{ id: 8, data: { amount: 8 } }], { maxParameters: 1 }))
    expect(Result.isFailure(invalidBudget) && invalidBudget.failure).toMatchObject({ reason: "parameter-limit-exceeded", rowIndex: 0 })
    const fractionalId: number = 7.5 // Widen to exercise the runtime check as well.
    const invalidRow = yield* Effect.result(Pg.Executor.insertMany(docs, [
      { id: 6, data: { amount: 60 } }, { id: fractionalId, data: { amount: 70 } }
    ]))
    expect(Result.isFailure(invalidRow) && invalidRow.failure).toMatchObject({ reason: "invalid-row", rowIndex: 1 })
    const failed = yield* Effect.result(Pg.Executor.insertMany(docs, [
      { id: 5, data: { amount: 50 } }, { id: 1, data: { amount: 60 } }
    ], { maxParameters: 2 }))
    expect(Result.isFailure(failed) && Pg.Errors.hasSqlState(failed.failure, "23505")).toBe(true)
    const read = Query.select({ id: docs.id, label: docs.label, data: docs.data }).pipe(
      Query.from(docs),
      Query.orderBy(docs.id)
    )
    expect(yield* executor.execute(read)).toEqual([
      { id: 1, label: "default label", data: { amount: 10 } },
      { id: 2, label: "default label", data: { amount: 20 } },
      { id: 3, label: "explicit", data: { amount: 30 } },
      { id: 4, label: "default label", data: { amount: 40 } }
    ])
  }).pipe(Effect.ensuring(executor.execute(Query.dropTable(docs, { ifExists: true })).pipe(Effect.orDie))))
})

test("postgres bulk inserts execute a snapshot that exceeds the wire parameter limit", async () => {
  const snapshots = Table.make("qb_bulk_snapshot", {
    id: Column.int().pipe(Column.primaryKey),
    account: Column.int(),
    cents: Column.int(),
    note: Column.text()
  })
  const executor = Pg.Executor.make()
  const rows = Array.from({ length: 16_385 }, (_, id) => ({ id, account: id % 3, cents: 100, note: "snapshot" }))
  const result = await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* executor.execute(Query.createTable(snapshots))
    yield* Pg.Executor.insertMany(snapshots, rows)
    return yield* sql.unsafe("select count(*)::int as size from qb_bulk_snapshot")
  }).pipe(Effect.ensuring(executor.execute(Query.dropTable(snapshots, { ifExists: true })).pipe(Effect.orDie))))
  expect(result).toEqual([{ size: rows.length }])
})
