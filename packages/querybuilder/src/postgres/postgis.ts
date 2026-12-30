import * as Schema from "effect/Schema"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { qualify, type Qualified } from "./internal/schema-identifier.js"
import { type as Type } from "../standard/type.js"
import { define, type PgType, type Routine, type RoutineExpression } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { type as Pg, type DefinedType } from "./type.js"

type Spatial<S extends string, K extends "geometry" | "geography"> = DefinedType<
  Qualified<S, K>, typeof Schema.String
> & { readonly exactStringEquality: false }
type GeometryType<S extends string> = Spatial<S, "geometry">
type GeographyType<S extends string> = Spatial<S, "geography">
type Float = ReturnType<typeof Pg.float8>
type Int = ReturnType<typeof Pg.int4>
type Bool = ReturnType<typeof Pg.bool>
type Text = ReturnType<typeof Type.text>
type Fn<S extends string, N extends string, P extends readonly PgType[], R extends PgType> =
  Routine<P, R, "propagate", false, true, N, S>

interface Operations<S extends string, T extends GeometryType<S> | GeographyType<S>> {
  readonly type: () => T
  readonly column: T["column"]
  readonly asText: Fn<S, "st_astext", readonly [T], Text>
  readonly asGeoJSON: Fn<S, "st_asgeojson", readonly [T], Text>
  readonly srid: Fn<S, "st_srid", readonly [T], Int>
  readonly intersects: Fn<S, "st_intersects", readonly [T, T], Bool>
  readonly dWithin: Fn<S, "st_dwithin", readonly [T, T, Float], Bool>
  /** Distance is NULL for empty shapes, even with two non-null inputs. */
  readonly distance: Routine<readonly [T, T], Float, "maybe", false, true, "st_distance", S>
}

type Point<S extends string, X extends number, Y extends number> = RoutineExpression<
  readonly [X, Y, 4326], GeometryType<S>, "propagate", false, true, "st_point", S, readonly [Float, Float, Int]
>

export interface Geometry<S extends string> extends Operations<S, GeometryType<S>> {
  /** Coordinates and SRID. Assigning an SRID does not reproject the coordinates. */
  readonly point: Fn<S, "st_point", readonly [Float, Float, Int], GeometryType<S>>
  readonly transform: Fn<S, "st_transform", readonly [GeometryType<S>, Int], GeometryType<S>>
  readonly contains: Fn<S, "st_contains", readonly [GeometryType<S>, GeometryType<S>], Bool>
}

export interface Geography<S extends string> extends Operations<S, GeographyType<S>> {
  /** A WGS84 point in degrees, longitude first. */
  readonly point: <const X extends number, const Y extends number>(longitude: X, latitude: Y) =>
    RoutineExpression<readonly [Point<S, X, Y>], GeographyType<S>, "propagate", false, true, "geography", S, readonly [GeometryType<S>]>
  readonly fromGeometry: Fn<S, "geography", readonly [GeometryType<S>], GeographyType<S>>
}

export interface Postgis<S extends string> {
  readonly geometry: Geometry<S>
  readonly geography: Geography<S>
}

/** PostGIS 3.2+ types and functions in an installation schema or on the search path. */
export function make(): Postgis<"">
export function make<S extends string>(schema: NonEmptyStringInput<S>): Postgis<S>
export function make<S extends string = "">(schema?: S) {
  const common = {
    extension: "postgis", readOnly: true, nullability: "propagate",
    ...(schema === undefined ? {} : { schema })
  } as const
  const spatial = (kind: string) => Object.assign(Pg.define({
    name: qualify(schema, kind),
    schema: Schema.String,
    extension: "postgis",
    // PostGIS installs a geometry-to-JSON cast. Keep the driver's HEXEWKB
    // representation in JSON objects and arrays unless asGeoJSON is explicit.
    driverValueMapping: { selectSql: projectText, jsonSelectSql: projectText }
  }), { exactStringEquality: false as const })
  const geom = spatial("geometry")
  const geog = spatial("geography")
  const float = Pg.float8()
  const srid: Int = Object.assign(Pg.int4(), { codec: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999999 })) })
  const ops = (type: typeof geom) => ({
    type: () => type,
    column: () => type.column(),
    asText: define({ ...common, name: "st_astext", parameters: [type], returns: Type.text() }),
    asGeoJSON: define({ ...common, name: "st_asgeojson", parameters: [type], returns: Type.text() }),
    srid: define({ ...common, name: "st_srid", parameters: [type], returns: Pg.int4() }),
    intersects: define({ ...common, name: "st_intersects", parameters: [type, type], returns: Pg.bool() }),
    dWithin: define({ ...common, name: "st_dwithin", parameters: [type, type, float], returns: Pg.bool() }),
    distance: define({ ...common, name: "st_distance", parameters: [type, type], returns: float, nullability: "maybe" })
  })
  const point = define({ ...common, name: "st_point", parameters: [float, float, srid], returns: geom })
  const fromGeometry = define({ ...common, name: "geography", parameters: [geom], returns: geog })
  return {
    geometry: {
      ...ops(geom),
      point,
      transform: define({ ...common, name: "st_transform", parameters: [geom, srid], returns: geom }),
      contains: define({ ...common, name: "st_contains", parameters: [geom, geom], returns: Pg.bool() })
    },
    geography: {
      ...ops(geog),
      fromGeometry,
      point(longitude: number, latitude: number) {
        if (!(Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
          Number.isFinite(latitude) && Math.abs(latitude) <= 90)) {
          throw new RangeError("Expected WGS84 longitude in [-180, 180] and latitude in [-90, 90]")
        }
        return fromGeometry(point(longitude, latitude, 4326))
      }
    }
  }
}

export const { geometry, geography } = make()
