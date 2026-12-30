import { Column, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Postgis from "effect-qb/postgres/postgis"
import * as Sq from "effect-qb/sqlite"

export const { geometry, geography } = Postgis.make("extensions")
const places = Table.make("places", {
  location: geography.column(),
  outline: geometry.column().pipe(Column.nullable),
  longitude: Pg.Column.float8(),
  latitude: Pg.Column.float8().pipe(Column.nullable)
})
const local: "geometry" = Postgis.geometry.type().kind
const qualified: "extensions.geography" = geography.type().kind
const center = geography.point(-73.9, 40.7)
const fromColumns = geography.fromGeometry(geometry.point(places.longitude, places.latitude, 4326))
const nearby = Query.select({
  location: places.location,
  inside: geometry.contains(places.outline, geometry.point(3, 4, 3857)),
  srid: geography.srid(center),
  meters: geography.distance(places.location, center),
  nested: Pg.Jsonb.buildObject({ outline: places.outline }),
  matches: geography.intersects(places.location, center),
  coords: geography.asGeoJSON(fromColumns),
  missing: geometry.asText(null),
  transformed: geometry.asText(geometry.transform(places.outline, 4326))
}).pipe(Query.from(places), Query.where(geography.dWithin(places.location, center, 250)))
Pg.Renderer.make().render(nearby)
type Row = Query.ResultRow<typeof nearby>
const result: Row = {
  location: "0101", inside: null, srid: 4326, meters: null, nested: { outline: null },
  matches: true, coords: null, missing: null, transformed: null
}
const projected: {
  location: string; inside: boolean | null; srid: number; meters: number | null;
  nested: { outline: string | null }; matches: boolean; coords: string | null;
  missing: null; transformed: string | null
} = result
const equal = Query.select({ location: places.location }).pipe(
  Query.from(places), Query.where(Query.eq(places.location, "POINT(0 0)"))
)
const encoded: Query.ResultRow<typeof equal> = { location: "0101000020E610000000000000000000000000000000000000" }
// @ts-expect-error Empty input can produce SQL NULL even when both spatial columns are required.
const requiredDistance: number = result.meters
// @ts-expect-error A nullable latitude makes the constructed point nullable.
const requiredCoords: string = result.coords
// @ts-expect-error An ordinary text column is not a spatial expression.
geometry.asText(Query.column("p", Type.text()))
// @ts-expect-error Geographic and Cartesian distance units differ.
geography.distance(places.location, places.outline)
// @ts-expect-error An explicit transformation is required before using a geographic point as geometry.
geometry.contains(places.outline, center)
// @ts-expect-error Qualified and unqualified installations need not be the same.
Postgis.geography.asGeoJSON(places.location)
// @ts-expect-error A geodetic coordinate must be numeric.
geography.point("1", 2)
// @ts-expect-error The geometry constructor requires an explicit SRID.
geometry.point(1, 2)
// @ts-expect-error A radius must be numeric.
geography.dWithin(places.location, center, "250m")
// @ts-expect-error transform operates on geometry, not geography.
geometry.transform(places.location, 3857)
// @ts-expect-error A PostgreSQL spatial column expects text on insert.
Query.insert(places, { longitude: 1, location: [1, 2] })
// @ts-expect-error The nested construction still depends on places.
Pg.Renderer.make().render(Query.select({ value: fromColumns }))
// @ts-expect-error Spatial expressions require the PostgreSQL renderer even with literal coordinates.
Sq.Renderer.make().render(Query.select({ center }))
// @ts-expect-error Use make() for an unqualified installation.
Postgis.make("")
void [local, qualified, projected, encoded, requiredDistance, requiredCoords]
