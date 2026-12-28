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
