import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

test("numeric JSON object keys bind verbatim, including keys outside JavaScript's safe integer range", () => {
  const docs = Table.make("docs", {
    id: Column.bigint(), label: Column.text(),
    record: Pg.Column.jsonb(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
    array: Column.json(Schema.Array(Schema.String))
  })
  const key = "9007199254740993"
  const render = Pg.Renderer.make().render
  const aggregate = Pg.Function.jsonbObjectAgg(docs.id, docs.label)
  const lookup = Query.select({ label: aggregate[key]! }).pipe(Query.from(docs))
  const explicit = Query.select({ label: Pg.Jsonb.get(aggregate, Pg.Jsonb.key(key)) }).pipe(Query.from(docs))
  expect(render(lookup).sql).toBe(render(explicit).sql)
  expect(render(lookup).params).toEqual([key])
  const stored = Query.select({ label: docs.record[key]!, first: docs.array[0]! }).pipe(Query.from(docs))
  expect(render(stored).params).toEqual([key, 0])
})

test("serialized paths distinguish nested record keys and array indexes", () => {
  const docs = Table.make("docs", {
    doc: Column.json(Schema.Struct({
      entries: Schema.Record(Schema.String, Schema.String),
      labels: Schema.Array(Schema.String)
    }))
  })
  const query = Query.select({ entry: docs.doc.entries["3"]!, label: docs.doc.labels[3]! }).pipe(Query.from(docs))
  const paths = ['$.entries."3"', "$.labels[3]"]
  expect(My.Renderer.make().render(query).params).toEqual(paths)
  expect(Sq.Renderer.make().render(query).params).toEqual(paths)
})
