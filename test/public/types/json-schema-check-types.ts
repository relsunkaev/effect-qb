import * as Schema from "effect/Schema"
import { Check, Column, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Mysql from "effect-qb/mysql"
import * as Sqlite from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const codec = Schema.Struct({ quantity: Schema.NumberFromString }).pipe(
  Schema.encodeKeys({ quantity: "stored_quantity" })
)
type Payload = { readonly quantity: number }

const docs = Table.make("checked_docs", {
  payload: Column.json(codec).pipe(Pg.Column.checkJsonSchema()),
  maybePayload: Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema(), Column.nullable),
  title: Column.text()
})

type Insert = Expect<Equal<Table.InsertOf<typeof docs>["payload"], Payload>>
type Update = Expect<Equal<Table.UpdateOf<typeof docs>["payload"], Payload | undefined>>
type NullableInsert = Expect<Equal<Table.InsertOf<typeof docs>["maybePayload"], Payload | null | undefined>>
type NullableUpdate = Expect<Equal<Table.UpdateOf<typeof docs>["maybePayload"], Payload | null | undefined>>

const storedQuantity = docs.payload.stored_quantity
type StoredQuantity = Expect<Equal<Scalar.RuntimeOf<typeof storedQuantity>, string>>

const portableJson = Table.make("checked_portable_json", {
  payload: Column.json(codec).pipe(Pg.Column.checkJsonSchema(), Column.nullable)
})
const ddl = Query.createTable(portableJson)
Pg.Renderer.make().render(ddl)
// @ts-expect-error the inline check makes even a portable json column PostgreSQL-specific
Mysql.Renderer.make().render(ddl)
// @ts-expect-error the inline check makes even a portable json column PostgreSQL-specific
Sqlite.Renderer.make().render(ddl)

docs.pipe(Check.make("valid_payload", (table) => {
  type PayloadColumn = Expect<Equal<typeof table.payload, typeof docs.payload>>
  return Pg.Json.matchesSchema(table.payload, true)
}))
docs.pipe(Check.make("wrong_json_storage", (table) =>
  // @ts-expect-error a jsonb predicate requires a jsonb column from the table
  Pg.Jsonb.matchesSchema(table.payload, true)))
docs.pipe(Check.make("wrong_column_type", (table) =>
  // @ts-expect-error a text column cannot be validated by pg_jsonschema
  Pg.Json.matchesSchema(table.title, true)))
docs.pipe(Check.make("missing_column", (table) =>
  // @ts-expect-error the check callback knows the declared columns
  Pg.Json.matchesSchema(table.missingPayload, true)))

const detachedCheck = Check.make("valid_detached_payload", (table: typeof docs) =>
  Pg.Jsonb.matchesSchema(table.maybePayload, true)).pipe(Pg.Check.noInherit)
docs.pipe(detachedCheck)

const valid = Pg.Json.matchesSchema(docs.payload, true)
const maybeValid = Pg.Jsonb.matchesSchema(docs.maybePayload, true)
const results = Query.select({ valid, maybeValid }).pipe(Query.from(docs))
type ValidResult = Expect<Equal<Query.ResultRow<typeof results>["valid"], boolean>>
type NullableValidResult = Expect<Equal<Query.ResultRow<typeof results>["maybeValid"], boolean | null>>
// @ts-expect-error the predicate retains the dependency on its source table
Pg.Renderer.make().render(Query.select({ valid }))
