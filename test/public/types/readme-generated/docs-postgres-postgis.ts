// Generated from docs/postgres-postgis.md.
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Postgis from "effect-qb/postgres/postgis"

const { geography, geometry } = Postgis.make("extensions")
const places = Table.make("places", {
  id: Column.int(),
  location: geography.column(),
  boundary: geometry.column().pipe(Column.nullable)
})

const nearby = (longitude: number, latitude: number, meters: number) => {
  const center = geography.point(longitude, latitude)
  const distance = geography.distance(places.location, center)
  return Query.select({
    id: places.id,
    location: geography.asText(places.location),
    distance
  }).pipe(
    Query.from(places),
    Query.where(geography.dWithin(places.location, center, meters)),
    Query.orderBy(distance)
  )
}

const { sql, params } = Pg.Renderer.make().render(nearby(-73.99, 40.75, 500))

const point = geometry.point(3, 4, 3857)
const containing = Query.select({ id: places.id }).pipe(
  Query.from(places),
  Query.where(geometry.contains(places.boundary, point))
)
const wgs84 = geography.fromGeometry(geometry.transform(point, 4326))

export {}
