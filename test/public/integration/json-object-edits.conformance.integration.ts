import { expect, test } from "bun:test"
import { Json, Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import { runMysql, runPostgres } from "./helpers.ts"

const key = Json.key("note")
const path = Json.focus().key("profile").key("note")
const inserted = Json.insert(Json.toJson({}), key, 42)
const edits = {
  inserted,
  retained: Json.insert(Json.toJson({ note: "kept" }), key, 42),
  repeated: Json.insert(inserted, key, false),
  jsonNull: Json.insert(Json.toJson({ note: null }), key, 42),
  nested: Json.insert(Json.toJson({ profile: { note: "kept" } }), path, 42),
  missingParent: Json.insert(Json.toJson({}), path, 42)
}
const expected = {
  inserted: { note: 42 }, retained: { note: "kept" }, repeated: { note: 42 }, jsonNull: { note: null },
  nested: { profile: { note: "kept" } }, missingParent: {}
} as const

test("PostgreSQL JSON and JSONB object insertion changes only absent keys", async () => {
  const query = Query.select({
    ...edits,
    jsonb: Pg.Jsonb.insert(Pg.Jsonb.toJsonb({ note: "kept" }), key, 42)
  })
  const rows = await runPostgres(Pg.Executor.make().execute(query))
  expect(rows).toEqual([{ ...expected, jsonb: { note: "kept" } }])
})

test("PostgreSQL insert bindings leave the caller's source visible", async () => {
  const source = Query.select({
    doc: Json.toJson({ profile: {} }),
    note: Query.literal("foo")
  }).pipe(Query.as("effect_qb_input"))
  const added = Json.insert(source.doc, Json.key("hi"), 1)
  const nested = Json.insert(added, path, source.note)
  const plan = Query.select({ nested }).pipe(Query.from(source))
  const rows = await runPostgres(Pg.Executor.make().execute(plan))
  expect(rows).toEqual([{ nested: { profile: { note: "foo" }, hi: 1 } }])
})

test("MySQL JSON object insertion changes only absent keys", async () => {
  const rows = await runMysql(My.Executor.make().execute(Query.select(edits)))
  expect(rows).toEqual([expected])
})
