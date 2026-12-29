import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Table } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import { runMysql } from "./helpers.ts"

test("MySQL scalar subqueries read incoming values even with a local column of the same name", async () => {
  const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
  const target = Table.make("mysql_nested_action", fields)
  const other = Table.make("mysql_local_source", fields)
  const incoming = Query.excluded(target.amount)
  const inner = Query.select({ amount: incoming })
  const direct = Query.coalesce(Query.scalar(inner), 0)
  const local = Query.coalesce(Query.scalar(inner.pipe(Query.from(other))), 0)
  const rows = await runMysql(Mysql.Executor.withTransaction(Effect.gen(function*() {
    const db = Mysql.Executor.make()
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table mysql_nested_action(id int primary key, amount int)")
    yield* sql.unsafe("create temporary table mysql_local_source(id int primary key, amount int)")
    yield* db.execute(Query.insert(target, { id: 1, amount: 1 }))
    yield* db.execute(Query.insert(other, { id: 1, amount: 99 }))
    const read = Query.select({ amount: target.amount }).pipe(Query.from(target))
    yield* db.execute(Query.upsert(target, { id: 1, amount: 8 }, "id", { amount: direct }))
    const first = yield* db.execute(read)
    yield* db.execute(Query.upsert(target, { id: 1, amount: 9 }, "id", { amount: local }))
    return { first, second: yield* db.execute(read) }
  })))
  expect(rows).toEqual({ first: [{ amount: 8 }], second: [{ amount: 9 }] })

  const shadow = Table.alias(other, "mysql_nested_action")
  const hidden = Query.scalar(inner.pipe(Query.from(shadow)))
  const unsafe = Query.upsert(target, { id: 1, amount: 8 }, "id", { amount: Query.coalesce(hidden, 0) })
  expect(() => Mysql.Renderer.make().render(unsafe)).toThrow(/excluded\(\.\.\.\)/)
})
