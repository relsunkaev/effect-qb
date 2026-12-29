import * as assert from "node:assert/strict"
import { createRequire } from "node:module"
import { PgClient } from "@effect/sql-pg"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import { Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { ingest, merge, readings, report } from "./bulk-report.js"

await Effect.runPromise(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("create temporary table sensor_readings (id int primary key, payload jsonb not null) on commit drop")
  const reading = (id: number, value: number) => ({ id, payload: { value } })
  const failed = Stream.make(reading(1, 1), reading(2, 2)).pipe(Stream.concat(Stream.fail("source failed")))
  const failure = yield* ingest(failed).pipe(Effect.flip)
  assert.equal(failure, "source failed")
  // A successful retry proves the previous batch rolled back. The final
  // partial batch must finish normally on each supported Effect version.
  yield* ingest(Stream.make(reading(1, 10), reading(2, 20), reading(3, 30)))
  const rows = yield* merge([reading(2, 21), reading(4, 40)])
  assert.deepEqual([...rows].sort((a, b) => a.id - b.id), [reading(2, 21), reading(4, 40)])
  const result = yield* Pg.Executor.make().prepare(report).execute
  assert.deepEqual(result, [{
    ids: [4, 3, 2, 1], stored: [{ value: "40" }, { value: "30" }, { value: "21" }], median: 2.5
  }])

  // The next cursor page must still be readable after a nested sink closes.
  yield* sql.unsafe("insert into sensor_readings select id, jsonb_build_object('value', id::text) from generate_series(5, 515) id")
  const source = Query.select({ id: readings.id }).pipe(Query.from(readings), Query.orderBy(readings.id))
  const copy = Pg.Executor.make().stream(source).pipe(
    Stream.buffer({ capacity: 3 }),
    Stream.tap(({ id }) => id === 1 ? ingest(Stream.make(reading(1000, 1))) : Effect.void),
    Stream.filter(({ id }) => id > 512),
    Stream.map(({ id }) => reading(id + 1000, id))
  )
  yield* ingest(copy).pipe(Effect.timeout("10 seconds"))
  assert.deepEqual(yield* sql.unsafe("select id from sensor_readings where id >= 1000 order by id"), [
    { id: 1000 }, { id: 1513 }, { id: 1514 }, { id: 1515 }
  ])
  assert.deepEqual(yield* sql.unsafe("select name from pg_cursors where name like 'effect_qb_%'"), [])

  const bare = yield* Stream.make(reading(4000, 1)).pipe(
    Stream.mapEffect(row => Pg.Bulk.insert(readings, [reading(4001, 2)]).pipe(Effect.as(row)), { concurrency: 2 }),
    Stream.run(Pg.Bulk.insertSink(readings)), Effect.timeout("5 seconds"), Effect.result)
  const legacy = createRequire(import.meta.url)("effect/package.json").version === "4.0.0"
  if (legacy) {
    assert.equal(bare._tag, "Failure")
    assert.equal(bare.failure._tag, "@postgres/unknown/driver")
    assert.match(bare.failure.message, /Pg.Bulk.insertStream/)
  } else assert.equal(bare._tag, "Success")
  assert.deepEqual(yield* sql.unsafe("select id from sensor_readings where id >= 4000 order by id"),
    legacy ? [] : [{ id: 4000 }, { id: 4001 }])

  // A producer may have started before the sink. Effect 4.0 can't identify
  // detached producers from the stream scope, so establish ownership first.
  const buffer = Stream.buffer({ capacity: 2 })
  for (const transaction of ["all", "batch"] as const) {
    const write = Pg.Bulk.insertStream(readings, { transaction, batchSize: 1 })
    const id = transaction === "all" ? 2000 : 3000
    const early = Stream.make(id - 2, id - 1).pipe(
      Stream.rechunk(1),
      Stream.mapEffect(key => Pg.Executor.withTransaction(
        Effect.as(key === id - 2 ? Effect.sleep(20) : Effect.never, reading(key, 1))
      ), { concurrency: 2 }),
      Stream.take(1)
    )
    yield* write(early).pipe(Effect.timeout("5 seconds"))
    assert.deepEqual(yield* sql.unsafe("select id from sensor_readings where id between $1 and $2", [id - 2, id - 1]),
      [{ id: id - 2 }])
    const nested = (row: ReturnType<typeof reading>) => Stream.make(reading(row.id + 10, 3)).pipe(
      Stream.mapEffect(inner => Pg.Bulk.insert(readings, [reading(inner.id + 2, 4)]).pipe(Effect.as(inner)),
        { concurrency: 2 }),
      write, Effect.as(row)
    )
    const source = Stream.make(reading(id, 1), reading(id + 1, 2)).pipe(
      buffer,
      Stream.mapEffect(nested, { concurrency: 2 }),
      buffer
    )
    yield* write(source).pipe(Effect.timeout("5 seconds"))
    assert.deepEqual(yield* sql.unsafe("select id from sensor_readings where id between $1 and $2 order by id", [id, id + 13]),
      [0, 1, 10, 11, 12, 13].map(offset => ({ id: id + offset })))

    // More rows than workers forces the lazy channel to reuse its cached
    // context after the first batch has released its savepoint.
    const db = Pg.Executor.make()
    const reads = Stream.range(id + 40, id + 47).pipe(
      Stream.rechunk(1),
      Stream.mapEffect(key => db.execute(Query.select({ id: Query.literal(key) })).pipe(
        Effect.map(rows => reading(rows[0]!.id, 1))
      ), { concurrency: 3 })
    )
    yield* Stream.unwrap(Effect.succeed(reads)).pipe(write, Effect.timeout("5 seconds"))
    assert.deepEqual(yield* sql.unsafe("select id from sensor_readings where id between $1 and $2 order by id", [id + 40, id + 47]),
      Array.from({ length: 8 }, (_, i) => ({ id: id + 40 + i })))

    // Lazily started workers inherit the first pull's savepoint. Row two
    // starts its own write before the sink has finished writing row one.
    const lazy = Stream.make(reading(id + 20, 1), reading(id + 21, 2)).pipe(
      Stream.rechunk(1),
      Stream.mapEffect(row => Pg.Executor.withTransaction(Effect.gen(function*() {
        if (row.id === id + 21) yield* Effect.sleep("35 millis")
        yield* sql.unsafe("insert into sensor_readings values ($1, jsonb_build_object('value', '3'))", [row.id + 10])
        return row
      })), { concurrency: 2 }),
      buffer
    )
    yield* Stream.unwrap(Effect.succeed(lazy)).pipe(write, Effect.timeout("5 seconds"))
    assert.deepEqual(yield* sql.unsafe("select id from sensor_readings where id between $1 and $2 order by id", [id + 20, id + 31]),
      [20, 21, 30, 31].map(offset => ({ id: id + offset })))
  }
}).pipe(
  Pg.Executor.withNormalizedTransaction,
  Effect.provide(PgClient.layer({ url: Redacted.make(process.env.EFFECT_DB_SMOKE_POSTGRES_URL!) }))
))
