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

const external = Table.make("unrelated_docs", { payload: Column.json(codec) })
// @ts-expect-error a direct CHECK must refer to the table it is applied to
Check.make("other_table", Pg.Json.matchesSchema(external.payload, true))(docs)
// @ts-expect-error callback-based checks cannot capture columns from a different table
Check.make("other_table_callback", (_table: typeof docs) => Pg.Json.matchesSchema(external.payload, true))(docs)
// @ts-expect-error a CHECK must evaluate to a Boolean
Check.make("text_is_not_a_predicate", docs.title)
// @ts-expect-error row CHECK constraints cannot use aggregates
Check.make("aggregate_is_not_row_local", Query.gt(Pg.Function.count(docs.title), 0))

// @ts-expect-error IS NOT NULL preserves the wrapped aggregate
Check.make("null_test_is_not_row_local", Query.isNotNull(Pg.Function.count(docs.title)))

const unrelatedSubquery = Query.select({ value: external.payload }).pipe(Query.from(external))
// @ts-expect-error even a self-contained subquery is invalid inside a CHECK
Check.make("subquery_is_not_row_local", Query.not(Query.exists(unrelatedSubquery)))

// @ts-expect-error piped checks cannot refer to a different table
docs.pipe(Check.make("piped_other_table", Pg.Json.matchesSchema(external.payload, true)))
// @ts-expect-error piped callbacks cannot refer to a different table
docs.pipe(Check.make("piped_other_callback", () => Pg.Json.matchesSchema(external.payload, true)))

// @ts-expect-error a predicate that reads both tables belongs to neither table's CHECK
docs.pipe(Check.make("piped_mixed_sources", Query.and(
  Pg.Json.matchesSchema(docs.payload, true),
  Pg.Json.matchesSchema(external.payload, true)
)))

const docsWithoutInlineCheck = Table.make("checked_table_option", { payload: Column.json(codec) })
const tableCheck = docsWithoutInlineCheck.pipe(Check.make("schema", (table) => Pg.Json.matchesSchema(table.payload, true)))
const tableCheckDdl = Query.createTable(tableCheck)
Pg.Renderer.make().render(tableCheckDdl)
// @ts-expect-error the table-level check requires PostgreSQL for table creation
Sqlite.Renderer.make().render(tableCheckDdl)
// Removing the table doesn't have to run its check.
Sqlite.Renderer.make().render(Query.dropTable(tableCheck))
const noInheritOption = Check.make("no_inherit", Query.literal(true)).pipe(Pg.Check.noInherit)
const noInherit = docsWithoutInlineCheck.pipe(noInheritOption)
// @ts-expect-error NO INHERIT is PostgreSQL-specific even when the predicate is portable
Mysql.Renderer.make().render(Query.createTable(noInherit))

const schemedCheck = Pg.Schema.make("app").withSchema(tableCheck)
Pg.Renderer.make().render(Query.createTable(schemedCheck))
// @ts-expect-error schema qualification preserves the check dialect
Sqlite.Renderer.make().render(Query.createTable(schemedCheck))

const schemaTable = Pg.Schema.make("app").table("checks", { payload: Column.json(codec) }, noInheritOption)
Pg.Renderer.make().render(Query.createTable(schemaTable))
// @ts-expect-error defining the table under a schema preserves its check dialect
Sqlite.Renderer.make().render(Query.createTable(schemaTable))

class ClassCheck extends Table.Class<ClassCheck>("class_check")({ payload: Column.json(codec) }) {
  static override readonly [Table.options] = [noInheritOption] as const
}
Pg.Renderer.make().render(Query.createTable(ClassCheck))
// @ts-expect-error static table options contribute to the CREATE TABLE dialect
Sqlite.Renderer.make().render(Query.createTable(ClassCheck))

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
