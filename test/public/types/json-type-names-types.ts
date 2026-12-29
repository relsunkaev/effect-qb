import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const docs = Table.make("json_types", {
  payload: Column.json(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]))
})
const portable = Query.select({ kind: Json.typeOf(docs.payload) }).pipe(Query.from(docs))
const mysql = Query.select({ kind: My.Json.typeOf(docs.payload) }).pipe(Query.from(docs))
const sqlite = Query.select({ kind: Sq.Json.typeOf(docs.payload) }).pipe(Query.from(docs))
type Kind<Q extends typeof portable | typeof mysql | typeof sqlite> = Query.ResultRow<Q>["kind"]
const common: Kind<typeof portable>[] = ["string", "number", "boolean", "null"]
const mysqlKinds: Kind<typeof mysql>[] = ["STRING", "INTEGER", "DOUBLE", "DECIMAL", "BOOLEAN", "NULL"]
const sqliteKinds: Kind<typeof sqlite>[] = ["text", "integer", "real", "true", "false", "null"]
// @ts-expect-error portable names do not depend on the rendering engine
common.push("INTEGER")
// @ts-expect-error MySQL returns uppercase native names
mysqlKinds.push("number")
// @ts-expect-error SQLite reports the JSON boolean value
sqliteKinds.push("BOOLEAN")
