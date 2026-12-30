import { deepStrictEqual, ok, strictEqual } from "node:assert"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Sink from "effect/Sink"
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

    // Overlap independent waits under the same watchdog. Each transaction
    // shadows the shared target, which must keep only the sentinel row.
    yield* sql.unsafe("insert into qb_stream_copy (id) values (0)")
    const temporaryTarget = sql.unsafe(
      "create temporary table qb_stream_copy (like public.qb_stream_copy including all) on commit drop"
    )

    // Hold a later page on another connection. A buffered producer can
    // otherwise block the sink's rollback until PostgreSQL times out.
    const locked = yield* Deferred.make<void>()
    const holder = yield* Pg.Executor.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("select id from qb_stream_origin where id = 980 for update")
      yield* Deferred.succeed(locked, undefined)
      yield* Effect.never
    })).pipe(Effect.forkChild)
    yield* Deferred.await(locked)
    const blockedPages = Pg.Executor.withTransaction(Effect.gen(function*() {
      yield* temporaryTarget
      yield* sql.unsafe("set local statement_timeout = 4000")
      const rows = db.stream(read.pipe(Query.lock("update")))
      const buffered = rows.pipe(Stream.buffer({ capacity: 3 }))
      const write = Pg.Bulk.insertSink(target, { batchSize: 110 })
      const attempts: readonly Effect.Effect<void, { readonly _tag: string }, SqlClient.SqlClient>[] = [
        Pg.Executor.withTransaction(Stream.runDrain(buffered)),
        Stream.run(rows, write),
        Stream.run(buffered, write),
        Stream.run(rows.pipe(Stream.mapEffect(Effect.succeed, { concurrency: 4 })), write),
        Stream.run(rows.pipe(Stream.merge(Stream.empty)), write)
      ]
      for (const copy of attempts) {
        const started = Date.now()
        const failure = yield* copy.pipe(Effect.timeout("350 millis"), Effect.flip)
        strictEqual(failure._tag, "TimeoutError")
        deepStrictEqual(yield* count, [{ n: 0 }])
        deepStrictEqual(yield* sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'"), [])
        ok(Date.now() - started < 2500, "rollback must run before PostgreSQL's statement timeout")
      }

      // A failed pull, defect or invalid row must cancel the blocked page
      // before any savepoint rollback waits for the connection.
      const delayed = rows.pipe(Stream.buffer({ capacity: 1024 }), Stream.tap(() => Effect.sleep("50 millis")))
      for (const transaction of ["all", "batch"] as const) {
        const single = Pg.Bulk.insertSink(target, { batchSize: 1, transaction })
        const aborted = yield* delayed.pipe(
          Stream.tap(() => Effect.fail("abort before write")), Stream.run(single), Effect.timeout("1 second"), Effect.flip
        )
        strictEqual(aborted, "abort before write")
        deepStrictEqual(yield* count, [{ n: 0 }])

        const failure = yield* Stream.make({ id: -1 }).pipe(
          Stream.concat(delayed.pipe(Stream.tap(() => Effect.fail("upstream failure")))),
          Stream.run(single), Effect.timeout("1 second"), Effect.flip
        )
        strictEqual(failure, "upstream failure")
        deepStrictEqual(yield* count, [{ n: transaction === "batch" ? 1 : 0 }])
        yield* sql.unsafe("truncate qb_stream_copy")

        const defect = new Error("upstream defect")
        const exit = yield* delayed.pipe(
          Stream.tap(() => Effect.die(defect)), Stream.run(single), Effect.timeout("1 second"), Effect.exit
        )
        ok(Exit.isFailure(exit))
        const reason = exit.cause.reasons[0]
        ok(reason?._tag === "Die")
        strictEqual(reason.defect, defect)

        const invalid = yield* delayed.pipe(
          Stream.map(() => ({ id: 1.5 })), Stream.run(single), Effect.timeout("1 second"), Effect.flip
        )
        strictEqual(invalid._tag, "BulkBatchError")
        strictEqual(invalid.cause._tag, "BulkInsertError")
        strictEqual(invalid.cause.reason, "invalid-row")
        deepStrictEqual(yield* count, [{ n: 0 }])
        deepStrictEqual(yield* sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'"), [])
      }
    })).pipe(Effect.ensuring(Fiber.interrupt(holder)))

    // The buffered producer starts a second page while the consumer only
    // wants one row. Cancelling that page would abort the caller's transaction.
    const prefetchErrors = Pg.Executor.withTransaction(Effect.gen(function*() {
      yield* temporaryTarget
      const slow = Table.make("qb_stream_prefetch", { id: Column.int() })
      yield* sql.unsafe(`create temporary view qb_stream_prefetch as
        select case when n = 513 then (pg_sleep(0.6) is null)::int else n end as id
        from generate_series(1, 1024) n`)
      const limited = db.stream(Query.select({ id: slow.id }).pipe(Query.from(slow))).pipe(
        Stream.buffer({ capacity: 1024 }), Stream.take(1), Stream.tap(() => Effect.sleep("75 millis"))
      )
      const sentinel = yield* limited.pipe(
        Stream.concat(Stream.fail("upstream sentinel")), Stream.run(sink), Effect.flip
      )
      strictEqual(sentinel, "upstream sentinel")
      deepStrictEqual(yield* count, [{ n: 0 }])
      yield* Pg.Executor.withTransaction(Stream.runDrain(limited))
      deepStrictEqual(yield* sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'"), [])

      // Page two can also fail before the first row leaves the buffer.
      // A later SQL error must not hide the first error on this connection.
      const broken = Table.make("qb_stream_broken", { id: Column.int() })
      yield* sql.unsafe(`create temporary view qb_stream_broken as
        select case when n = 513 then 1 / (n - 513) else n end as id
        from generate_series(1, 1800) n`)
      const failing = db.stream(Query.select({ id: broken.id }).pipe(Query.from(broken)))
      const prefix = failing.pipe(
        Stream.buffer({ capacity: 1024 }), Stream.take(1), Stream.tap(() => Effect.sleep("50 millis"))
      )
      const application = { _tag: "ApplicationError", code: "25P02" }
      for (const next of [sql.unsafe("select 1"), Pg.Bulk.insert(target, [{ id: 1 }])]) {
        const failure = yield* Pg.Executor.withNormalizedTransaction(Effect.gen(function*() {
          yield* Stream.runDrain(prefix)
          yield* next
        })).pipe(Effect.flip)
        ok(Pg.Errors.hasSqlState(failure, "22012"))
        // The follow-up statement can also run *inside* the sink's pull.
        for (const transaction of ["all", "batch"] as const) {
          const tapped = yield* prefix.pipe(
            Stream.tap(() => Effect.gen(function*() { yield* next })),
            Stream.run(Pg.Bulk.insertSink(target, { transaction })), Effect.flip
          )
          ok(Pg.Errors.hasSqlState(tapped, "22012"))
        }
      }
      const write = yield* Pg.Executor.withNormalizedTransaction(Stream.run(prefix, sink)).pipe(Effect.flip)
      strictEqual(write._tag, "BulkBatchError")
      ok(Pg.Errors.hasSqlState(write.cause, "22012"))
      for (const transaction of ["all", "batch"] as const) {
        const empty = yield* prefix.pipe(
          Stream.filter(() => false), Stream.run(Pg.Bulk.insertSink(target, { transaction })), Effect.flip
        )
        ok(Pg.Errors.hasSqlState(empty, "22012"))
        const failed = yield* prefix.pipe(
          Stream.tap(() => Effect.fail(application)), Stream.run(Pg.Bulk.insertSink(target, { transaction })), Effect.flip
        )
        strictEqual(failed, application)
        deepStrictEqual(yield* count, [{ n: 0 }])
      }
      const preserved = yield* Pg.Executor.withNormalizedTransaction(Effect.gen(function*() {
        yield* Stream.runDrain(prefix)
        return yield* Effect.fail(application)
      })).pipe(Effect.flip)
      strictEqual(preserved, application)

      // A sibling FETCH or INSERT can see an aborted transaction while
      // merge tears down the producer that hit division by zero.
      const other = Table.make("qb_stream_other", { id: Column.int() })
      yield* sql.unsafe("create temporary view qb_stream_other as select -n as id from generate_series(1, 1800) n")
      const healthy = db.stream(Query.select({ id: other.id }).pipe(Query.from(other)))
      const merged = failing.pipe(Stream.merge(healthy))
      const reversed = healthy.pipe(Stream.merge(failing))
      const cursors = sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'")
      for (const input of [merged, reversed]) {
        for (const options of [{ batchSize: 512 }, {}]) {
          const error = yield* input.pipe(Stream.run(Pg.Bulk.insertSink(target, options)), Effect.flip)
          ok(Pg.Errors.hasSqlState(error._tag === "BulkBatchError" ? error.cause : error, "22012"))
          deepStrictEqual(yield* count, [{ n: 0 }])
          deepStrictEqual(yield* cursors, [])
        }
      }
      const buffer = Stream.buffer({ capacity: 2048 })
      for (const input of [
        merged, reversed, failing.pipe(Stream.merge(Stream.empty)),
        failing.pipe(buffer, Stream.merge(healthy.pipe(buffer)))
      ]) {
        const early = input.pipe(buffer, Stream.take(1), Stream.tap(() => Effect.sleep("50 millis")))
        for (const mode of ["drain", "all", "batch"] as const) {
          const error = yield* Effect.flip(mode === "drain"
            ? Pg.Executor.withNormalizedTransaction(Stream.runDrain(early))
            : Stream.run(early, Pg.Bulk.insertSink(target, { transaction: mode })))
          ok(Pg.Errors.hasSqlState(error._tag === "BulkBatchError" ? error.cause : error, "22012"))
          deepStrictEqual(yield* count, [{ n: 0 }])
          deepStrictEqual(yield* cursors, [])
        }
      }

      // A genuine server timeout on the prefetched page must reach the caller
      // before a later write or savepoint release can mask it with 25P02.
      yield* sql.unsafe("set local statement_timeout = 300")
      const timed = yield* limited.pipe(Stream.run(sink), Effect.flip)
      strictEqual(timed._tag, "BulkBatchError")
      ok(Pg.Errors.hasSqlState(timed.cause, "57014"))
      const drained = yield* limited.pipe(Stream.runDrain, Pg.Executor.withNormalizedTransaction, Effect.flip)
      ok(Pg.Errors.hasSqlState(drained, "57014"))
      deepStrictEqual(yield* count, [{ n: 0 }])
      deepStrictEqual(yield* sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'"), [])
    }))

    const nestedWrites = Pg.Executor.withTransaction(Effect.gen(function*() {
      yield* temporaryTarget
      const input = Table.make("qb_stream_open", { id: Column.int(), missing: Column.int() })
      const rows = db.stream(Query.select({ id: input.id }).pipe(Query.from(input)))
      const missing = db.stream(Query.select({ id: input.missing }).pipe(Query.from(input)))
      const cursors = sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'")
      // DECLARE can fail before a FETCH, even if the consumer stops at the
      // first row of a separate stream. Keep the planning error in both cases.
      yield* sql.unsafe("create temporary view qb_stream_open as select 1 / 0 as id")
      const first = Stream.make({ id: -1 })
      // A tap can catch and roll back its own failed savepoint. That cursor's
      // error must not poison the sink's next write.
      for (const transaction of ["all", "batch"] as const) {
        yield* first.pipe(
          Stream.tap(() => Effect.gen(function*() {
            const wrapped = yield* Pg.Executor.withNormalizedTransaction(Stream.runDrain(rows)).pipe(Effect.flip)
            ok(Pg.Errors.hasSqlState(wrapped, "22012"))
            const raw = yield* sql.withTransaction(Stream.runDrain(rows)).pipe(Effect.flip)
            ok(Pg.Errors.hasSqlState(raw, "22012"))
            yield* sql.unsafe("select 1")
          })),
          Stream.run(Pg.Bulk.insertSink(target, { transaction }))
        )
        deepStrictEqual(yield* count, [{ n: 1 }])
        deepStrictEqual(yield* cursors, [])
        yield* sql.unsafe("truncate qb_stream_copy")
      }
      for (const [source, code] of [
        [rows, "22012"],
        [first.pipe(Stream.concat(rows)), "22012"],
        [first.pipe(Stream.merge(Stream.unwrap(Effect.as(Effect.sleep(20), missing)))), "42703"]
      ] as const) {
        const early = source.pipe(
          Stream.buffer({ capacity: 2048 }), Stream.take(1), Stream.tap(() => Effect.sleep(65))
        )
        for (const mode of ["drain", "all", "batch"] as const) {
          const error = yield* Effect.flip(mode === "drain"
            ? Pg.Executor.withNormalizedTransaction(Stream.runDrain(early))
            : Stream.run(early, Pg.Bulk.insertSink(target, { transaction: mode })))
          ok(Pg.Errors.hasSqlState(error._tag === "BulkBatchError" ? error.cause : error, code))
          deepStrictEqual(yield* count, [{ n: 0 }])
          deepStrictEqual(yield* cursors, [])
        }
      }

      // The sink has stopped pulling before its continuation starts.
      const readBack = db.stream(Query.select({ id: target.id }).pipe(Query.from(target)))
      for (const transaction of ["all", "batch"] as const) {
        const write = Pg.Bulk.insertSink(target, { transaction }).pipe(Sink.mapEffect(() => Stream.runCollect(readBack)))
        deepStrictEqual(yield* first.pipe(Stream.run(write), Effect.timeout("1 second")), [{ id: -1 }])
        yield* sql.unsafe("truncate qb_stream_copy")
      }

      // Filtering the first page forces the same pull to fetch page two
      // after a nested sink has either committed or rolled back.
      yield* sql.unsafe("create or replace temporary view qb_stream_open as select n as id from generate_series(1, 550) n")
      for (const transaction of ["all", "batch"] as const) {
        const copy = Pg.Bulk.insertSink(target, { transaction })
        const nested = Effect.gen(function*() {
          yield* Stream.run(first, copy)
          const duplicate = yield* Stream.run(first, copy).pipe(Effect.flip)
          strictEqual(duplicate._tag, "BulkBatchError")
          ok(Pg.Errors.hasSqlState(duplicate.cause, "23505"))
        })
        yield* rows.pipe(
          Stream.tap(({ id }) => id === 1 ? nested : Effect.void),
          Stream.filter(({ id }) => id > 512), Stream.run(copy), Effect.timeout("1 second")
        )
        deepStrictEqual(yield* count, [{ n: 39 }])
        deepStrictEqual(yield* cursors, [])
        yield* sql.unsafe("truncate qb_stream_copy")

        // A sibling waiting for a savepoint must not block the active
        // producer or claim its cursor, even when the producer runs early.
        const split = Pg.Bulk.insertSink(target, { transaction, batchSize: 128 })
        yield* Effect.all([
          Pg.Executor.withNormalizedTransaction(Stream.runDrain(rows)),
          Stream.run(rows, split)
        ], { concurrency: 2 }).pipe(Effect.timeout("1 second"))
        deepStrictEqual(yield* count, [{ n: 550 }])
        deepStrictEqual(yield* cursors, [])
        yield* sql.unsafe("truncate qb_stream_copy")
        for (const source of [rows, rows.pipe(Stream.buffer({ capacity: 2 })), rows.pipe(Stream.merge(Stream.empty))]) {
          yield* Effect.all([
            Stream.run(source, split),
            source.pipe(Stream.map(({ id }) => ({ id: -id })), Stream.run(split))
          ], { concurrency: 2 }).pipe(Effect.timeout("1 second"))
          deepStrictEqual(yield* count, [{ n: 1_100 }])
          deepStrictEqual(yield* cursors, [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }

        // A producer may start before the sink opens its own savepoint.
        // Its nested write must not wait behind that same savepoint.
        const writeFirst = ({ id }: { id: number }) => id === 1 ? Stream.run(first, split) : Effect.void
        const tapped = rows.pipe(Stream.tap(writeFirst))
        const buffer = Stream.buffer({ capacity: 2_000 })
        for (const input of [
          tapped.pipe(buffer), tapped.pipe(Stream.merge(Stream.empty)), rows.pipe(buffer, Stream.tap(writeFirst), buffer)
        ]) {
          yield* Stream.run(input, split).pipe(Effect.timeout("1 second"))
          deepStrictEqual(yield* count, [{ n: 551 }])
          deepStrictEqual(yield* cursors, [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }

        // The second input starts another write while row one finishes a
        // batch. Releasing the first savepoint early strands that write.
        const single = Pg.Bulk.insertSink(target, { transaction, batchSize: 1 })
        // Concurrent map starts workers after the stream's scope has opened.
        // flatMap uses children of a scoped worker for its inner pulls.
        const sideWrite = (row: { id: number }) =>
          Pg.Bulk.insert(target, [{ id: -row.id }]).pipe(Effect.as(row))
        const few = rows.pipe(Stream.take(5))
        for (const input of [
          few.pipe(Stream.mapEffect(sideWrite, { concurrency: 2 })),
          few.pipe(Stream.mapEffect(sideWrite, { concurrency: 2, unordered: true }), buffer),
          few.pipe(Stream.flatMap(row => Stream.fromEffect(sideWrite(row)), { concurrency: 2 }))
        ]) {
          yield* Stream.run(input, single).pipe(Effect.timeout("1 second"))
          deepStrictEqual(yield* count, [{ n: 10 }])
          deepStrictEqual(yield* cursors, [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }
        // A second sink may have already forked a worker while waiting
        // for its sibling's savepoint. Neither can borrow the other's gate.
        const child = (row: { id: number }) => Stream.make({ id: -row.id }).pipe(
          Stream.mapEffect(inner => Pg.Bulk.insert(target, [{ id: inner.id - 100 }]).pipe(Effect.as(inner)),
            { concurrency: 2 }),
          Stream.run(single), Effect.as(row)
        )
        yield* Stream.make({ id: 1 }, { id: 2 }).pipe(
          Stream.rechunk(1), Stream.mapEffect(child, { concurrency: 2 }),
          Stream.run(single), Effect.timeout("1 second")
        )
        deepStrictEqual(yield* sql.unsafe("select id from qb_stream_copy order by id"),
          [-102, -101, -2, -1, 1, 2].map(id => ({ id })))
        yield* sql.unsafe("truncate qb_stream_copy")
        const delayed = Stream.fromEffect(Effect.as(Effect.sleep(30), { id: -1 }))
        yield* rows.pipe(
          Stream.take(5), Stream.rechunk(1),
          Stream.tap(({ id }) => id === 2 ? Stream.run(delayed, single) : Effect.void),
          buffer, Stream.run(single), Effect.timeout("1 second")
        )
        deepStrictEqual(yield* count, [{ n: 6 }])
        deepStrictEqual(yield* cursors, [])
        yield* sql.unsafe("truncate qb_stream_copy")
      }

      // Page two is already in flight when the tap starts. A nested pull
      // must not take over page three or cancel it on a handled failure.
      yield* sql.unsafe(`create or replace temporary view qb_stream_open as select case
        when n = 513 then n + (pg_sleep(0.025) is null)::int
        when n = 1025 then n + (pg_sleep(0.14) is null)::int
        else n end as id from generate_series(1, 6000) n`)
      for (const transaction of ["all", "batch"] as const) {
        const copy = Pg.Bulk.insertSink(target, { transaction })
        // Rolling back this failed sink must not cancel a sibling reader's
        // in-flight page just because both share the same connection.
        const [read, failure] = yield* Effect.all([
          Stream.runCount(rows),
          Stream.fail("sentinel").pipe(Stream.run(copy), Effect.delay(15), Effect.flip)
        ], { concurrency: 2 }).pipe(Effect.timeout("1 second"))
        strictEqual(read, 6_000)
        strictEqual(failure, "sentinel")
        deepStrictEqual(yield* cursors, [])
        for (const success of [true, false]) {
          const nested = Effect.gen(function*() {
            const delayed = Stream.fromEffect(Effect.as(Effect.sleep(65), { id: -1 }))
            if (success) return yield* Stream.run(delayed, copy)
            const caught = yield* delayed.pipe(Stream.concat(Stream.fail("handled")), Stream.run(copy), Effect.flip)
            strictEqual(caught, "handled")
          })
          yield* rows.pipe(
            Stream.buffer({ capacity: 16_000 }),
            Stream.tap(({ id }) => id === 1 ? nested : Effect.void),
            Stream.run(copy), Effect.timeout("2 seconds")
          )
          deepStrictEqual(yield* count, [{ n: success ? 6_001 : 6_000 }])
          deepStrictEqual(yield* cursors, [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }
      }

      // A short final page can finish the reader while the write fails.
      // The cursor, declared by a previous batch, survives this rollback.
      yield* sql.unsafe(`create or replace temporary view qb_stream_open as
        select case when n = 513 then 1 else n end as id from generate_series(1, 1000) n`)
      for (const source of [rows, rows.pipe(Stream.merge(Stream.empty)), rows.pipe(Stream.buffer({ capacity: 1 }))]) {
        for (const maxParameters of [47, 65_535]) {
          const write = Pg.Bulk.insertSink(target, { batchSize: 128, transaction: "batch", maxParameters })
          const error = yield* Stream.run(source, write).pipe(Effect.flip)
          strictEqual(error._tag, "BulkBatchError")
          ok(Pg.Errors.hasSqlState(error.cause, "23505"))
          deepStrictEqual(yield* count, [{ n: 512 }])
          deepStrictEqual(yield* cursors, [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }
      }
    }))

    // Finish unrelated buffered reads before starting the 350 ms checks.
    // Otherwise an event loop stall can mask the SQLSTATE under test.
    yield* Effect.all([blockedPages, prefetchErrors, nestedWrites], { concurrency: 3 })

    // A merged producer can request another page while a batch releases
    // its savepoint. Exercise boundaries both within and across pages.
    yield* Pg.Executor.withTransaction(Effect.gen(function*() {
      yield* temporaryTarget
      const input = Table.make("qb_stream_boundary", { id: Column.int() })
      const direct = db.stream(Query.select({ id: input.id }).pipe(Query.from(input)))
      const merged = direct.pipe(Stream.merge(Stream.make({ id: -5 })))
      yield* sql.unsafe("set local statement_timeout = 2600")
      for (const [options, boundary, total, committed] of [
        [{ batchSize: 256 }, 513, 1200, 512],
        [{}, 1025, 3000, 1000]
      ] as const) {
        for (const [expected, expression, at] of [
          ["success", "n", boundary], ["22012", `1 / (n - ${boundary})`, boundary],
          ["23505", "1", 2], ["23505", "1", boundary], ["timeout", "(pg_sleep(4) is null)::int", boundary]
        ] as const) {
          yield* sql.unsafe(`create or replace temporary view qb_stream_boundary as
            select case when n = ${at} then ${expression} else n end as id
            from generate_series(1, ${total}) n`)
          for (const [stream, transaction] of [
            [direct, "batch"], [merged, "all"], [merged, "batch"]
          ] as const) {
            const started = Date.now()
            const exit = yield* stream.pipe(
              Stream.run(Pg.Bulk.insertSink(target, { ...options, transaction })),
              Effect.timeout("350 millis"), Effect.exit
            )
            if (expected === "success") {
              ok(Exit.isSuccess(exit))
              deepStrictEqual(yield* count, [{ n: total + (stream === merged ? 1 : 0) }])
            } else {
              ok(Exit.isFailure(exit))
              const reason = exit.cause.reasons[0]
              ok(reason?._tag === "Fail")
              const error = reason.error
              if (expected === "timeout") strictEqual(error._tag, "TimeoutError")
              else {
                const cause = error._tag === "BulkBatchError" ? error.cause : error
                const actual = "code" in cause ? cause.code : cause._tag
                ok(Pg.Errors.hasSqlState(cause, expected),
                  `Expected SQLSTATE ${expected}, got ${actual} after ${Date.now() - started} ms ` +
                  `(${transaction}, ${stream === merged ? "merged" : "direct"}, row ${at}, boundary ${boundary})`)
              }
              deepStrictEqual(yield* count, [{ n: transaction === "all" || at === 2 ? 0 : committed }])
              ok(Date.now() - started < 1800, "rollback must not wait for the server timeout")
            }
            deepStrictEqual(yield* sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'"), [])
            yield* sql.unsafe("truncate qb_stream_copy")
          }
        }
      }
    }))

    deepStrictEqual(yield* sql.unsafe("select id from qb_stream_copy"), [{ id: 0 }])
    yield* sql.unsafe("truncate qb_stream_copy")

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
