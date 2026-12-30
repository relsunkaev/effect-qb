import { expect, test } from "bun:test"
import { Column, Projection, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Hstore from "effect-qb/postgres/hstore"

const hs = Hstore.make("extensions")
const items = Table.make("items", { labels: hs.column(), name: Column.text() })
const renderer = Pg.Renderer.make()

test("hstore qualifies operators and overloads, reports dependencies and binds data", () => {
  const key = "O'Brien ?"
  const query = Query.select({
    value: hs.get(items.labels, key),
    present: hs.hasKey(items.labels, key),
    contains: hs.contains(items.labels, { empty: null }),
    updated: hs.remove(hs.merge(items.labels, { color: "red" }), "size")
  }).pipe(Query.from(items))
  const { sql, params } = renderer.render(query)
  for (const op of ["->", "?", "@>", "||", "-"]) expect(sql).toContain(`operator("extensions".${op})`)
  expect(sql).toContain("cast($3 as extensions.hstore)")
  expect(sql).not.toContain(key)
  expect(params).toEqual([key, key, '"empty"=>NULL', '"color"=>"red"', "size"])
  expect(Query.analyze(query)).toMatchObject({ reads: ["items"], opaque: false, extensions: ["hstore"] })
  expect(renderer.render(Query.createTable(items)).sql).toContain('"labels" extensions.hstore not null')
  expect(Projection.describe(items.labels).extensions).toEqual(["hstore"])
  const simple = Query.select({ valid: Hstore.hasKey({ enabled: null }, "enabled") })
  expect(renderer.render(simple).sql).toContain("(cast($1 as hstore) ? cast($2 as text))")
})

test("hstore encodes escaped text, SQL null entries and the empty record for writes and statements", () => {
  const labels = { 'key"\\': 'a,b=>"c"\\', empty: null, literal: "NULL", "": "" }
  const encoded = String.raw`"key\"\\"=>"a,b=>\"c\"\\","empty"=>NULL,"literal"=>"NULL",""=>""`
  const insert = Query.insert(items, { labels, name: "book" })
  expect(renderer.render(insert).params).toEqual([encoded, "book"])
  const patch = Pg.Compiler.compile(Statement.make({ changes: items.labels }, ({ changes }) =>
    Query.update(items, { labels: hs.merge(items.labels, changes) })))
  expect(patch.bind({ changes: labels }).params).toEqual([encoded])
  expect(patch.bind({ changes: {} }).params).toEqual([""])
})

test("hstore transports records only at the result boundary and validates decoded entries", () => {
  const view = Query.select({ labels: items.labels }).pipe(Query.from(items), Query.as("docs"))
  const query = Query.select({ labels: view.labels }).pipe(Query.from(view))
  const rendered = renderer.render(query)
  expect(rendered.sql).toContain('("docs"."labels")::pg_catalog.jsonb')
  expect(rendered.sql).toContain('select "items"."labels" as "labels"')
  const plan = Projection.compile(query)
  const labels = { color: "red", blank: null, ["__proto__"]: "literal" }
  expect(plan.decode(rendered, { labels })).toEqual({ labels })
  expect(() => plan.decode(rendered, { labels: { count: 1 } })).toThrow()
})

test("hstore rejects invalid identifiers, operands and text that cannot round-trip", () => {
  expect(Hstore.make("a.b").type().kind).toBe('"a.b".hstore')
  for (const schema of ["", "a\0b", "a".repeat(64), "é".repeat(32)]) expect(() => Hstore.make(schema)).toThrow()
  expect(() => hs.get(items.name as never, "color")).toThrow("extensions.hstore argument")
  for (const invalid of [
    [], new Date(), "a=>b", { a: 1 }, { a: undefined }, { a: "bad\0text" }, { ["\ud800"]: "bad" }
  ]) {
    expect(() => hs.merge(items.labels, invalid as never)).toThrow("extensions.hstore value")
    expect(() => renderer.render(Query.insert(items, { labels: invalid as never, name: "book" }))).toThrow()
  }
})
