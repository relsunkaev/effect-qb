import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type * as SqlClient from "effect/sql/SqlClient"
import { Column, Json, Query, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Sq from "#sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const docs = Table.make("json_text_values", {
  data: Column.json(Schema.Struct({
    count: Schema.Number,
    flag: Schema.Boolean,
    text: Schema.String,
    empty: Schema.NullOr(Schema.String)
  }))
})
const read = Query.select({
  count: docs.data.count.pipe(Json.text),
  flag: docs.data.flag.pipe(Json.text),
  text: docs.data.text.pipe(Json.text),
  empty: docs.data.empty.pipe(Json.text)
}).pipe(Query.from(docs))
const data = { count: 23, flag: true, text: "null", empty: null }
const expected = [{ count: "23", flag: "true", text: "null", empty: null }]

const create = Query.createTable(docs)
const insert = Query.insert(docs, { data })
const drop = Query.dropTable(docs, { ifExists: true })
type Step = typeof create | typeof insert | typeof read | typeof drop

const roundTrip = (execute: (step: Step) => Effect.Effect<readonly unknown[], unknown, SqlClient.SqlClient>) =>
  Effect.acquireUseRelease(
    execute(create),
    () => Effect.gen(function*() {
      yield* execute(insert)
      return yield* execute(read)
    }),
    () => execute(drop).pipe(Effect.orDie)
  )

test("JSON text distinguishes numbers, booleans, the string null and JSON null", async () => {
  expect(await runPostgres(roundTrip(Pg.Executor.make().execute))).toEqual(expected)
  expect(await runMysql(roundTrip(My.Executor.make().execute))).toEqual(expected)
  expect(await Effect.runPromise(roundTrip(Sq.Executor.make().execute).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))).toEqual(expected)
})
