import * as Schema from "effect/Schema"
import { ddlType } from "../internal/column.js"
import * as Scalar from "../internal/scalar.js"
import * as Ast from "../internal/expression-ast.js"
import { makeExpression } from "../internal/query/plan.js"
import { withMetadata } from "./internal/extension-expression.js"
import type { BoundedNumber, IntegerInRange } from "../internal/literal-number.js"
import { type IdentifierInput, qualify, type Qualified } from "./internal/schema-identifier.js"
import { type as Type } from "../standard/type.js"
import { define, type Inputs, type PgType, type Routine, type RoutineExpression } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { type as Pg, type DefinedType } from "./type.js"

// Consumers can export inferred calls from this entry point alone.
export type { DbType } from "../internal/scalar.js"
export type { RoutineExpression }
export type { DefinedTypeBase } from "./type.js"

type Spatial<S extends string, K extends "geometry" | "geography"> = DefinedType<
  Qualified<S, K>, typeof Schema.String, "postgis"
> & { readonly exactStringEquality: false }
type Geom<S extends string> = Spatial<S, "geometry">
type Geog<S extends string> = Spatial<S, "geography">
type Float = ReturnType<typeof Pg.float8>
type Int = ReturnType<typeof Pg.int4>
type Bool = ReturnType<typeof Pg.bool>
type Text = ReturnType<typeof Type.text>
type Fn<S extends string, N extends string, P extends readonly PgType[], R extends PgType> =
  Routine<P, R, N extends "st_distance" ? "maybe" : "propagate", false, true, N, S, "postgis", string, "immutable">

type Coordinates = readonly [Float, Float, Int]
export type Call<S extends string, N extends string, P extends readonly PgType[], R extends PgType,
  Args extends readonly unknown[]> = RoutineExpression<
    Args, R, N extends "st_distance" ? "maybe" : "propagate", false, true, N, S, P, "postgis", string, "immutable"
  >

// Different subtypes and Z/M axes are legal in 2D comparisons. The strict
// variants only reject SRIDs known to be disjoint.
type Compare<S extends string, N extends string, P extends readonly PgType[], R extends PgType, Strict> =
  Strict extends true ? <const Args extends readonly unknown[]>(...args: Args & Inputs<P, false> &
    ([Srid<NoInfer<Args[0]>> & Srid<NoInfer<Args[1]>>] extends [never] ? never : unknown)
  ) => Call<S, N, P, R, Args>
  : Fn<S, N, P, R>

export interface KnownSrid<N extends number> {
  readonly [Scalar.TypeId]: { readonly runtime: N }
}

interface Operations<S extends string, T extends Geom<S> | Geog<S>, Strict = false> {
  readonly type: () => T
  readonly column: Strict extends true ? {
    (): ReturnType<T["column"]>
    <const R extends Reference>(
      reference: R & (IntegerInRange<NoInfer<R["srid"]>, 1, 999999> extends true ? unknown : never)
    ): ReturnType<WithReference<T, R>["column"]>
  } : T["column"]
  readonly asText: Fn<S, "st_astext", readonly [T], Text>
  readonly asGeoJSON: Fn<S, "st_asgeojson", readonly [T], Text>
  readonly srid: Strict extends true ? <const Args extends readonly unknown[]>(...args: Args & Inputs<readonly [T], false>) =>
    Call<S, "st_srid", readonly [T], Int, Args> & KnownSrid<Srid<Args[0]>>
    : Fn<S, "st_srid", readonly [T], Int>
  readonly intersects: Compare<S, "st_intersects", readonly [T, T], Bool, Strict>
  readonly dWithin: Compare<S, "st_dwithin", readonly [T, T, Float], Bool, Strict>
  /** Distance is NULL for empty shapes, even with two non-null inputs. */
  readonly distance: Compare<S, "st_distance", readonly [T, T], Float, Strict>
}

type WgsPoint<S extends string, R extends PgType> =
  <const X extends number, const Y extends number>(longitude: BoundedNumber<X, 180, true>, latitude: BoundedNumber<Y, 90, true>) =>
    Call<S, "geography", readonly [Geom<S>], R,
      readonly [Call<S, "st_point", Coordinates, Geom<S>, readonly [X, Y, 4326]>]>

export interface Geometry<S extends string> extends Operations<S, Geom<S>> {
  /** Coordinates and SRID. Assigning an SRID does not reproject the coordinates. */
  readonly point: Fn<S, "st_point", Coordinates, Geom<S>>
  readonly transform: Fn<S, "st_transform", readonly [Geom<S>, Int], Geom<S>>
  readonly contains: Fn<S, "st_contains", readonly [Geom<S>, Geom<S>], Bool>
}

export interface Geography<S extends string> extends Operations<S, Geog<S>> {
  /** A WGS84 point in degrees, longitude first. */
  readonly point: WgsPoint<S, Geog<S>>
  readonly fromGeometry: Fn<S, "geography", readonly [Geom<S>], Geog<S>>
}

export interface Postgis<S extends string> {
  readonly geometry: Geometry<S>
  readonly geography: Geography<S>
}

