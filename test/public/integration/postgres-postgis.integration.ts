import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Postgis from "effect-qb/postgres/postgis"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostGIS measures projected and geographic distances outside the search path", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_postgis")
    yield* sql.unsafe("create extension if not exists postgis with schema qb_postgis")
    const [extension] = yield* sql.unsafe<{ name: string }>(
      "select nspname as name from pg_extension join pg_namespace on extnamespace = pg_namespace.oid where extname = 'postgis'"
    )
    yield* sql.unsafe("set local search_path = pg_catalog")
    const { geometry, geography } = Postgis.make(extension!.name)
    const places = Pg.Schema.make("qb_postgis").table("places", {
      id: Column.int(),
      location: geography.column(),
      outline: geometry.column().pipe(Column.nullable)
    })
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.createTable(places))
    yield* executor.execute(Query.insert(places, {
      id: 1, location: "SRID=4326;POINT(0 0)", outline: "SRID=3857;POLYGON((0 0,0 10,10 10,10 0,0 0))"
    }))
    yield* executor.execute(Query.insert(places, { id: 2, location: "POINT(1 0)", outline: null }))

    const read = executor.pipe(Pg.Executor.readOnly)
    const nearby = read.prepare(Statement.make({ origin: places.location }, ({ origin }) =>
      Query.select({
        id: places.id,
        meters: geography.distance(places.location, origin),
        intersects: geography.intersects(places.location, origin),
        inside: geometry.contains(places.outline, geometry.point(3, 4, 3857)),
        label: geography.asText(places.location)
      }).pipe(Query.from(places), Query.where(geography.dWithin(places.location, origin, 1000)))))
    expect(yield* nearby.execute({ origin: "POINT(0 0)" })).toEqual([
      { id: 1, meters: 0, intersects: true, inside: true, label: "POINT(0 0)" }
    ])
    expect(yield* nearby.execute({ origin: "POINT(1 0)" })).toEqual([
      { id: 2, meters: 0, intersects: true, inside: null, label: "POINT(1 0)" }
    ])

    const origin = geometry.point(0, 0, 3857)
    const target = geometry.point(3, 4, 3857)
    const [planar] = yield* read.execute(Query.select({
      distance: geometry.distance(origin, target),
      onRadius: geometry.dWithin(origin, target, 5),
      empty: geometry.distance(origin, "SRID=3857;POINT EMPTY"),
      projected: geometry.srid(geometry.transform(origin, 4326)),
      transformed: geometry.asText(geometry.transform(origin, 4326)),
      point: target,
      nested: Pg.Jsonb.buildObject({ point: target })
    }))
    expect(planar).toMatchObject({
      distance: 5, onRadius: true, empty: null, projected: 4326, transformed: "POINT(0 0)"
    })
    expect(planar!.point).toMatch(/^[0-9A-F]+$/)
    expect(planar!.nested.point).toBe(planar!.point)

    const source = Query.select({ location: places.location, outline: places.outline })
      .pipe(Query.from(places), Query.as("source"))
    const end = geography.point(1, 0)
    const [geodetic] = yield* read.execute(Query.select({
      value: source.location,
      nested: Pg.Jsonb.buildObject({ value: source.location }),
      srid: geography.srid(end),
      meters: geography.distance(source.location, end),
      geojson: geography.asGeoJSON(end),
      contains: geometry.intersects(source.outline, target)
    }).pipe(Query.from(source), Query.where(geography.dWithin(source.location, geography.point(0, 0), 1))))
    expect(geodetic!.value).toMatch(/^[0-9A-F]+$/)
    expect(geodetic!.nested.value).toBe(geodetic!.value)
    expect(geodetic!.srid).toBe(4326)
    expect(geodetic!.meters).toBeCloseTo(111319.49, 2)
    expect(JSON.parse(geodetic!.geojson)).toEqual({ type: "Point", coordinates: [1, 0] })
    expect(geodetic!.contains).toBe(true)
    yield* sql.unsafe("drop schema qb_postgis cascade")
  })))))
