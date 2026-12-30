import { Casing, Check, Column, Index, Query, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const source = "HTTPServer2URL--ID"
const unchanged: typeof source = Casing.apply("preserve", source)
const snake: "http_server2_url_id" = Casing.apply("snake_case", source)
const upper: "HTTP_SERVER2_URL_ID" = Casing.apply("SCREAMING_SNAKE_CASE", source)
const kebab: "http-server2-url-id" = Casing.apply("kebab-case", source)
const camel: "httpServer2UrlId" = Casing.apply("camelCase", source)
const pascal: "HttpServer2UrlId" = Casing.apply("PascalCase", source)

const app = Pg.Schema.make("MyApp").pipe(Casing.withCasing("snake_case"))
const seq = app.sequence("MySeq")
const en = app.enum("FooBar", ["yes", "no"])
const logical: "MyApp" = app.schemaName
const qualified: "my_app.my_seq" = seq.qualifiedName()
const label: "foo_bar" = en.name
const physical: "my_app.foo_bar" = en.type().kind
const stored: "my_app" = en.column().metadata.enum.schemaName
const domain: "my_app.order_id" = app.domain("OrderID", Column.int()).qualifiedName()
// @ts-expect-error sequence names are physical identifiers
const wrongSequence: "MyApp.MySeq" = seq.qualifiedName()
// @ts-expect-error enum names are already cased
const wrongEnum: "FooBar" = en.name

const direct = Pg.Schema.make("MyApp", { casing: { schemas: "snake_case" } })
const reconfigured = direct.withCasing({ sequences: "PascalCase" })
const merged: "my_app.NextId" = reconfigured.sequence("NEXT_ID").qualifiedName()
const preserved: "OrderKind" = reconfigured.enum("OrderKind", ["item"]).name
const basic: "id" = Pg.Schema.make("PUBLIC").pipe(Casing.withCasing("snake_case")).sequence("ID").qualifiedName()
const dynamic = Pg.Schema.make("Tenant", { casing: { schemas: n => n.toLowerCase(), types: n => n } })
const dynamicName = dynamic.enum("FooBar", ["bar"]).qualifiedName()
const unknownOutput: typeof dynamicName = "custom"
// @ts-expect-error arbitrary callbacks cannot guarantee a literal schema
const fixed: "Tenant.FooBar" = dynamicName

const fields = { fooBar: Column.int(), foo_bar: Column.int() }
Table.make("ok", fields).pipe(Casing.withCasing({ tables: "snake_case" }))
Casing.make({ columns: n => n }).table("dynamic", fields)
// @ts-expect-error two columns would both be named foo_bar
Table.make("bad", fields).pipe(Casing.withCasing({ columns: "snake_case" }))
// @ts-expect-error table factories apply built-in styles before emission
Casing.make("camelCase").table("bad", fields)
// @ts-expect-error a numeric key and its transformed string spelling still collide
Casing.make("snake_case").table("bad", { 1: Column.int(), "_1": Column.int() })
// @ts-expect-error schema-scoped tables apply the same column check
app.table("bad", fields)
// @ts-expect-error attaching an existing table cannot collapse two columns
app.withSchema(Table.make("bad", fields))

const indexed = Table.make("records", { id: Column.int() }).pipe(
  Index.make(t => t.id).pipe(Index.named("itemID")),
  Index.make(t => t.id).pipe(Index.named("item_id"))
)
// @ts-expect-error different logical indexes would have the same physical name
indexed.pipe(Casing.withCasing({ indexes: "snake_case" }))
const positive = Check.make("isPositive", Query.literal(true))
const other = Check.make("is_positive", Query.literal(true))
// @ts-expect-error check names collide once the schema's casing is applied
app.table("checks", { id: Column.int() }, positive, other)

const factory = Casing.make("snake_case").withCasing({ columns: "preserve" })
factory.table("ok", fields)
// @ts-expect-error after conversion this field has no identifier
Casing.make("snake_case").table("bad", { "---": Column.int() })
const checked = app.table("checks", { id: Column.int() }).pipe(positive)
// @ts-expect-error adding a new declaration after casing still checks the physical name
checked.pipe(other)
const inlineIndexes = {
  a: Column.int().pipe(Pg.Column.index({ name: "sameIndex" })),
  b: Column.int().pipe(Pg.Column.index({ name: "same_index" }))
}
// @ts-expect-error inline indexes are part of the same physical namespace
app.table("inline", inlineIndexes)
// @ts-expect-error a fresh factory checks column-level indexes too
Casing.make("snake_case").table("inline", inlineIndexes)
// @ts-expect-error attaching a schema applies the schema's index naming policy
app.withSchema(indexed)

const expands = "aBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaB"
// @ts-expect-error built-in casing expands this beyond PostgreSQL's 63-byte limit
app.sequence(expands)
const shortened = Pg.Schema.make("tenant", { casing: { sequences: name => name.slice(0, 12) } })
shortened.sequence("1234567890123456789012345678901234567890123456789012345678901234")

const ledger = Table.make("LedgerItems", { orderID: Column.int() })
const deferred = ledger.pipe(Unique.make((t: typeof ledger) => t.orderID).pipe(Pg.Unique.deferrable))
const attached = app.withSchema(deferred)
const renamed = deferred.pipe(Casing.withCasing("snake_case"))
const ddl = Query.createTable(attached)
const required: Query.RequirementsOf<typeof ddl> = "deferrableUnique"
const mysql = My.Renderer.make()
const sqlite = Sq.Renderer.make()
Pg.Renderer.make().render(ddl)
mysql.render(Query.select({ id: attached.orderID }).pipe(Query.from(attached)))
sqlite.render(Query.dropTable(renamed))
// @ts-expect-error deferred unique constraints require PostgreSQL
mysql.render(Query.createTable(deferred))
// @ts-expect-error attaching a schema preserves the key's feature
mysql.render(ddl)
// @ts-expect-error renaming a table preserves the same requirement
sqlite.render(Query.createTable(renamed))
// @ts-expect-error applying both transforms retains the key's feature
mysql.render(Query.createTable(app.withSchema(renamed)))
const local = ledger.pipe(Check.make("localOnly", Query.literal(true)).pipe(Pg.Check.noInherit))
const bound = app.withSchema(local).pipe(Casing.withCasing({ constraints: "preserve" }))
Pg.Renderer.make().render(Query.createTable(bound))
// @ts-expect-error dialect-specific checks survive both transforms
sqlite.render(Query.createTable(bound))

const optionalStyle: { readonly schemas?: "camelCase" } = {}
const maybeRenamed = app.withCasing(optionalStyle).sequence("PaymentID")
const retained: typeof maybeRenamed.schemaName = "my_app"
