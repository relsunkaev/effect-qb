import { expect, test } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"
import { target } from "./postgres-bulk-stream-probe.ts"

test("atomic bulk inserts consume executor streams without waiting for their own connection", () =>
  withPostgresLock(async () => {
    const child = Bun.spawn([process.execPath, import.meta.dir + "/postgres-bulk-stream-probe.ts"], {
      stdout: "inherit", stderr: "inherit"
    })
    const watchdog = setTimeout(() => child.kill(), 15_000)
    try {
      expect(await child.exited).toBe(0)
    } finally {
      clearTimeout(watchdog)
    }
  }), 20_000)

test("take rolls back a discarded producer before the sink writes or releases its savepoint", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    for (const transaction of ["all", "batch"] as const) {
      for (const batchSize of [1, 10]) {
        for (const fail of [false, true]) {
          const started = yield* Deferred.make<void>()
          // Force an actual database write in the discarded worker before
          // any row is delivered. The next two rows are already queued.
          const source = Stream.make(1, 2, 3, 4).pipe(
            Stream.rechunk(1),
            Stream.mapEffect((id: number) => id < 4
              ? Effect.as(Deferred.await(started), { id })
              : Pg.Executor.withTransaction(Effect.gen(function*() {
                yield* sql.unsafe("insert into qb_stream_copy values (42)")
                yield* Deferred.succeed(started, undefined)
                return yield* Effect.never
              })), { concurrency: 4 }),
            Stream.take(3)
          )
          const result = yield* (fail ? source.pipe(Stream.concat(Stream.fail("stop"))) : source).pipe(
            Pg.Bulk.insertStream(target, { batchSize, transaction }), Effect.timeout(1500), Effect.result
          )
          if (fail) expect(result).toMatchObject({ _tag: "Failure", failure: "stop" })
          else expect(result._tag).toBe("Success")
          const committed = !fail || transaction === "batch" && batchSize === 1
          expect(yield* sql.unsafe("select id from qb_stream_copy order by id"))
            .toEqual(committed ? [{ id: 1 }, { id: 2 }, { id: 3 }] : [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }
      }
    }
  }))))

test("a sink that opens its own transaction also controls lazy producer savepoints", () =>
  runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key)")
    for (const batchSize of [1, 10]) {
      for (const take of [1, 2]) {
        const started = yield* Deferred.make<void>()
        const rows = Stream.make(1, 2).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((id: number) => id === 1
            ? Effect.as(Deferred.await(started), { id })
            : Pg.Executor.withTransaction(Effect.gen(function*() {
              yield* sql.unsafe("insert into qb_stream_copy values (-2)")
              yield* Deferred.succeed(started, undefined)
              yield* Effect.sleep(50)
              return { id }
            })), { concurrency: 2 }),
          Stream.take(take)
        )
        yield* Stream.unwrap(Effect.succeed(rows)).pipe(
          Pg.Bulk.insertStream(target, { batchSize }), Effect.timeout(1500)
        )
        expect(yield* sql.unsafe("select id from qb_stream_copy order by id"))
          .toEqual(take === 1 ? [{ id: 1 }] : [{ id: -2 }, { id: 1 }, { id: 2 }])
        yield* sql.unsafe("truncate qb_stream_copy")
      }
    }
  })))

