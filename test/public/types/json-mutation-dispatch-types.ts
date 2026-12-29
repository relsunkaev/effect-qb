import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const docs = Table.make("docs", {
  title: Column.text(),
  data: Pg.Column.jsonb(Schema.Struct({
    label: Schema.String,
    items: Schema.Array(Schema.String)
  }))
})

const label = { createMissing: true, other: 1 }
const item = { insertAfter: false, text: "test" }
const updates = Query.select({
  set: docs.data.label.pipe(Json.set(docs.title, { createMissing: false })),
  pgSet: docs.data.label.pipe(Pg.Jsonb.set(docs.title, { createMissing: false })),
  insert: docs.data.items[0]!.pipe(Json.insert(docs.data.label, { insertAfter: true })),
  pgInsert: docs.data.items[0]!.pipe(Pg.Jsonb.insert(docs.data.label, { insertAfter: true })),
  empty: Json.set(docs.data.label, {}),
  flag: Pg.Jsonb.set(docs.data.label, { createMissing: false }, undefined),
  data: Json.set(docs.data.label, { createMissing: true, other: 1 }),
  objectWithFlag: Json.set(docs.data.label, label),
  insertedData: Pg.Jsonb.insert(docs.data.items[0]!, item)
}).pipe(Query.from(docs))
Pg.Renderer.make().render(updates)

// @ts-expect-error piped mutations need a destination inside the document
Pg.Jsonb.set("title")(docs.data)
// @ts-expect-error a whole JSONB document alone provides no insertion path
Pg.Jsonb.insert("title")(docs.data)

const object = Pg.Jsonb.buildObject({ label: "one", active: true })
const objects = Pg.Jsonb.buildArray(object, object)
const exact = Pg.Jsonb.get(objects, Pg.Jsonb.index(0))
const all = Pg.Jsonb.get(objects, Pg.Jsonb.wildcard())
const choose = Math.random() > 0.5
const key = Pg.Jsonb.key("active")
Pg.Function.jsonbAgg(Pg.Jsonb.remove(exact, ...(choose ? [] as const : [key] as const)))
// @ts-expect-error deletion requires an exact path in both tuple alternatives
Pg.Jsonb.delete(...(choose ? [all] as const : [exact] as const))
// @ts-expect-error an exact access cannot hide a wildcard in the same argument
Pg.Jsonb.remove(choose ? all : exact)
// @ts-expect-error a path-only call returns a function, which cannot be aggregated
Pg.Function.jsonbAgg(Pg.Jsonb.delete(...(choose ? [key] as const : [exact] as const)))

const absent = Pg.Jsonb.get(object, Pg.Jsonb.key("absent"))
const wildcard = Pg.Jsonb.get(absent, Pg.Jsonb.wildcard())
// @ts-expect-error a missing parent cannot hide an inexact suffix
Pg.Jsonb.delete(...(choose ? [wildcard] as const : [object, key] as const))
// @ts-expect-error replacement paths must be exact even beyond missing parents
Pg.Jsonb.set(wildcard, true)
// @ts-expect-error insertion paths have the same exactness requirement
Pg.Jsonb.insert(wildcard, true)

const nullable = Table.make("nullable", {
  data: Pg.Column.jsonb(Schema.Struct({ label: Schema.String })).pipe(Column.nullable)
})
const keyTests = Query.select({
  portable: Json.hasKey(nullable.data, "label"),
  direct: Pg.Jsonb.hasKey(nullable.data, "label"),
  piped: nullable.data.pipe(Pg.Jsonb.keyExists("label")),
  any: Pg.Jsonb.hasAnyKeys(nullable.data, "label"),
  all: Pg.Jsonb.hasAllKeys(nullable.data, "label")
}).pipe(Query.from(nullable))
const missingDocument: Query.ResultRow<typeof keyTests> = {
  portable: null, direct: null, piped: null, any: null, all: null
}
const required = Query.select({ found: Pg.Jsonb.hasKey(docs.data, "label") }).pipe(Query.from(docs))
// @ts-expect-error a key test on a required JSON document cannot be SQL NULL
const invalid: Query.ResultRow<typeof required> = { found: null }
void [missingDocument, invalid]
