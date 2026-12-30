# Find places within a radius

Install PostGIS 3.2 or later through a migration. This example uses the
`extensions` schema. Use `Postgis.make()` or import `geometry` and
`geography` directly when the extension is on the PostgreSQL search path.

```ts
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
```

`geography.point` takes WGS84 longitude and latitude in degrees and checks
their ranges. The query binds the coordinates and radius. A GiST index on
`location` can support the [radius filter](https://postgis.net/docs/ST_DWithin.html).
Distances on geography are in meters. An empty shape can produce a null distance.

## Work with a local coordinate system

`geometry` uses planar coordinates. Give `geometry.point(x, y, srid)` a spatial
reference identifier (SRID) that describes those coordinates. Use the same
SRID for both sides of a comparison. Distances use that system’s units.

```ts
const point = geometry.point(3, 4, 3857)
const containing = Query.select({ id: places.id }).pipe(
  Query.from(places),
  Query.where(geometry.contains(places.boundary, point))
)
const wgs84 = geography.fromGeometry(geometry.transform(point, 4326))
```

This assumes the boundaries use SRID 3857. [ST_Point](https://postgis.net/docs/ST_Point.html)
assigns the SRID. `geometry.transform` reprojects the coordinates.
Both families expose `srid`, `intersects`, `dWithin` and `distance`.

## Read and write shapes

Pass PostGIS input strings such as `"SRID=4326;POINT(-73.99 40.75)"` on insert.
PostgreSQL validates the shape. Direct selections and SQL-built JSON return
hexadecimal extended well-known binary (HEXEWKB) strings. For readable output,
use `asText` for well-known text or `asGeoJSON` for a GeoJSON string.