test("getter and non-enumerable values survive bulk writes while omitted fields use defaults", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key, label text default 'default') on commit drop")
    yield* Pg.Bulk.insert(target, [{ id: 1, label: "old" }])
    let reads = 0
    class Input {
      id = 1
      get label() {
        reads++
        return "new"
      }
    }
    const hidden = Object.defineProperty({ id: 2 }, "label", { value: "hidden" })
    const rows = yield* Pg.Bulk.upsert(target, [new Input(), hidden, { id: 3 }], {
      target: "id", update: { label: Query.excluded(target.label) }, returning: { id: target.id, label: target.label }
    })
    expect(rows).toEqual([{ id: 1, label: "new" }, { id: 2, label: "hidden" }, { id: 3, label: "default" }])
    expect(reads).toBe(1)

    const proxy = new Proxy({ id: 1, label: "proxy" }, { ownKeys: () => ["id"] })
    expect(yield* Pg.Bulk.upsert(target, [proxy], {
      target: "id", update: { label: Query.excluded(target.label) }, returning: { label: target.label }
    })).toEqual([{ label: "proxy" }])

    let calls = 0
    class Patch { declare label: string }
    const update = new Proxy(new Patch(), {
      get(record, key, receiver) {
        if (key !== "label") return Reflect.get(record, key, receiver)
        calls++
        return "updated"
      }
    })
    expect("label" in update).toBe(false)
    expect(yield* Pg.Bulk.upsert(target, [{ id: 1 }], {
      target: "id", update, returning: { label: target.label }
    })).toEqual([{ label: "updated" }])
    expect(calls).toBe(1)

    const broken = { id: 5, get label(): string { throw new Error("broken accessor") } }
    const failure = yield* Effect.flip(Pg.Bulk.insert(target, [{ id: 4 }, broken]))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 1 })
  }))))

test("split upserts snapshot conflict and returning getters once per execution", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key, label text default 'default') on commit drop")
    const rows = [{ id: 1 }, { id: 2 }]
    yield* Pg.Bulk.insert(target, rows)
    let limit = 3
    const reads = { limit: 0, target: 0, update: 0, patch: 0, returning: 0, field: 0 }
    class Patch { get label() { return String(++reads.patch) } }
    const write = Pg.Bulk.upsert(target, rows, {
      get maxParameters() { reads.limit++; return limit },
      get target() { reads.target++; return "id" as const },
      get update() { reads.update++; return new Patch() },
      get returning() {
        reads.returning++
        return { id: target.id, item: { get label() { reads.field++; return target.label } } }
      }
    })
    expect(Object.values(reads)).toEqual([0, 0, 0, 0, 0, 0])
    for (const execution of [1, 2]) {
      // The update takes one parameter. Only the second execution must split.
      limit = execution === 1 ? 3 : 2
      const written = yield* write
      expect(written).toEqual(rows.map(({ id }) => ({ id, item: { label: String(execution) } })))
      expect(Object.values(reads)).toEqual(Array(6).fill(execution))
      expect(yield* sql.unsafe("select label from qb_stream_copy order by id")).toEqual(
        rows.map(() => ({ label: String(execution) }))
      )
    }
    const cause = new Error("unreadable patch")
    const failure = yield* Effect.flip(Pg.Bulk.upsert(target, rows, {
      target: "id", update: { get label(): string { throw cause } }
    }))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", cause })
    const projection = yield* Effect.flip(Pg.Bulk.insert(target, [{ id: 3 }], {
      get returning(): { id: typeof target.id } { throw cause }
    }))
    expect(projection).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", cause })
    expect(yield* sql.unsafe("select id from qb_stream_copy order by id")).toEqual(rows)
  }))))

