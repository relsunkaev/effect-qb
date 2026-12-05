import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "#standard"
import * as Pg from "#postgres"
import { runPostgres } from "./helpers.ts"

test("postgres types JSON constructor parameters without changing JSON values", async () => {
  const row = await runPostgres(Effect.gen(function*() {
    return yield* Pg.Executor.make().execute(Query.select({
      object: Json.buildObject({ name: "42", count: 7, active: true, empty: null }),
      binaryObject: Pg.Jsonb.buildObject({ name: "42", count: 7 }),
      array: Json.buildArray("42", 7, true, null),
      scalar: Json.toJson("42")
    })).pipe(Pg.Executor.exactlyOne)
  }))
  expect(row).toEqual({
    object: { name: "42", count: 7, active: true, empty: null },
    binaryObject: { name: "42", count: 7 },
    array: ["42", 7, true, null], scalar: "42"
  })
})

test("postgres decodes nullable JSON path predicates", async () => {
  const docs = Table.make("json_predicate_docs", {
    payload: Pg.Column.jsonb(Schema.Struct({ tags: Schema.Array(Schema.String) })).pipe(Column.nullable)
  })
  const executor = Pg.Executor.make()
  const query = Query.select({
    exists: docs.payload.tags.pipe(Pg.Jsonb.pathExists),
    portableExists: Json.pathExists(docs.payload, Json.key("tags")),
    matches: Pg.Json.pathMatch(docs.payload, '$.tags[0] == "sql"'),
    nonBooleanMatch: Pg.Json.pathMatch(docs.payload, "$.tags")
  }).pipe(Query.from(docs))

  const rows = await runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe('create temporary table json_predicate_docs (payload jsonb) on commit drop')
      yield* sql.unsafe("insert into json_predicate_docs values (null), ('{\"tags\":[\"sql\"]}')")
      return yield* executor.execute(query)
    }))
  }))
  expect(rows).toEqual([
    { exists: null, portableExists: null, matches: null, nonBooleanMatch: null },
    { exists: true, portableExists: true, matches: true, nonBooleanMatch: null }
  ])
})
