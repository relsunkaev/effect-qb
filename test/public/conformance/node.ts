import { deepStrictEqual, equal } from "node:assert"
import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "effect-qb"
import { MysqlClient } from "@effect/sql-mysql2"
import { PgClient } from "@effect/sql-pg"
import { SqliteClient } from "@effect/sql-sqlite-node"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import * as SqlClient from "effect/sql/SqlClient"
import { driverConformance } from "effect-qb/testing"
import { exercise } from "./live.js"
import { exercise as ddl } from "./live-ddl.js"
import { exercise as writes } from "./live-write.js"
import { lookup } from "./scenarios.js"

const sqlite = Sq.Executor.make()
await Effect.runPromise(Effect.gen(function*() {
  yield* driverConformance(sqlite, { transaction: Sq.Executor.withNormalizedTransaction }).pipe(
    Effect.provideService(SqlClient.SafeIntegers, true)
  )
  yield* exercise("sqlite", ({ plan }) => ({
    direct: sqlite.execute(plan), prepared: sqlite.prepare(plan).execute
  }), sqlite.prepare(lookup).execute)
  const docs = Table.make("packed_documents", {
    payload: Column.json(Schema.Struct({ count: Schema.NumberFromString, spare: Schema.String }))
  })
  yield* sqlite.execute(Query.createTable(docs))
  yield* sqlite.execute(Query.insert(docs, { payload: { count: 42, spare: "ok" } }))
  const patched = Sq.Json.merge(docs.payload, { spare: null })
  const read = Query.select({
    count: Json.get(patched, Json.key("count")), original: docs.payload
  }).pipe(Query.from(docs))
  const [row] = yield* sqlite.execute(read)
  deepStrictEqual(row, { count: "42", original: { count: 42, spare: "ok" } })
  const accepts = Schema.is(Query.resultSchema(read))
  equal(accepts(row), true)
  equal(accepts({ ...row, count: 42 }), false)
  yield* writes("sqlite", ({ plan }) => ({
    direct: sqlite.execute(plan), prepared: sqlite.prepare(plan).execute
  }))
  yield* ddl("sqlite", ({ plan }) => ({
    direct: sqlite.execute(plan), prepared: sqlite.prepare(plan).execute,
    metadata: Effect.map(sqlite.executeResult(plan), (result) => result.rows)
  }))
}).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
console.log("Packed Node SQLite query conformance passed")

// Only run destructive DDL and write fixtures on the disposable compose servers.
if (process.env.EFFECT_QB_COMPOSE_FIXTURES === "1") {
  const local = {
    host: "127.0.0.1", database: "effect_qb_test", username: "effect_qb", password: Redacted.make("effect_qb")
  }
  const postgres = Pg.Executor.make()
  await Effect.runPromise(Effect.gen(function*() {
    yield* driverConformance(postgres, { affectedRows: true, transaction: Pg.Executor.withNormalizedTransaction })
    yield* exercise("postgres", ({ plan }) => ({
      direct: postgres.execute(plan), prepared: postgres.prepare(plan).execute
    }), postgres.prepare(lookup).execute)
    yield* writes("postgres", ({ plan }) => ({
      direct: postgres.execute(plan), prepared: postgres.prepare(plan).execute
    }))
    yield* ddl("postgres", ({ plan }) => ({
      direct: postgres.execute(plan), prepared: postgres.prepare(plan).execute,
      metadata: Effect.map(postgres.executeResult(plan), (result) => result.rows)
    }))
  }).pipe(Effect.provide(PgClient.layer({ ...local, port: 55432 }))))
  console.log("Packed Node PostgreSQL query conformance passed")

  const mysql = My.Executor.make()
  await Effect.runPromise(Effect.gen(function*() {
    yield* driverConformance(mysql, { affectedRows: true, transaction: My.Executor.withNormalizedTransaction })
    yield* exercise("mysql", ({ plan }) => ({
      direct: mysql.execute(plan), prepared: mysql.prepare(plan).execute
    }), mysql.prepare(lookup).execute)
    yield* writes("mysql", ({ plan }) => ({
      direct: mysql.execute(plan), prepared: mysql.prepare(plan).execute
    }))
    yield* ddl("mysql", ({ plan }) => ({
      direct: mysql.execute(plan), prepared: mysql.prepare(plan).execute,
      metadata: Effect.map(mysql.executeResult(plan), (result) => result.rows)
    }))
  }).pipe(Effect.provide(MysqlClient.layer({
    ...local, port: 53306, poolConfig: { ssl: { rejectUnauthorized: false } }
  }))))
  console.log("Packed Node MySQL query conformance passed")
}