test("prototype-named columns distinguish an inherited getter from an omitted value", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const named = Table.make("qb_stream_named", {
      id: Column.int().pipe(Column.primaryKey),
      valueOf: Column.text().pipe(Column.default(Query.literal("default")))
    })
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`create temporary table qb_stream_named (id int primary key, "valueOf" text default 'default') on commit drop`)
    yield* Pg.Bulk.insert(named, [{ id: 1, valueOf: "old" }])
    let reads = 0
    class Base {
      get valueOf() {
        reads++
        return "inherited"
      }
    }
    class Row extends Base { id = 1 }
    yield* Pg.Bulk.upsert(named, [new Row()], { target: "id", update: { valueOf: Query.excluded(named.valueOf) } })
    yield* Pg.Bulk.insert(named, [{ id: 2, valueOf: "own" }])
    class Omitted {
      id = 3
      declare valueOf?: string
    }
    yield* Pg.Bulk.insert(named, [new Omitted()])
    expect(reads).toBe(1)
    expect(yield* sql.unsafe("select * from qb_stream_named order by id")).toEqual([
      { id: 1, valueOf: "inherited" }, { id: 2, valueOf: "own" }, { id: 3, valueOf: "default" }
    ])
    const update = Object.defineProperty({ valueOf: "hidden" }, "valueOf", { enumerable: false })
    yield* Pg.Bulk.upsert(named, [{ id: 1, valueOf: "unused" }], { target: "id", update })
    expect(yield* sql.unsafe("select * from qb_stream_named where id = 1")).toEqual([{ id: 1, valueOf: "hidden" }])
    yield* Pg.Executor.make().execute(Query.update(named, update).pipe(Query.where(Query.eq(named.id, 2))))
    expect(yield* sql.unsafe("select * from qb_stream_named where id = 2")).toEqual([{ id: 2, valueOf: "hidden" }])
  }))))

test("a class constructor does not supply a defaulted column of the same name", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const relation = Table.make("qb_constructor", {
      id: Column.int().pipe(Column.primaryKey),
      constructor: Column.text().pipe(Column.default(Query.literal("default")))
    })
    class Omitted {
      id = 1
      declare ["constructor"]?: string
    }
    yield* sql.unsafe("create temporary table qb_constructor (id int primary key, constructor text default 'default') on commit drop")
    yield* Pg.Bulk.insert(relation, [new Omitted(), { id: 2, constructor: "explicit" }])
    expect(yield* sql.unsafe("select id, constructor as label from qb_constructor order by id")).toEqual([
      { id: 1, label: "default" }, { id: 2, label: "explicit" }
    ])
  }))))

test("lazy concurrent executor reads and writes span batch savepoints", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    const db = Pg.Executor.make()
    const ids = Stream.range(1, 8).pipe(Stream.rechunk(1))
    const reads = ids.pipe(Stream.mapEffect(id => {
      const select = Query.select({ id: Query.literal(id) })
      return id % 2 === 0
        ? Effect.map(db.executeResult(select), result => result.rows[0]!)
        : Effect.map(db.execute(select), rows => rows[0]!)
    }, { concurrency: 3 }))
    const writes = ids.pipe(Stream.flatMap(id => Stream.fromEffect(
      Pg.Bulk.insert(target, [{ id: -id }]).pipe(Effect.as({ id }))
    ), { concurrency: 3 }))
    const options = { batchSize: 1, transaction: "batch" } as const
    const positive = Array.from({ length: 8 }, (_, i) => ({ id: i + 1 }))
    const negative = Array.from({ length: 8 }, (_, i) => ({ id: i - 8 }))
    const verify = <E>(input: Stream.Stream<{ readonly id: number }, E, SqlClient.SqlClient>, expected: typeof positive) =>
      Effect.gen(function*() {
        for (const bare of [false, true]) {
          // The channel and its concurrent workers are first created during
          // the first pull. They must outlive that batch's savepoint.
          const source = Stream.unwrap(Effect.succeed(input))
          const consume = bare
            ? Stream.run(source, Pg.Bulk.insertSink(target, options))
            : source.pipe(Pg.Bulk.insertStream(target, options))
          yield* consume.pipe(Effect.timeout(1500))
          expect(yield* sql.unsafe("select id from qb_stream_copy order by id"))
            .toEqual(expected)
          yield* sql.unsafe("truncate qb_stream_copy")
        }
      })
    yield* verify(reads, positive)
    yield* verify(writes, [...negative, ...positive])
  }))))

