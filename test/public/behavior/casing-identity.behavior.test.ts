import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"

import { Casing, Check, Column, Index, Projection, Query, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const app = Pg.Schema.make("MyApp").pipe(Casing.withCasing("snake_case"))
const rows = app.table("LineItems", { id: Column.int() })
const model = (...values: ReadonlyArray<unknown>) => Pg.Metadata.fromDiscoveredValues(values)

test("physical identifiers follow the effective naming policy", () => {
  const example = "HTTPServer2URL--ID"
  expect(Casing.apply("snake_case", example)).toBe("http_server2_url_id")
  expect(Casing.apply("camelCase", example)).toBe("httpServer2UrlId")
  expect(Casing.apply("PascalCase", example)).toBe("HttpServer2UrlId")
  expect(Casing.apply("kebab-case", example)).toBe("http-server2-url-id")
  expect(Casing.apply("SCREAMING_SNAKE_CASE", example)).toBe("HTTP_SERVER2_URL_ID")
  expect(app.schemaName).toBe("MyApp")
  expect(app.sequence("MySeq").qualifiedName()).toBe("my_app.my_seq")
  expect(app.enum("FooBar", ["a"]).column().metadata.enum?.name).toBe("foo_bar")
  expect(app.domain("OrderID", Column.int()).qualifiedName()).toBe("my_app.order_id")
  expect(app.withCasing({ sequences: "PascalCase" }).sequence("NEXT_ID").qualifiedName()).toBe("my_app.NextId")
  const custom = app.withCasing({ types: (name) => `custom_${name}` })
  expect(custom.enum("FooBar", ["a"]).qualifiedName()).toBe("my_app.custom_FooBar")
})

test("custom casing rejects colliding columns, indexes, and constraints", () => {
  const fields = { fooBar: Column.int(), foo_bar: Column.int() }
  const normalized = (name: string) => Casing.apply("snake_case", name)
  const table = Table.make("bad", fields)
  expect(() => table.pipe(Casing.withCasing({ columns: normalized }))).toThrow(/foo_bar/)
  expect(() => Casing.make({ columns: normalized }).table("bad", fields)).toThrow(/foo_bar/)
  expect(() => Pg.Renderer.make().pipe(Casing.withCasing("snake_case")).render(Query.createTable(table))).toThrow(/foo_bar/)
  const checked = Table.make("t", { id: Column.int() }).pipe(
    Check.make("newCheck", Query.literal(true)),
    Check.make("new_check", Query.literal(true))
  )
  expect(() => checked.pipe(Casing.withCasing({ constraints: normalized }))).toThrow(/new_check/)
  expect(() => Pg.Renderer.make().pipe(Casing.withCasing({ constraints: normalized })).render(Query.createTable(checked)))
    .toThrow(/new_check/)
  const indexed = Table.make("t", { id: Column.int() }).pipe(
    Index.make(t => t.id).pipe(Index.named("itemID")),
    Index.make(t => t.id).pipe(Index.named("item_id"))
  )
  expect(() => indexed.pipe(Casing.withCasing({ indexes: normalized }))).toThrow(/item_id/)
})

test("local bindings cannot collapse to the same emitted name, explicit aliases remain distinct", () => {
  const items = Table.make("line_items", { id: Column.int() })
  const renamed = Table.alias(items, "other")
  const renderer = Pg.Renderer.make()
  const joined = Query.select({ id: rows.id }).pipe(Query.from(rows), Query.innerJoin(items, Query.eq(rows.id, items.id)))
  expect(() => renderer.render(joined)).toThrow(/line_items/)
  const explicit = Query.select({ id: rows.id }).pipe(Query.from(rows), Query.innerJoin(renamed, Query.eq(rows.id, renamed.id)))
  expect(renderer.render(explicit).sql).toContain('"other"')
})

test("view rebinding preserves the physical identity, codec, and nullable output", () => {
  const input = app.table("Detail", {
    nick: Column.text().pipe(Column.nullable),
    data: Column.json(Schema.Struct({ score: Schema.NumberFromString }))
  })
  const select = Query.select({ nick: input.nick, data: input.data }).pipe(Query.from(input))
  const view = app.view("ItemSummary", select, { materialized: true })
  expect(Pg.Metadata.toViewModel(view)).toMatchObject({ schemaName: "my_app", name: "item_summary", materialized: true })
  expect(Pg.View.toViewModel(app.view("LiveSummary", select)).materialized).toBe(false)
  const read = Query.select({ nick: view.nick, data: view.data }).pipe(Query.from(view))
  const rendered = Pg.Renderer.make().render(read)
  expect(rendered.sql).toContain('"my_app"."item_summary"')
  expect(Projection.compile(read).decode(rendered, { nick: null, data: { score: "7" } }))
    .toEqual({ nick: null, data: { score: 7 } })
})

test("discovery distinguishes repeated references, physical relations, indexes and row types", () => {
  const ids = app.sequence("NextID")
  const view = app.view("Summary", Query.select({ id: rows.id }).pipe(Query.from(rows)))
  expect(model(rows, rows, ids, ids, view, view).tables).toHaveLength(1)
  expect(model(rows, rows, ids, ids, view, view).sequences).toHaveLength(1)
  expect(model(rows, rows, ids, ids, view, view).views).toHaveLength(1)
  expect(() => model(rows, app.table("line_items", { value: Column.int() }))).toThrow(/Duplicate discovered/)
  expect(() => model(rows, app.withCasing({ tables: () => "line_items" }).table("other", { value: Column.int() })))
    .toThrow(/Duplicate discovered/)
  expect(() => model(rows, app.enum("line_items", ["a"]))).toThrow(/Duplicate discovered/)
  expect(() => model(view, app.domain("summary", Column.int()))).toThrow(/Duplicate discovered/)
  expect(() => model(view, app.sequence("summary"))).toThrow(/Duplicate discovered/)
  const indexed = app.table("invoice", { id: Column.int() }).pipe(Index.make(t => t.id).pipe(Index.named("LineItems")))
  expect(() => model(rows, indexed)).toThrow(/Duplicate discovered index/)
  expect(() => model(app.enum("ticket", ["open"]), app.sequence("ticket"))).toThrow(/Duplicate discovered/)
  expect(() => model(indexed, app.enum("line_items", ["ok"]))).not.toThrow()
  const amount = app.domain("Amount", Column.int())
  const fee = app.domain("Fee", amount.column())
  const charges = app.table("charges", { fee: fee.column() })
  expect(model(charges, fee, amount).domains).toHaveLength(2)
  expect(() => model(charges, app.table("amount", { value: Column.int() }))).toThrow(/Duplicate discovered/)
  expect(() => model(charges, app.domain("amount", Column.text()))).toThrow(/Conflicting domain/)
  const status = app.enum("State", ["open", "closed"])
  const statusDomain = app.domain("StatusDomain", status.column())
  const queue = app.table("TypedQueue", { status: statusDomain.column() })
  expect(model(queue, statusDomain, status).enums).toHaveLength(1)
  expect(() => model(queue, app.table("state", { id: Column.int() }))).toThrow(/Duplicate discovered/)
})

test("schema and casing transforms retain DDL requirements without restricting reads", () => {
  const ledger = Table.make("LedgerItems", { orderID: Column.int() })
  const deferred = ledger.pipe(Unique.make((t: typeof ledger) => t.orderID).pipe(Pg.Unique.deferrable))
  const attached = app.withSchema(deferred)
  const renamed = deferred.pipe(Casing.withCasing("snake_case"))
  for (const ddl of [Query.createTable(deferred), Query.createTable(attached), Query.createTable(renamed)]) {
    expect(Query.analyze(ddl)).toMatchObject({ requirements: ["deferrableUnique"], dialects: ["postgres"] })
    expect(() => My.Renderer.make().render(ddl as never)).toThrow(Query.UnsupportedCapabilityError)
    expect(() => Sq.Renderer.make().render(ddl as never)).toThrow(Query.UnsupportedCapabilityError)
  }
  expect(Pg.Renderer.make().render(Query.createTable(attached)).sql).toContain('unique ("order_id") deferrable')
  const read = Query.select({ id: attached.orderID }).pipe(Query.from(attached))
  expect(Query.analyze(read).dialects).toEqual(["postgres", "mysql", "sqlite"])
})
