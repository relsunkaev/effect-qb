import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Postgis from "effect-qb/postgres/postgis"

const { geometry, geography } = Postgis.make("extensions")
const places = Table.make("places", {
  location: geography.column(),
  outline: geometry.column().pipe(Column.nullable)
})
const renderer = Pg.Renderer.make()

test("PostGIS qualifies nested functions and binds coordinates, SRIDs and distances", () => {
  const center = geography.point(-73.9, 40.7)
  const query = Query.select({
    meters: geography.distance(places.location, center),
    inside: geometry.contains(places.outline, geometry.point(1, 2, 3857))
  }).pipe(Query.from(places), Query.where(geography.dWithin(places.location, center, 100)))
  const { sql, params } = renderer.render(query)
  expect(sql).toContain('"extensions"."st_distance"("places"."location", "extensions"."geography"("extensions"."st_point"(')
  expect(sql).toContain('"extensions"."st_contains"("places"."outline", "extensions"."st_point"(')
  expect(sql).toContain('where "extensions"."st_dwithin"("places"."location",')
  expect(params).toEqual([-73.9, 40.7, 4326, 1, 2, 3857, -73.9, 40.7, 4326, 100])
  expect(Query.analyze(query)).toMatchObject({ reads: ["places"], opaque: false, extensions: ["postgis"] })
  const shape = "POINT(0 0)'?"
  const bound = renderer.render(Query.select({ shape: geometry.asText(shape) }))
  expect(bound.sql).toContain('cast($1 as extensions.geometry)')
  expect(bound.params).toEqual([shape])
  const local = renderer.render(Query.select({ shape: Postgis.geometry.asText(shape) }))
  expect(local.sql).toContain('"st_astext"(cast($1 as geometry))')
})

test("PostGIS preserves spatial types in SQL and returns strings for standalone and nested results", () => {
  const ddl = Query.createTable(places)
  expect(renderer.render(ddl).sql).toContain('"location" extensions.geography not null, "outline" extensions.geometry')
  expect(Query.analyze(ddl).extensions).toEqual(["postgis"])
  const read = Query.select({
    location: places.location,
    nested: Pg.Jsonb.buildObject({ outline: places.outline })
  }).pipe(Query.from(places))
  const { sql } = renderer.render(read)
  expect(sql).toContain('("places"."location")::pg_catalog.text')
  expect(sql).toContain('("places"."outline")::pg_catalog.text')
  const matches = read.pipe(Query.where(Query.eq(places.location, "POINT(0 0)")))
  const accepts = Schema.is(Query.resultSchema(matches))
  expect(accepts({ location: "0101000020E610000000000000000000000000000000000000", nested: { outline: null } })).toBe(true)
})

test("PostGIS rejects invalid schemas, coordinates and mixed spatial operands before rendering", () => {
  expect(Postgis.make("My GIS").geometry.type().kind).toBe('"My GIS".geometry')
  for (const name of ["", "a\0b", "a".repeat(64), "é".repeat(32)]) {
    expect(() => Postgis.make(name)).toThrow(TypeError)
  }
  for (const value of [Infinity, NaN, 181, -181]) expect(() => geography.point(value, 0)).toThrow(RangeError)
  for (const value of [Infinity, NaN, 91, -91]) expect(() => geography.point(0, value)).toThrow(RangeError)
  expect(() => geography.point(180, -90)).not.toThrow()
  for (const srid of [-1, 1000000, 0.1]) expect(() => geometry.point(0, 0, srid)).toThrow(TypeError)
  expect(() => geometry.point(NaN, 0, 0)).toThrow(TypeError)
  expect(() => geometry.distance(places.location as never, places.outline)).toThrow(TypeError)
  expect(() => geography.dWithin(places.location, places.outline as never, 1)).toThrow(TypeError)
  expect(() => Postgis.geometry.asText(places.outline as never)).toThrow(TypeError)
})