test("take can interrupt an executor query without aborting the retained batch", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    yield* sql.unsafe("create temporary view slow_query as select (pg_sleep(0.2) is null)::int as id")
    const slow = Table.make("slow_query", { id: Column.int() })
    const db = Pg.Executor.make()
    for (const transaction of ["batch", "all"] as const) {
      const started = yield* Deferred.make<void>()
      const rows = Stream.make(1, 2).pipe(
        Stream.rechunk(1),
        Stream.mapEffect(id => Effect.gen(function*() {
          if (id === 1) {
            yield* Deferred.await(started)
            yield* Effect.sleep(40)
            return { id }
          }
          yield* Deferred.succeed(started, undefined)
          const result = yield* db.execute(Query.select({ id: slow.id }).pipe(Query.from(slow)))
          return result[0]!
        }), { concurrency: 2 }),
        Stream.take(1)
      )
      yield* Stream.unwrap(Effect.succeed(rows)).pipe(
        Pg.Bulk.insertStream(target, { transaction, batchSize: 1 }), Effect.timeout(1500)
      )
      expect(yield* sql.unsafe("select id from qb_stream_copy")).toEqual([{ id: 1 }])
      yield* sql.unsafe("truncate qb_stream_copy")
    }
  }))))

test("an eager producer's discarded INSERT cannot leak through a bare sink", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    yield* sql.unsafe("create temporary view slow_input as select (pg_sleep(0.2) is null)::int as id")
    const slow = Table.make("slow_input", { id: Column.int() })
    const db = Pg.Executor.make()
    const insert = Query.insert(target).pipe(
      Query.from(Query.select({ id: slow.id }).pipe(Query.from(slow))),
      Query.returning({ id: target.id })
    )
    for (const transaction of ["batch", "all"] as const) {
      for (const worker of ["direct", "timeout", "parallel", "transaction"] as const) {
        for (const bare of [true, false]) {
          const started = yield* Deferred.make<void>()
          const action = Effect.gen(function*() {
            // Let the sink enter its savepoint while the eager worker starts.
            yield* Effect.sleep(30)
            yield* Deferred.succeed(started, undefined)
            return (yield* db.executeResult(insert)).rows[0]!
          })
          const rows = Stream.make(1, 2).pipe(
            Stream.rechunk(1),
            Stream.mapEffect(id => Effect.gen(function*() {
              if (id === 1) {
                yield* Deferred.await(started)
                yield* Effect.sleep(40)
                return { id }
              }
              if (worker === "transaction") return yield* Pg.Executor.withTransaction(action).pipe(Effect.timeout(1000))
              if (worker === "direct") return yield* action
              if (worker === "timeout") return yield* action.pipe(Effect.timeout(1000))
              return (yield* Effect.all([action, Effect.sleep(15)], { concurrency: 2 }))[0]
            }), { concurrency: 2 }),
            Stream.take(1)
          )
          const options = { transaction, batchSize: 1 }
          const consume = bare
            ? Stream.run(rows, Pg.Bulk.insertSink(target, options))
            : rows.pipe(Pg.Bulk.insertStream(target, options))
          const result = yield* consume.pipe(Effect.timeout(1500), Effect.result)
          if (result._tag === "Failure") {
            // Only a detached child started before a bare sink may lack an owner.
            expect(bare && worker !== "direct").toBe(true)
            expect(result.failure).toMatchObject({
              _tag: worker === "transaction" ? "SqlError" : "@postgres/unknown/driver",
              message: expect.stringContaining("insertStream")
            })
          }
          expect(yield* sql.unsafe("select id from qb_stream_copy"))
            .toEqual(result._tag === "Success" ? [{ id: 1 }] : [])
          yield* sql.unsafe("truncate qb_stream_copy")
        }
      }
    }
  }))))

