import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Json, Projection, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const docs = Table.make("docs", {
  payload: Column.json(Schema.Struct({ count: Schema.NumberFromString, spare: Schema.String }))
})
const removed = Json.delete_(docs.payload.spare)
const inserted = Json.insert(Json.toJson({}), Json.key("value"), docs.payload.count)
const patched = Sq.Json.merge(docs.payload, { added: true, spare: null })
const fields = Q.select({
  deleted: Json.get(removed, Json.key("count")),
  removed: Json.get(Json.remove(docs.payload.spare), Json.key("count")),
  inserted: Json.get(inserted, Json.key("value")),
  merged: Json.get(patched, Json.key("count")),
  concatenated: Json.get(Sq.Json.concat(docs.payload, { extra: 1 }), Json.key("count"))
}).pipe(Q.from(docs))

test("SQLite JSON paths retain stored strings after delete, remove, insert, merge and concat", () => {
  const db = new Database(":memory:")
  try {
    db.exec(`create table docs(payload text); insert into docs values ('{"count":"42","spare":"ok"}')`)
    const rendered = Sq.Renderer.make().render(fields)
    const row = db.query<Projection.FlatRow, string[]>(rendered.sql).get(...rendered.params as string[])!
    const projection = Projection.compile(fields)
    const result = projection.decode(rendered, row)
    const accepts = Schema.is(projection.schema)
    expect(accepts(result)).toBe(true)
    for (const name of Object.keys(row)) {
      expect(row[name]).toBe('"42"')
      expect(result[name as keyof typeof result]).toBe("42")
      expect(accepts({ ...result, [name]: 42 })).toBe(false)
      expect(() => projection.decode(rendered, { ...row, [name]: "42" })).toThrow()
    }
  } finally {
    db.close()
  }
})

test("mutated objects preserve stored siblings and replaced key types", () => {
  const plan = Q.select({
    removed, inserted, patched,
    kept: Json.insert(docs.payload, Json.key("count"), 9),
    nested: Sq.Json.merge({ a: { b: 1, c: "old" } }, { a: { c: true } })
  }).pipe(Q.from(docs))
  const accepts = Schema.is(Q.resultSchema(plan))
  const row = {
    removed: { count: "42" }, inserted: { value: "42" }, patched: { count: "42", added: true },
    kept: { count: "42", spare: "ok" }, nested: { a: { b: 1, c: true } }
  }
  expect(accepts(row)).toBe(true)
  expect(accepts({ ...row, removed: { count: 42 } })).toBe(false)
  expect(accepts({ ...row, inserted: { value: 42 } })).toBe(false)
  expect(accepts({ ...row, patched: { added: true } })).toBe(false)
  expect(accepts({ ...row, patched: { count: "42", added: true, spare: null } })).toBe(false)
  expect(accepts({ ...row, kept: { count: 9, spare: "ok" } })).toBe(false)
  expect(accepts({ ...row, nested: { a: { c: true } } })).toBe(false)
})

test("PostgreSQL tuple edits shift stored element types and support negative indices", () => {
  const data = Table.make("data", { doc: Pg.Column.jsonb(Schema.Tuple([Schema.Boolean, Schema.NumberFromString])) })
  const dropped = Pg.Jsonb.delete_(data.doc, Json.index(0))
  const added = Pg.Jsonb.insert(data.doc, Json.index(-1), 1)
  const after = Pg.Jsonb.insert(data.doc, Json.index(0), 2, { insertAfter: true })
  const plan = Q.select({
    dropped, added, after, first: Json.get(dropped, Json.index(0)), last: Json.get(added, Json.index(-1))
  }).pipe(Q.from(data))
  const accepts = Schema.is(Q.resultSchema(plan))
  const row = { dropped: ["42"], added: [true, 1, "42"], after: [true, 2, "42"], first: "42", last: "42" }
  expect(accepts(row)).toBe(true)
  expect(accepts({ ...row, dropped: [true, "42"] })).toBe(false)
  expect(accepts({ ...row, added: [true, "42", 1] })).toBe(false)
  expect(accepts({ ...row, first: 42 })).toBe(false)
  expect(accepts({ ...row, last: 42 })).toBe(false)
})

test("an optional left key can be present or absent during insertion and merge", () => {
  const data = Table.make("data", { doc: Column.json(Schema.Struct({
    count: Schema.optionalKey(Schema.NumberFromString)
  })) })
  const inserted = Json.insert(data.doc, Json.key("count"), "3")
  const preserved = My.Json.merge(data.doc, { count: 5 })
  const accepts = Schema.is(Q.resultSchema(Q.select({ inserted, preserved }).pipe(Q.from(data))))
  expect(accepts({ inserted: { count: "3" }, preserved: { count: 5 } })).toBe(true)
  expect(accepts({ inserted: { count: "42" }, preserved: { count: ["42", 5] } })).toBe(true)
  expect(accepts({ inserted: { count: 42 }, preserved: { count: 5 } })).toBe(false)
  expect(accepts({ inserted: { count: "3" }, preserved: { count: [42, 5] } })).toBe(false)
})

test("PostgreSQL replaces conflicting keys while MySQL preserves both nested values", () => {
  const left = { nested: { shared: "old", kept: true }, list: [1] } as const
  const right = { nested: { shared: "new" }, list: [2] } as const
  const pg = Schema.is(Q.resultSchema(Q.select({ doc: Pg.Jsonb.concat(left, right) })))
  const my = Schema.is(Q.resultSchema(Q.select({ doc: My.Json.merge(left, right) })))
  const preserved = { nested: { shared: ["old", "new"], kept: true }, list: [1, 2] }
  expect(pg({ doc: right })).toBe(true)
  expect(pg({ doc: preserved })).toBe(false)
  expect(my({ doc: preserved })).toBe(true)
  expect(my({ doc: right })).toBe(false)
})

test("stripNulls removes nullable object fields recursively and retains null array elements", () => {
  const data = Table.make("data", {
    doc: Pg.Column.jsonb(Schema.Struct({
      nested: Schema.Struct({ count: Schema.NumberFromString, label: Schema.NullOr(Schema.String) }),
      list: Schema.Tuple([Schema.Null, Schema.NumberFromString])
    }))
  })
  const stripped = Pg.Jsonb.stripNulls(data.doc)
  const accepts = Schema.is(Q.resultSchema(Q.select({ stripped }).pipe(Q.from(data))))
  const row = { nested: { count: "42" }, list: [null, "2"] }
  expect(accepts({ stripped: row })).toBe(true)
  expect(accepts({ stripped: { ...row, nested: { count: "42", label: "ok" } } })).toBe(true)
  expect(accepts({ stripped: { ...row, nested: { count: "42", label: null } } })).toBe(false)
  expect(accepts({ stripped: { ...row, list: [null, 2] } })).toBe(false)
})

test("dynamic keys retain recursive null stripping and opaque merge inputs admit either result shape", () => {
  const data = Table.make("data", {
    record: Column.json(Schema.Record(Schema.String, Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String) })))),
    opaque: Column.json(Schema.Unknown)
  })
  const accepts = Schema.is(Q.resultSchema(Q.select({
    stripped: Pg.Json.stripNulls(data.record), merged: Pg.Json.merge(data.opaque, { added: true })
  }).pipe(Q.from(data))))
  expect(accepts({ stripped: { ok: {} }, merged: { added: true } })).toBe(true)
  expect(accepts({ stripped: { ok: { name: "Eva" } }, merged: [1, { added: true }] })).toBe(true)
  expect(accepts({ stripped: { rejected: null }, merged: { added: true } })).toBe(false)
})
