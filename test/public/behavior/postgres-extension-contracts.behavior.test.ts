import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Search from "effect-qb/postgres/full-text"
import * as Hstore from "effect-qb/postgres/hstore"
import * as Ltree from "effect-qb/postgres/ltree"
import * as Postgis from "effect-qb/postgres/postgis"

const renderer = Pg.Renderer.make()

test("built-in hstore and PostGIS operations declare immutability for generated columns", () => {
  const table = Table.make("metrics", {
    hasId: Column.boolean().pipe(Column.generated(Hstore.hasKey(Hstore.fromEntries(["id", "1"]), "id"))),
    srid: Column.int().pipe(Column.generated(Postgis.geometry.srid(Postgis.geometry.point(1, 2, 4326))))
  })
  const { sql } = renderer.render(Q.createTable(table))
  expect(sql).toContain("as hstore) ?")
  expect(sql).toContain('"st_srid"("st_point"')
})

test("spatial references survive columns, transforms and derived queries", () => {
  const { geometry, geography } = Postgis.strict("My GIS")
  const places = Table.make("places", {
    p: geometry.column({ srid: 4326, subtype: "Point", dimensions: "XYZ" }),
    path: geometry.column({ srid: 4326, subtype: "LineString", dimensions: "XYM" }),
    globe: geography.column({ srid: 4326, subtype: "Point", dimensions: "XY" })
  })
  const { sql } = renderer.render(Q.createTable(places))
  expect(sql).toContain('"My GIS".geometry(PointZ,4326)')
  expect(sql).toContain('"My GIS".geometry(LineStringM,4326)')
  expect(sql).toContain('"My GIS".geography(Point,4326)')
  const source = Q.select({ p: geometry.transform(places.p, 3857) }).pipe(Q.from(places), Q.as("projected"))
  const inSystem = (srid: number) => geometry.point(1, 2, srid)
  const read = Q.select({ srid: geometry.srid(source.p) }).pipe(Q.from(source))
  const accepts = Schema.is(Q.resultSchema(read))
  expect(accepts({ srid: 3857 })).toBe(true)
  expect(accepts({ srid: 4326 })).toBe(false)
  const wrong = inSystem(4326)
  expect(() => geometry.intersects(source.p, wrong)).toThrow("SRIDs")
  expect(() => geometry.dWithin(wrong, source.p, 1)).toThrow("SRIDs")
  expect(() => geometry.distance(places.p, inSystem(3857))).toThrow("SRIDs")
  expect(() => geometry.contains(places.path, inSystem(3857))).toThrow("SRIDs")
  expect(() => geography.distance(places.globe, geography.fromGeometry(inSystem(4269)))).toThrow("SRIDs")
  expect(() => geometry.contains(places.path, places.p)).not.toThrow()
  const query = Q.select({ delta: geometry.distance(source.p, inSystem(3857)) }).pipe(Q.from(source))
  expect(Q.analyze(query).extensions).toEqual(["postgis"])
  expect(renderer.render(query).params).toEqual([1, 2, 3857, 3857])
})

test("spatial type modifiers validate all dynamic inputs before producing DDL", () => {
  const { geometry } = Postgis.strict()
  const ref = { srid: 4326, subtype: "Point", dimensions: "XY" } as const
  for (const srid of [0, 1.5, NaN, -1, 1000000]) expect(() => geometry.column({ ...ref, srid })).toThrow()
  for (const field of ["subtype", "dimensions"]) {
    expect(() => geometry.column({ ...ref, [field]: "toString" })).toThrow()
  }
})

test("path and pattern parameters check unambiguous syntax and retain the installation schema", () => {
  const tree = Ltree.make("extras")
  for (const path of ["Top.*", "Top.", ".Top", "Top..Books", "a|b", "\0", "\ud800"]) {
    expect(() => tree.path(path)).toThrow("ltree path")
  }
  for (const pattern of ["", "Top..*", "|a", "a||b", "Top.x|"]) {
    expect(() => tree.pattern(pattern)).toThrow("lquery pattern")
  }
  const query = Q.select({ ok: tree.matches(tree.path("Top.Books"), tree.pattern("Top.*{1,2}")) })
  const { sql, params } = renderer.render(query)
  expect(sql).toContain("extras.ltree")
  expect(sql).toContain("extras.lquery")
  expect(params).toEqual(["Top.Books", "Top.*{1,2}"])
  expect(Q.analyze(query).extensions).toEqual(["ltree"])
})

test("configured searches compare runtime configuration names even for dynamic input", () => {
  const make = (name: string) => Search.config(name)
  const english = make("english")
  const terms = english.toVector("blue cats")
  const mixed = make("french").webSearchQuery("chats")
  expect(() => make("")).toThrow()
  expect(() => make("abc\0def")).toThrow()
  expect(() => english.matches(terms, mixed)).toThrow("matching text search")
  expect(() => english.rank(terms, mixed)).toThrow("matching text search")
  expect(() => english.rankCd(terms, mixed)).toThrow("matching text search")
  expect(() => english.vectorColumn().pipe(Column.generated(make("french").toVector("chat")))).toThrow()
  const query = Q.select({
    strict: english.matches(terms, make("english").phraseQuery("blue cat")),
    mixed: Search.matches(terms, mixed)
  })
  expect(renderer.render(query).params).toEqual(["english", "blue cats", "english", "blue cat", "english", "blue cats", "french", "chats"])
})

test("hstore snapshots bind text, preserve null entries and refine projection nullability", () => {
  const pair: [string, string] = ["key", "first"]
  const before = Hstore.fromEntries(pair, ["__proto__", "literal"], ["null", null])
  pair[1] = "second"
  const map = Hstore.remove(Hstore.merge(before, Hstore.fromEntries(["deleted", "old"])), "deleted")
  const query = Q.select({
    a: Hstore.get(map, "key"), b: Hstore.get(map, "deleted"), c: Hstore.get(map, "null"),
    d: Hstore.get(map, "__proto__"), hasNull: Hstore.hasKey(map, "null")
  })
  const valid = Schema.is(Q.resultSchema(query))
  const row = { a: "first", b: null, c: null, d: "literal", hasNull: true }
  expect(valid(row)).toBe(true)
  expect(valid({ ...row, a: "second" })).toBe(false)
  expect(valid({ ...row, hasNull: false })).toBe(false)
  expect(valid({ ...row, a: null })).toBe(false)
  expect(valid({ ...row, b: "old" })).toBe(false)
  expect(valid({ ...row, c: "NULL" })).toBe(false)
  expect(renderer.render(query).params[0]).toBe('"key"=>"first","__proto__"=>"literal","null"=>NULL')
  expect(Q.analyze(query).extensions).toEqual(["hstore"])
  for (const key of ["\0", "\ud800"]) expect(() => Hstore.fromEntries([key, "x"])).toThrow()
  expect(() => Hstore.fromEntries(["a", 1 as never])).toThrow()
})
