import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import { Json, Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const values = Json.toJson(["a", "b"] as const)
const scalar = Json.toJson("text")
const portable = {
  scalarLength: Json.length(scalar),
  nullLength: Json.length(Json.toJson(null)),
  arrayLength: Json.length(values),
  objectLength: Json.length(Json.toJson({ a: 1 })),
  last: Json.get(values, Json.index(-1)),
  lastExists: Json.pathExists(values, Json.index(-1))
}
const expected = {
  scalarLength: null, nullLength: null, arrayLength: 2, objectLength: 1, last: "b", lastExists: true
} as const

const onServers = {
  ...portable,
  before: Json.insert(values, Json.index(-1), "new"),
  after: Json.insert(values, Json.index(-1), "new", { insertAfter: true }),
  sliceExists: Json.pathExists(values, Json.slice(-2, -1))
}
const expectedOnServers = {
  ...expected, before: ["a", "new", "b"], after: ["a", "b", "new"], sliceExists: true
} as const

test("PostgreSQL preserves last-relative JSON positions in SQL/JSON paths and native operators", async () => {
  const rows = await runPostgres(Pg.Executor.make().execute(Query.select(onServers)))
  expect(rows).toEqual([expectedOnServers])
})

test("MySQL distinguishes portable and native length and inserts after the last element", async () => {
  const plan = Query.select({
    ...onServers,
    native: My.Json.length(scalar),
    nativeNull: My.Json.length(Json.get(Json.toJson({ note: null }), Json.key("note"))),
    sqlNull: My.Json.length(Json.toJson(null))
  })
  const rows = await runMysql(My.Executor.make().execute(plan))
  expect(rows).toEqual([{ ...expectedOnServers, native: 1, nativeNull: 1, sqlNull: null }])
})

test("MySQL groups native and portable length independently", async () => {
  const source = Query.select({ doc: scalar }).pipe(Query.as("docs"))
  const portableLength = Json.length(source.doc)
  const nativeLength = My.Json.length(source.doc)
  const plan = Query.select({ portableLength, nativeLength }).pipe(
    Query.from(source), Query.groupBy(portableLength, nativeLength)
  )
  const rows = await runMysql(My.Executor.make().execute(plan))
  expect(rows).toEqual([{ portableLength: null, nativeLength: 1 }])
})

test("SQLite uses portable JSON length and last-relative array paths", async () => {
  const rows = await Effect.runPromise(Sq.Executor.make().execute(Query.select(portable)).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(rows).toEqual([expected])
})
