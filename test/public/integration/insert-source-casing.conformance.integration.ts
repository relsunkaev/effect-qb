import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Casing, Column, Query, Table } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const target = Casing.make("snake_case").table("QbCasedOrders", {
  orderId: Column.int().pipe(Column.primaryKey), totalAmount: Column.int()
})
const archive = Table.make("QbSourceArchive", { sourceAmount: Column.int() })
const lookup = Query.select({ amount: archive.sourceAmount }).pipe(Query.from(archive))
const totalAmount = Query.coalesce(Query.scalar(lookup), 0)
const update = { totalAmount: Query.excluded(target.totalAmount) }
const row = { orderId: 1, totalAmount }
const writes = [
  Query.upsert(target, row, "orderId", update),
  Query.insert(target).pipe(Query.from(Query.values([row])), Query.onConflict("orderId", { update })),
  // An expression in UNNEST is lowered to VALUES.
  Query.insert(target).pipe(Query.from(Query.unnest({ orderId: [1], totalAmount: [totalAmount] }, "items")),
    Query.onConflict("orderId", { update })),
  Query.upsert(target, { orderId: 1, totalAmount: 0 }, "orderId", { totalAmount })
] as const

const check = (execute: (plan: typeof writes[number]) => Effect.Effect<unknown, unknown, SqlClient.SqlClient>, quote = '"') =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const source = quote + "QbSourceArchive" + quote
    const field = quote + "sourceAmount" + quote
    yield* sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("create temporary table qb_cased_orders(order_id int primary key, total_amount int)")
      yield* sql.unsafe(`create temporary table ${source} (${field} int)`)
      yield* sql.unsafe("create temporary table qb_source_archive(source_amount int)")
      yield* sql.unsafe(`insert into ${source} values (42)`)
      yield* sql.unsafe("insert into qb_source_archive values (999)")
      for (const plan of writes) {
        yield* execute(plan)
        expect(yield* sql.unsafe("select total_amount from qb_cased_orders")).toEqual([{ total_amount: 42 }])
        yield* sql.unsafe("update qb_cased_orders set total_amount = 0")
      }
    }))
  })

test("PostgreSQL keeps target casing out of scalar INSERT inputs", () => {
  const db = Pg.Executor.make()
  return runPostgres(check(plan => db.execute(plan)))
})

test("MySQL keeps target casing out of scalar INSERT inputs", () => {
  const db = Mysql.Executor.make()
  return runMysql(check(plan => db.execute(plan), "`"))
})

test("SQLite keeps target casing out of scalar INSERT inputs", () => {
  const db = Sqlite.Executor.make()
  return Effect.runPromise(check(plan => db.execute(plan)).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})

test("explicit renderer casing still reaches nested INSERT inputs", () => {
  const renderer = Pg.Renderer.make().pipe(Casing.withCasing("snake_case"))
  expect(renderer.render(writes[0]).sql).toContain('select "qb_source_archive"."source_amount"')
})
