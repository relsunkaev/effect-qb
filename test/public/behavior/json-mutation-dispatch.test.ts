import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Json, Query, Table, type Scalar } from "#standard"
import * as Pg from "#postgres"

const docs = Table.make("docs", {
  title: Column.text(),
  data: Pg.Column.jsonb(Schema.Struct({
    label: Schema.String,
    items: Schema.Array(Schema.String)
  }))
})
const render = (value: Scalar.Any) =>
  Pg.Renderer.make().render(Query.select({ value }).pipe(Query.from(docs)))

test("a column and an options object make a piped replacement", () => {
  for (const value of [
    docs.data.label.pipe(Json.set(docs.title, { createMissing: false })),
    docs.data.label.pipe(Pg.Jsonb.set(docs.title, { createMissing: false }))
  ]) {
    const { sql, params } = render(value)
    expect(sql).toContain('jsonb_set("docs"."data", array[$1], cast(to_json("docs"."title") as jsonb), false)')
    expect(params).toEqual(["label"])
  }
})

test("a replacement path and an options object make a piped insertion", () => {
  for (const value of [
    docs.data.items[0]!.pipe(Json.insert(docs.data.label, { insertAfter: true })),
    docs.data.items[0]!.pipe(Pg.Jsonb.insert(docs.data.label, { insertAfter: true }))
  ]) {
    const { sql, params } = render(value)
    expect(sql).toContain('jsonb_insert("docs"."data", array[$1, $2], ("docs"."data" -> $3), true)')
    expect(params).toEqual(["items", "0", "label"])
  }
})

test("direct writes keep object data including the operation's flag", () => {
  const item = { insertAfter: false, text: "test" }
  expect(render(Pg.Jsonb.insert(docs.data.items[0]!, item)).params)
    .toEqual(["items", "0", '{"insertAfter":false,"text":"test"}'])
  expect(render(Json.set(docs.data.label, {})).params).toEqual(["label", "{}"])
  expect(render(Pg.Jsonb.set(docs.data.label, { createMissing: false }, undefined)).params)
    .toEqual(["label", '{"createMissing":false}'])
  expect(render(Json.set(docs.data.label, { createMissing: true, other: 1 })).params)
    .toEqual(["label", '{"createMissing":true,"other":1}'])
})
