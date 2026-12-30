import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Table } from "effect-qb"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

const events = Table.make("qb_bulk_events", {
  id: Column.int().pipe(Column.primaryKey),
  code: Column.text().pipe(Column.unique),
  label: Column.text().pipe(Column.default(Query.literal("default"))),
  data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})
const item = (id: number) => ({ id, code: "event-" + id, data: { count: id } })

test("bulk upserts decode nested selections and omit skipped rows even across bind limits", () =>
  runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`create temporary table qb_bulk_events (
      id int primary key, code text unique not null, label text not null default 'default', data jsonb not null
    ) on commit drop`)
    const returning = { id: events.id, result: { data: events.data, label: events.label } }
    const inserted = yield* Pg.Bulk.insert(events, [item(1), { ...item(2), label: "two" }], { returning })
    expect(inserted).toEqual([
      { id: 1, result: { data: { count: 1 }, label: "default" } },
      { id: 2, result: { data: { count: 2 }, label: "two" } }
    ])
    const merged = yield* Pg.Bulk.upsert(events, [{ ...item(1), data: { count: 11 } }, item(3)], {
      target: ["code"], update: { data: Query.excluded(events.data), label: "updated" },
      returning, maxParameters: 6
    })
    expect(merged).toEqual([
      { id: 1, result: { data: { count: 11 }, label: "updated" } },
      { id: 3, result: { data: { count: 3 }, label: "default" } }
    ])
    const skipped = yield* Pg.Bulk.upsert(events, [item(1), item(4)], {
      target: "id", returning: { id: events.id, encoded: events.data.count }
    })
    expect(skipped).toEqual([{ id: 4, encoded: "4" }])
    const conflict = yield* Effect.flip(Pg.Bulk.upsert(events, [item(5), { ...item(6), code: "event-1" }], {
      target: "id", update: { label: "no" }, maxParameters: 4
    }))
    expect(Errors.isUniqueViolation(conflict)).toBe(true)
    expect(yield* sql.unsafe("select id from qb_bulk_events where id >= 5")).toEqual([])
  }).pipe(Pg.Executor.withNormalizedTransaction)))

test("streaming inserts honor atomic, per-batch, and enclosing transaction boundaries", () =>
  withPostgresLock(() => runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.createTable(events))
    const read = sql.unsafe("select id from qb_bulk_events order by id")
    const failing = Stream.make(item(1), item(2), item(3)).pipe(Stream.concat(Stream.fail("upstream failure")))
    const chunked = Pg.Bulk.insertSink(events, {
      transaction: "batch", batchSize: 2, maxParameters: 3, checkRowWidth: true
    })
    yield* Effect.gen(function*() {
      const upstream = yield* failing.pipe(Stream.run(Pg.Bulk.insertSink(events, { batchSize: 2 })), Effect.flip)
      expect(upstream).toBe("upstream failure")
      expect(yield* read).toEqual([])
      const outer = yield* Effect.gen(function*() {
        yield* Stream.make(item(1), item(2), item(3)).pipe(Stream.run(chunked))
        expect(yield* read).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
        return yield* Effect.fail("abort outer transaction")
      }).pipe(Pg.Executor.withNormalizedTransaction, Effect.flip)
      expect(outer).toBe("abort outer transaction")
      expect(yield* read).toEqual([])
      const nested = yield* Stream.make(item(1), item(2), item(3), item(1)).pipe(
        Pg.Bulk.validateRows(events), Stream.run(chunked), Pg.Executor.withNormalizedTransaction, Effect.flip
      )
      expect(nested).toMatchObject({ _tag: "BulkBatchError", transaction: "batch", previouslyCommittedBatches: 0 })
      expect(yield* read).toEqual([])
      expect(yield* failing.pipe(Stream.run(chunked), Effect.flip)).toBe("upstream failure")
      expect(yield* read).toEqual([{ id: 1 }, { id: 2 }])
      const duplicate = yield* Stream.make(item(3), item(4), item(5), item(1)).pipe(Stream.run(chunked), Effect.flip)
      if (duplicate._tag !== "BulkBatchError") throw new Error("Expected a failed batch")
      expect(Errors.isUniqueViolation(duplicate.cause)).toBe(true)
      expect(duplicate).toMatchObject({
        batchIndex: 1, rowIndex: 2, rowCount: 2, transaction: "batch", previouslyCommittedBatches: 1
      })
      expect(yield* read).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])
    }).pipe(Effect.ensuring(executor.execute(Query.dropTable(events)).pipe(Effect.orDie)))
  }))))

test("one stream batch and a returning upsert both cross PostgreSQL's bind limit", () =>
  runPostgres(Effect.gen(function*() {
    const snapshot = Table.make("qb_bulk_large", {
      id: Column.int().pipe(Column.primaryKey), amount: Column.int()
    })
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_bulk_large (id int primary key, amount int not null) on commit drop")
    const size = 33_000
    yield* Stream.range(1, size).pipe(
      Stream.map(id => ({ id, amount: 0 })),
      Stream.run(Pg.Bulk.insertSink(snapshot, { batchSize: size }))
    )
    expect(yield* sql.unsafe("select count(*)::int as size from qb_bulk_large")).toEqual([{ size }])
    const updated = yield* Pg.Bulk.upsert(snapshot, Array.from({ length: size }, (_, i) => ({
      id: i + 1, amount: 2 * (i + 1)
    })), {
      target: ["id"], update: { amount: Query.excluded(snapshot.amount) },
      returning: { id: snapshot.id, amount: snapshot.amount }
    })
    expect(updated).toHaveLength(size)
    expect(new Set(updated.map(row => row.id)).size).toBe(size)
    expect(updated.every(row => row.amount === 2 * row.id)).toBe(true)
  }).pipe(Pg.Executor.withNormalizedTransaction)), 30_000)

test("bulk subqueries can refer to the conflict row or bind their own table", () =>
  runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const target = Table.make("qb_bulk_nested", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
    yield* sql.unsafe("create temporary table qb_bulk_nested(id int primary key, amount int) on commit drop")
    yield* Pg.Bulk.insert(target, [{ id: 1, amount: 1 }])
    const proposed = Query.select({ amount: Query.excluded(target.amount) })
    const original = Query.select({ amount: target.amount }).pipe(Query.from(target))
    const rows = yield* Pg.Bulk.upsert(target, [{ id: 1, amount: 2 }], {
      target: "id",
      update: { amount: Query.coalesce(Query.scalar(proposed), 0) },
      returning: { amount: target.amount, before: Query.scalar(original) }
    })
    expect(rows).toEqual([{ amount: 2, before: 1 }])
  }).pipe(Pg.Executor.withNormalizedTransaction)))