test("a waiting sink does not claim a sibling's existing transaction", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    const db = Pg.Executor.make()
    for (const transaction of ["batch", "all"] as const) {
      for (const bare of [false, true]) {
        const started = yield* Deferred.make<void>()
        const reader = Pg.Executor.withTransaction(Effect.gen(function*() {
          yield* Deferred.succeed(started, undefined)
          // Give the buffered sink time to register while this savepoint holds the permit.
          yield* Effect.sleep(50)
          return yield* db.execute(Query.select({ id: Query.literal(10) }))
        }))
        const rows = Stream.make({ id: 1 }).pipe(Stream.buffer({ capacity: 2 }))
        const options = { transaction, batchSize: 1 }
        const consume = bare
          ? Stream.run(rows, Pg.Bulk.insertSink(target, options))
          : rows.pipe(Pg.Bulk.insertStream(target, options))
        const [read] = yield* Effect.all([reader, Effect.andThen(Deferred.await(started), consume)],
          { concurrency: 2 }).pipe(Effect.timeout(1500))
        expect(read).toEqual([{ id: 10 }])
        expect(yield* sql.unsafe("select id from qb_stream_copy")).toEqual([{ id: 1 }])
        yield* sql.unsafe("truncate qb_stream_copy")
      }
    }
  }))))

test("a failed stream cannot roll back a successful sibling INSERT", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    const db = Pg.Executor.make()
    const insert = Query.insert(target, { id: 99 }).pipe(Query.returning({ id: target.id }))
    for (const transaction of ["batch", "all"] as const) {
      for (const buffered of [false, true]) {
        const started = yield* Deferred.make<void>()
        const fail = Effect.gen(function*() {
          yield* Deferred.succeed(started, undefined)
          yield* Effect.sleep(60)
          return yield* Effect.fail("source failed")
        })
        const source = buffered
          ? Stream.make(1).pipe(Stream.buffer({ capacity: 1 }), Stream.mapEffect(() => fail))
          : Stream.fromEffect(fail)
        const sink = source.pipe(Pg.Bulk.insertStream(target, { transaction, batchSize: 1 }))
        const sibling = Effect.andThen(Deferred.await(started), db.execute(insert))
        const [failure, result] = yield* Effect.all([Effect.flip(sink), sibling],
          { concurrency: 2 }).pipe(Effect.timeout(1500))
        expect(failure).toBe("source failed")
        expect(result).toEqual([{ id: 99 }])
        expect(yield* sql.unsafe("select id from qb_stream_copy")).toEqual(result)
        yield* sql.unsafe("truncate qb_stream_copy")
      }
    }
  }))))

test("a producer transaction protects its own writes from a failed inner stream", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key) on commit drop")
    const db = Pg.Executor.make()
    const insert = Query.insert(target, { id: 99 }).pipe(Query.returning({ id: target.id }))
    for (const transaction of ["batch", "all"] as const) {
      for (const sameFiber of [true, false]) {
        const started = yield* Deferred.make<void>()
        const fail = Stream.fromEffect(Effect.gen(function*() {
          yield* Deferred.succeed(started, undefined)
          yield* Effect.sleep(50)
          return yield* Effect.fail("inner failure")
        })).pipe(Pg.Bulk.insertStream(target, { transaction }), Effect.flip)
        const write = Effect.andThen(Deferred.await(started), db.execute(insert))
        const producer = Pg.Executor.withTransaction(Effect.gen(function*() {
          if (sameFiber) {
            const inner = yield* Effect.forkChild(fail)
            expect(yield* write).toEqual([{ id: 99 }])
            expect(yield* Fiber.join(inner)).toBe("inner failure")
          } else {
            const [failure, result] = yield* Effect.all([fail, write], { concurrency: 2 })
            expect(failure).toBe("inner failure")
            expect(result).toEqual([{ id: 99 }])
          }
          return { id: 1 }
        }))
        yield* Stream.fromEffect(producer).pipe(Pg.Bulk.insertStream(target), Effect.timeout(1500))
        expect(yield* sql.unsafe("select id from qb_stream_copy order by id")).toEqual([{ id: 1 }, { id: 99 }])
        yield* sql.unsafe("truncate qb_stream_copy")
      }
    }
  }))))
