import { deepStrictEqual, strictEqual } from "node:assert"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres } from "./helpers.ts"

export const target = Table.make("qb_stream_copy", {
  id: Column.int().pipe(Column.primaryKey),
  label: Column.text().pipe(Column.default(Query.literal("default")))
})

const source = Table.make("qb_stream_origin", { id: Column.int() })
const db = Pg.Executor.make()
const read = Query.select({ id: source.id }).pipe(Query.from(source), Query.orderBy(source.id))
const prepared = db.prepare(Statement.make({ last: source.id }, ({ last }) =>
  read.pipe(Query.where(Query.lte(source.id, last)))))
const sink = Pg.Bulk.insertSink(target, { batchSize: 10 })

// Run outside the test process so a blocked rollback cannot stall the suite.
if (import.meta.main) await runPostgres(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const clear = sql.unsafe("drop table if exists qb_stream_origin, qb_stream_copy")
  yield* clear
  yield* Effect.gen(function*() {
    yield* db.execute(Query.createTable(source))
    yield* db.execute(Query.createTable(target))
    yield* sql.unsafe("insert into qb_stream_origin select generate_series(1,1101)")
    const count = sql.unsafe("select count(*)::int as n from qb_stream_copy")
    for (const last of [0, 3, 20, 1101]) {
      yield* Stream.run(prepared.stream({ last }), sink)
      deepStrictEqual(yield* count, [{ n: last }])
      yield* sql.unsafe("truncate qb_stream_copy")
    }
    const failure = yield* db.stream(read).pipe(
      Stream.take(17), Stream.concat(Stream.fail("abort copy")), Stream.run(sink), Effect.flip
    )
    strictEqual(failure, "abort copy")
    deepStrictEqual(yield* count, [{ n: 0 }])

    // A failed batch aborts the transaction while the source still has pages
    // to fetch. Releasing the cursor must preserve the original write error.
    yield* sql.unsafe("insert into qb_stream_copy values (11, 'old')")
    const duplicate = yield* db.stream(read).pipe(Stream.run(sink), Effect.flip)
    strictEqual(duplicate._tag, "BulkBatchError")
    deepStrictEqual(yield* sql.unsafe("select id from qb_stream_copy"), [{ id: 11 }])
    yield* sql.unsafe("truncate qb_stream_copy")

    const blocked = yield* Deferred.make<void>()
    const copy = yield* db.stream(read).pipe(
      Stream.rechunk(1),
      Stream.tap(row => row.id === 11
        ? Deferred.succeed(blocked, undefined).pipe(Effect.andThen(Effect.never))
        : Effect.void),
      Stream.run(sink), Effect.forkChild
    )
    yield* Deferred.await(blocked)
    yield* Fiber.interrupt(copy)
    deepStrictEqual(yield* count, [{ n: 0 }])

    // The stream and sink must see the caller's uncommitted data and follow its rollback.
    const outer = yield* Pg.Executor.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("insert into qb_stream_origin values (0)")
      // Concurrent operators start their producer before the sink begins
      // consuming. They must also yield the transaction's wire to the sink.
      const rows = db.stream(read)
      const cursors = sql.unsafe("select name from pg_cursors where name <> '' and statement like '%qb_stream_origin%'")
      for (const input of [
        rows.pipe(Stream.buffer({ capacity: 3 })),
        rows.pipe(Stream.mapEffect(row => Effect.succeed(row), { concurrency: 4 })),
        rows.pipe(Stream.merge(rows.pipe(Stream.map(row => ({ id: row.id + 1500 })))))
      ]) {
        yield* input.pipe(Stream.take(17), Stream.run(sink))
        deepStrictEqual(yield* count, [{ n: 17 }])
        deepStrictEqual(yield* cursors, [])
        yield* sql.unsafe("truncate qb_stream_copy")
      }
      const conflict = yield* rows.pipe(Stream.merge(rows), Stream.run(sink), Effect.flip)
      strictEqual(conflict._tag, "BulkBatchError")
      deepStrictEqual(yield* count, [{ n: 0 }])
      deepStrictEqual(yield* cursors, [])
      for (const transaction of ["all", "batch"] as const) {
        yield* db.stream(read).pipe(Stream.take(12), Stream.run(Pg.Bulk.insertSink(target, { batchSize: 10, transaction })))
        deepStrictEqual(yield* sql.unsafe("select min(id) as first, count(*)::int as n from qb_stream_copy"),
          [{ first: 0, n: 12 }])
        deepStrictEqual(yield* cursors, [])
        yield* sql.unsafe("truncate qb_stream_copy")
      }
      yield* Stream.run(db.stream(read), sink)
      deepStrictEqual(yield* count, [{ n: 1102 }])
      return yield* Effect.fail("abort transaction")
    })).pipe(Effect.flip)
    strictEqual(outer, "abort transaction")
    deepStrictEqual(yield* count, [{ n: 0 }])
  }).pipe(Effect.ensuring(clear.pipe(Effect.orDie)))
}))
