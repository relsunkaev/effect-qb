import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { Json, Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const text = Json.toJson("example")
const integer = Json.toJson(1)
const decimal = Json.toJson(0.125)
const bool = Json.toJson(true)
const empty = Json.toJson(Query.literal(null))
const obj = Json.buildObject({ id: 2 })
const list = Json.buildArray(1)
const shared = Query.select({
  text: Json.typeOf(text), integer: Json.typeOf(integer), decimal: Json.typeOf(decimal),
  bool: Json.typeOf(bool), empty: Json.typeOf(empty), obj: Json.typeOf(obj), list: Json.typeOf(list),
  missing: Json.typeOf(Json.toJson(null))
})
const expected = [{
  text: "string", integer: "number", decimal: "number", bool: "boolean",
  empty: "null", obj: "object", list: "array", missing: null
}] as const

test("PostgreSQL distinguishes SQL NULL from a JSON null type name", async () => {
  expect(await runPostgres(Pg.Executor.make().execute(shared))).toEqual(expected)
})

test("MySQL keeps native JSON labels only for its dialect helper", async () => {
  const db = My.Executor.make()
  const native = Query.select({
    text: My.Json.typeOf(text), integer: My.Json.typeOf(integer), decimal: My.Json.typeOf(decimal),
    bool: My.Json.typeOf(bool), empty: My.Json.typeOf(empty), obj: My.Json.typeOf(obj), list: My.Json.typeOf(list)
  })
  expect(await runMysql(db.execute(shared))).toEqual(expected)
  expect(await runMysql(db.execute(native))).toEqual([{
    text: "STRING", integer: "INTEGER", decimal: "DOUBLE", bool: "BOOLEAN",
    empty: "NULL", obj: "OBJECT", list: "ARRAY"
  }])
})

test("SQLite keeps native JSON labels only for its dialect helper", async () => {
  const db = Sq.Executor.make()
  const native = Query.select({
    text: Sq.Json.typeOf(text), integer: Sq.Json.typeOf(integer), decimal: Sq.Json.typeOf(decimal),
    bool: Sq.Json.typeOf(bool), empty: Sq.Json.typeOf(empty), obj: Sq.Json.typeOf(obj), list: Sq.Json.typeOf(list)
  })
  const sqlite = SqliteClient.layer({ filename: ":memory:", disableWAL: true })
  expect(await Effect.runPromise(db.execute(shared).pipe(Effect.provide(sqlite)))).toEqual(expected)
  expect(await Effect.runPromise(db.execute(native).pipe(Effect.provide(sqlite)))).toEqual([{
    text: "text", integer: "integer", decimal: "real", bool: "true",
    empty: "null", obj: "object", list: "array"
  }])
})