/** PostGIS 3.2+ types and functions in an installation schema or on the search path. */
export function make(): Postgis<"">
export function make<S extends string>(schema: IdentifierInput<S>): Postgis<S>
export function make<S extends string = "">(schema?: IdentifierInput<S>) {
  const common = {
    extension: "postgis", readOnly: true, nullability: "propagate", volatility: "immutable",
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

const subtypes = ["Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"] as const
const modifiers = { XY: "", XYZ: "Z", XYM: "M", XYZM: "ZM" } as const

/** The spatial type modifier PostgreSQL enforces when storing the column. */
export interface Reference {
  readonly srid: number
  readonly subtype: typeof subtypes[number]
  readonly dimensions: keyof typeof modifiers
}

type WithReference<T, R> = T & { readonly spatial: R }
type ReferenceFor<V> = V extends Scalar.Any
  ? Scalar.DbTypeOf<V> extends { readonly spatial: infer R } ? R : {}
  : {}
export type ReferenceOf<V extends Scalar.Any> = ReferenceFor<V>
type Srid<V> = ReferenceFor<V> extends { readonly srid: infer N extends number } ? N : number
type ReferenceId<N> = N extends number ? N : number
type PlanarPoint<N> = { readonly srid: ReferenceId<N>; readonly subtype: "Point"; readonly dimensions: "XY" }
type Transformed<V, N> = Omit<ReferenceFor<V>, "srid"> & { readonly srid: ReferenceId<N> }
type Geodetic<V, N extends number = Srid<V>> = Transformed<V, N extends 0 ? 4326 : N>
type ValidSrid<N> = IntegerInRange<Extract<NoInfer<N>, number>, 0, 999999> extends true ? unknown : never

export interface StrictPostgis<S extends string> {
  readonly geometry: Operations<S, Geom<S>, true> & {
    readonly point: <const Args extends readonly unknown[]>(
      ...args: Args & Inputs<Coordinates, false> & ValidSrid<Args[2]>
    ) => Call<S, "st_point", Coordinates, WithReference<Geom<S>, PlanarPoint<Args[2]>>, Args>
    readonly transform: <const Args extends readonly unknown[]>(
      ...args: Args & Inputs<readonly [Geom<S>, Int], false> & ValidSrid<Args[1]>
    ) => Call<S, "st_transform", readonly [Geom<S>, Int],
      WithReference<Geom<S>, Transformed<Args[0], Args[1]>>, Args>
    readonly contains: Compare<S, "st_contains", readonly [Geom<S>, Geom<S>], Bool, true>
  }
  readonly geography: Operations<S, Geog<S>, true> & {
    readonly point: WgsPoint<S, WithReference<Geog<S>, PlanarPoint<4326>>>
    readonly fromGeometry: <const Args extends readonly unknown[]>(
      ...args: Args & Inputs<readonly [Geom<S>], false>
    ) => Call<S, "geography", readonly [Geom<S>], WithReference<Geog<S>, Geodetic<Args[0]>>, Args>
  }
}

const reference = (value: unknown): Partial<Reference> => {
  if (typeof value !== "object" || value === null || !(Scalar.TypeId in value)) return {}
  const db = (value as Scalar.Any)[Scalar.TypeId].dbType
  return "spatial" in db ? db.spatial as Partial<Reference> : {}
}

type SpatialCall = (...args: never) => Scalar.Any & { readonly [Ast.TypeId]: Ast.Any }
const compare = (fn: SpatialCall) => (...args: unknown[]) => {
  const a = reference(args[0]).srid
  const b = reference(args[1]).srid
  if (a !== undefined && b !== undefined && a !== b) throw new RangeError("PostGIS SRIDs must match")
  return Reflect.apply(fn, undefined, args)
}

const annotated = (fn: SpatialCall, describe: (args: unknown[]) => Partial<Reference>) => (...args: unknown[]) =>
  withMetadata(Reflect.apply(fn, undefined, args), { spatial: describe(args) })

/** Preserve known reference information and reject comparisons between different SRIDs. */
export function strict(): StrictPostgis<"">
export function strict<S extends string>(schema: IdentifierInput<S>): StrictPostgis<S>
export function strict(schema?: string): unknown {
  const { geometry, geography } = schema === undefined ? make() : make(schema)
  const shared = (api: typeof geometry | typeof geography) => ({
    column(ref?: Reference) {
      if (ref === undefined) return api.column()
      const { srid, subtype, dimensions } = ref
      if (!Number.isInteger(srid) || srid < 1 || srid > 999999 || !subtypes.includes(subtype) ||
          typeof dimensions !== "string" || !Object.hasOwn(modifiers, dimensions)) {
        throw new TypeError("Invalid PostGIS spatial reference")
      }
      const type = { ...api.type(), spatial: { srid, subtype, dimensions } }
      return type.column().pipe(ddlType<string>(`${type.kind}(${subtype}${modifiers[dimensions]},${srid})`))
    },
    srid(...args: unknown[]) {
      const result = Reflect.apply(api.srid, undefined, args)
      const srid = reference(args[0]).srid
      return srid === undefined ? result : makeExpression({
        ...result[Scalar.TypeId], runtimeSchema: Schema.Literal(srid)
      }, result[Ast.TypeId])
    },
    intersects: compare(api.intersects),
    dWithin: compare(api.dWithin),
    distance: compare(api.distance)
  })
  return {
    geometry: {
      ...geometry,
      ...shared(geometry),
      point: annotated(geometry.point, args => ({
        subtype: "Point", dimensions: "XY", srid: typeof args[2] === "number" ? args[2] : undefined
      })),
      transform: annotated(geometry.transform, args => ({
        ...reference(args[0]), srid: typeof args[1] === "number" ? args[1] : undefined
      })),
      contains: compare(geometry.contains)
    },
    geography: {
      ...geography,
      ...shared(geography),
      point: annotated(geography.point, () => ({ subtype: "Point", dimensions: "XY", srid: 4326 })),
      fromGeometry: annotated(geography.fromGeometry, args => {
        const ref = reference(args[0])
        return { ...ref, srid: ref.srid === 0 ? 4326 : ref.srid }
      })
    }
  }
}
