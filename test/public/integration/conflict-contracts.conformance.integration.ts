import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Index, Query as Q, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import { runMysql, runPostgres } from "./helpers.ts"

const items = Table.make("qb_conflicts", {
  id: Column.int().pipe(Column.primaryKey),
  sku: Column.text().pipe(Column.nullable),
  quantity: Column.int()
})
const first = { id: 1, sku: "item", quantity: 1 }
const second = { ...first, id: 2, quantity: 2 }
const select = Q.select({ id: items.id, quantity: items.quantity }).pipe(Q.from(items))

test("a non-primary unique key can trigger a MySQL update or be ignored", () =>
  runMysql(My.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = My.Executor.make()
    yield* sql.unsafe("create temporary table qb_conflicts(id int primary key, sku varchar(30) unique, quantity int)")
    yield* db.execute(Q.insert(items, first))
    yield* db.execute(Q.insert(items, second).pipe(My.Query.insertIgnore))
    expect(yield* db.execute(select)).toEqual([{ id: 1, quantity: 1 }])
    yield* db.execute(Q.insert(items, second).pipe(My.Query.onDuplicateKeyUpdate({ quantity: Q.excluded(items.quantity) })))
    expect(yield* db.execute(select)).toEqual([{ id: 1, quantity: 2 }])
  }))))

test("PostgreSQL reuses the declared partial index and named constraint", () =>
  runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Pg.Executor.make()
    const stock = items.pipe(
      Unique.make((t: typeof items) => t.quantity).pipe(Unique.named("known_quantity")),
      Index.make((t: typeof items) => t.sku).pipe(
        Pg.Index.uniqueIndex, Index.named("positive_quantity"), Pg.Index.where(Q.gt(items.quantity, 0))
      )
    )
    yield* sql.unsafe(`create temporary table qb_conflicts(
      id int primary key, sku text, quantity int constraint known_quantity unique
    ) on commit drop`)
    yield* sql.unsafe("create unique index positive_quantity on qb_conflicts(sku) where quantity > 0")
    yield* db.execute(Q.insert(stock, first))
    yield* db.execute(Q.insert(stock, second).pipe(Pg.Query.onConflict(Pg.Query.conflictIndex(stock, "positive_quantity"), {
      update: { quantity: Q.excluded(stock.quantity) }
    })))
    yield* db.execute(Q.insert(stock, { ...second, sku: "different" }).pipe(
      Pg.Query.onConflict(Pg.Query.conflictConstraint(stock, "known_quantity"))
    ))
    expect(yield* db.execute(select)).toEqual([{ id: 1, quantity: 2 }])
  }).pipe(Pg.Executor.withNormalizedTransaction)))

test("PostgreSQL checks duplicate keys after parameter splits and before each updating statement", () =>
  runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`create temporary table qb_conflicts(
      id int primary key, sku text unique, quantity int
    ) on commit drop`)
    const bySku = items.pipe(Unique.make((t: typeof items) => t.sku))
    const options = { target: "sku", update: { quantity: 3 }, checkDuplicateKeys: true } as const
    const rows = [first, second]
    const failure = yield* Effect.flip(Pg.Bulk.upsert(bySku, rows, options))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 1 })
    expect(yield* sql.unsafe("select id from qb_conflicts")).toEqual([])
    // The extra update parameter splits this pair into two valid statements.
    yield* Pg.Bulk.upsert(bySku, rows, { ...options, maxParameters: 6 })
    expect(yield* sql.unsafe("select id, quantity from qb_conflicts")).toEqual([{ id: 1, quantity: 3 }])
    yield* Pg.Bulk.upsert(bySku, rows, { target: "sku", checkDuplicateKeys: true })
    const missing = [2, 3].map(id => ({ id, sku: null, quantity: 0 }))
    yield* Pg.Bulk.upsert(bySku, missing, options)
    expect(yield* sql.unsafe("select id from qb_conflicts where sku is null order by id")).toEqual([{ id: 2 }, { id: 3 }])
    yield* sql.unsafe("delete from qb_conflicts where sku is null")
    yield* sql.unsafe("alter table qb_conflicts add unique nulls not distinct (sku)")
    const strict = items.pipe(Unique.make((t: typeof items) => t.sku).pipe(Pg.Unique.nullsNotDistinct))
    const nulls = yield* Effect.flip(Pg.Bulk.upsert(strict, missing, options))
    expect(nulls).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 1 })
  }).pipe(Pg.Executor.withNormalizedTransaction)))
