import * as Schema from "effect/Schema"

import { Casing, Column, Index, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const app = Pg.Schema.make("MyApp").pipe(Casing.withCasing("snake_case"))
const rows = app.table("LineItems", {
  id: Column.int(),
  nick: Column.text().pipe(Column.nullable),
  data: Column.json(Schema.Struct({ score: Schema.NumberFromString }))
})
const selected = Query.select({ nick: rows.nick, data: rows.data }).pipe(Query.from(rows))
const summary = app.view("ItemSummary", selected, { materialized: true })
const live = app.view("LiveSummary", selected)
const model = Pg.Metadata.toViewModel(summary)
const schemaName: "my_app" = model.schemaName
const physical: "item_summary" = model.name
const logical: "ItemSummary" = summary[Table.TypeId].name
const snapshot: true = model.materialized
const ordinary: false = Pg.View.toViewModel(live).materialized
// @ts-expect-error materialization is part of the view's type
const wrong: false = model.materialized
const read = Query.select({ nick: summary.nick, data: summary.data }).pipe(Query.from(summary))
declare const row: Query.ResultRow<typeof read>
const score: number = row.data.score
const nick: string | null = row.nick
// @ts-expect-error nullable view columns remain nullable
const required: string = row.nick

const catalog = Pg.Metadata.fromDiscoveredValues
const other = Pg.Schema.make("other")
const sequence = app.sequence("NextItem")
catalog([rows, summary, live, rows, sequence, sequence])
catalog([rows, other.table("line_items", { id: Column.int() })])
// @ts-expect-error PostgreSQL cannot create a sequence after a same-named enum
catalog([app.enum("ticket", ["open"]), app.sequence("ticket")])
// @ts-expect-error table names collapse to one relation after casing
catalog([rows, app.table("line_items", { value: Column.int() })])
// @ts-expect-error sequences and views occupy the relation namespace
catalog([summary, app.sequence("item_summary")])
// @ts-expect-error tables reserve a composite row type
catalog([rows, app.enum("line_items", ["item"])])
// @ts-expect-error materialized views reserve a row type too
catalog([summary, app.domain("item_summary", Column.int())])
// @ts-expect-error sequence declarations collide after casing
catalog([sequence, app.sequence("next_item", { start: 3 })])
// @ts-expect-error a changing label list does not describe one enum
catalog([app.enum("state", ["a"]), app.enum("state", ["a", "b"])])

const amount = app.domain("Amount", Column.int())
const child = app.domain("Fee", amount.column())
const charges = app.table("charges", { fee: child.column() })
catalog([charges, child, amount, charges])
// @ts-expect-error transitive domain references reserve type names
catalog([charges, app.table("amount", { id: Column.int() })])
// @ts-expect-error incompatible bases for the same domain
catalog([charges, app.domain("Amount", Column.text())])

const indexed = app.table("invoice", { id: Column.int() }).pipe(Index.make(t => t.id).pipe(Index.named("LineItems")))
catalog([indexed, app.enum("line_items", ["ok"])])
// @ts-expect-error an index shares its schema's relation namespace
catalog([rows, indexed])
declare const dynamic: readonly unknown[]
catalog(dynamic)

const explicit = Pg.View.fromSql({ name: "same", schemaName: "separate", dependencies: [], materialized: true, sql: "select 1" })
const explicitSnapshot: true = Pg.Metadata.toViewModel(explicit).materialized
catalog([explicit, Pg.sequence("same")])
// @ts-expect-error an explicit raw view still occupies a relation name
catalog([explicit, Pg.sequence("same", "separate")])
// @ts-expect-error a public row type and a declared domain conflict
catalog([Table.make("items", { id: Column.int() }), Pg.domain("items", Column.int())])
// @ts-expect-error different sequence settings cannot describe a single sequence
catalog([Pg.sequence("numbers", { start: 1 }), Pg.sequence("numbers", { start: 2 })])
const state = app.enum("State", ["ready", "waiting"])
const queue = app.table("queue", { state: state.column() })
catalog([queue, state, queue])
// @ts-expect-error an enum nested in a table still owns its qualified type name
catalog([queue, app.domain("state", Column.int())])
const quotedSchema = Pg.Schema.make('reports."summary')
const quoted = quotedSchema.domain('score."unit', Column.int())
const collected = quotedSchema.table("rows", { score: quoted.column().pipe(Column.nullable) })
catalog([collected, quoted, Pg.Schema.make("reports").table('summary.score."unit', { id: Column.int() })])
// @ts-expect-error quoting dots or double quotes must not hide a row-type conflict
catalog([collected, quotedSchema.table('score."unit', { id: Column.int() })])
const rawSchema: "separate" = Pg.Metadata.toViewModel(explicit).schemaName
const rawName: "same" = Pg.Metadata.toViewModel(explicit).name
const seqSchema: "separate" = Pg.sequence("same", "separate").schemaName

const buyers = app.table("buyers", { id: Column.int() })
const keyed = buyers.pipe(Unique.make((t: typeof buyers) => t.id).pipe(Unique.named("LineItems")))
// @ts-expect-error named unique constraints have a backing index in the same namespace
catalog([rows, keyed])
// @ts-expect-error a different projection is a different definition under the same name
catalog([live, app.view("LiveSummary", Query.select({ other: rows.id }).pipe(Query.from(rows)))])
// @ts-expect-error merged aliases become one physical view column
app.view("Broken", Query.select({ a: { b: rows.id }, a__b: rows.id }).pipe(Query.from(rows)))

const optional: { readonly schemaName?: "tenant"; readonly materialized?: true } = {}
const conditional = Pg.View.toViewModel(Pg.View.make("conditional", selected, optional))
const fallbackSchema: typeof conditional.schemaName = "public"
const fallbackMaterialization: typeof conditional.materialized = false
// @ts-expect-error an optional materialization property may be absent
const definite: true = Pg.View.toViewModel(app.view("conditional", selected, optional)).materialized
// @ts-expect-error view schema identifiers are checked before a model enters the catalog
Pg.View.make("truncated", selected, { schemaName: "bad\0name" })

const statusDomain = app.domain("StatusDomain", state.column())
const typedQueue = app.table("TypedQueue", { status: statusDomain.column() })
catalog([typedQueue, statusDomain, state, typedQueue])
// @ts-expect-error domains can depend transitively on enum names
catalog([typedQueue, app.table("state", { id: Column.int() })])
// @ts-expect-error a changed constraint is a different definition of the same relation
catalog([buyers, keyed])
const asText = app.view("Summary", Query.select({ value: rows.nick }).pipe(Query.from(rows)))
const asNumber = app.view("Summary", Query.select({ value: rows.id }).pipe(Query.from(rows)))
// @ts-expect-error the same alias with a different projected type cannot define the same view
catalog([asText, asNumber])
declare const conditionalView: typeof asText | typeof asNumber
catalog([conditionalView, conditionalView, rows])
// @ts-expect-error a dynamic alternative cannot obscure an independent literal conflict
catalog([conditionalView, rows, app.sequence("line_items")])
