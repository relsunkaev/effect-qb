import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Statement, Table } from "#standard"
import * as My from "#mysql"
import { runMysql } from "./helpers.ts"

test("MySQL JSON witnesses preserve strings in direct and parameterized inserts", async () => {
  const docs = Table.make("mysql_json_scalars", {
    payload: My.Column.custom(Schema.NullOr(Schema.String), My.Datatypes.mysqlDatatypes.json()),
    other: My.Column.custom(Schema.String, My.Datatypes.mysqlDatatypes.json()).pipe(Column.nullable)
  })
  const insert = Statement.make({ payload: docs.payload, other: docs.other }, values => Query.insert(docs, values))
  const result = await runMysql(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const executor = My.Executor.make()
    return yield* sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("create temporary table mysql_json_scalars (id int auto_increment primary key, payload json not null, other json)")
      yield* executor.execute(Query.insert(docs, { payload: "text", other: null }))
      const prepared = executor.prepare(insert)
      yield* prepared.execute({ payload: "42", other: null })
      yield* prepared.execute({ payload: null, other: null })
      const rows = yield* sql.unsafe(`
        select json_type(payload) as kind, if(json_type(payload) = 'STRING', json_unquote(payload), null) as item,
          json_type(other) as optional_kind
        from mysql_json_scalars order by id
      `)
      yield* sql.unsafe("drop temporary table mysql_json_scalars")
      return rows
    }))
  }))
  expect(result).toEqual([
    { kind: "STRING", item: "text", optional_kind: null },
    { kind: "STRING", item: "42", optional_kind: null },
    { kind: "NULL", item: null, optional_kind: null }
  ])
})
