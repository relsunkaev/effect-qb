import * as Schema from "effect/Schema"
import { Column, Json, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const docs = Table.make("docs", {
  id: Column.int(),
  data: Pg.Column.jsonb(Schema.Struct({ a: Schema.String, b: Schema.String })),
  items: Pg.Column.jsonb(Schema.Array(Schema.String))
})
const pg = Pg.Renderer.make()
const total = Q.count(docs.id)
const set = Json.set(docs.data, Json.key("a"), "hello")
const replace = Json.set(docs.data, Json.key("a"), "hello", { createMissing: false })
const otherPath = Json.set(docs.data, Json.key("b"), "hello")
const otherValue = Json.set(docs.data, Json.key("a"), "world")
declare const createMissing: boolean
const dynamic = Json.set(docs.data, Json.key("a"), "hello", { createMissing })
const grouped = Q.select({ set, total }).pipe(Q.from(docs))
pg.render(grouped.pipe(Q.groupBy(set)))
// @ts-expect-error only one expression can create a missing key
pg.render(grouped.pipe(Q.groupBy(replace)))
// @ts-expect-error a dynamic flag does not guarantee equivalent SQL
pg.render(grouped.pipe(Q.groupBy(dynamic)))
// @ts-expect-error changing the modified path changes the expression
pg.render(grouped.pipe(Q.groupBy(otherPath)))
// @ts-expect-error changing the replacement literal changes the expression
pg.render(grouped.pipe(Q.groupBy(otherValue)))

const before = Pg.Jsonb.insert(docs.items, Json.index(0), "x")
const after = Pg.Jsonb.insert(docs.items, Json.index(0), "x", { insertAfter: true })
const inserted = Q.select({ before, total }).pipe(Q.from(docs))
pg.render(inserted.pipe(Q.groupBy(before)))
// @ts-expect-error insert-before and insert-after produce different arrays
pg.render(inserted.pipe(Q.groupBy(after)))

const removeA = docs.data.a.pipe(Json.remove)
const removeB = docs.data.b.pipe(Json.remove)
const removed = Q.select({ removeA, total }).pipe(Q.from(docs))
pg.render(removed.pipe(Q.groupBy(removeA)))
// @ts-expect-error deleting one key does not group the other path
pg.render(removed.pipe(Q.groupBy(removeB)))
