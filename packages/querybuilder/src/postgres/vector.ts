import * as Schema from "effect/Schema"
import { ddlType } from "../internal/column.js"
import type { StoredJson } from "../internal/json/storage.js"
import { normalizeDbValue } from "../internal/runtime/normalize.js"
import * as Scalar from "../internal/scalar.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { define, type Inputs, type Routine, type RoutineExpression } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { binary } from "./operator.js"
import { type as Pg, type DefinedType } from "./type.js"

type Qualified<S extends string, Name extends string> = S extends "" ? Name : `${S}.${Name}`
export interface Embedding<S extends string, N extends number | undefined = number | undefined>
  extends DefinedType<Qualified<S, "vector">, Schema.Codec<readonly number[], string>> {
  readonly dimensions: N
}

type PositiveInteger<N extends number> = number extends N ? N
  : `${N}` extends "0" | `-${string}` ? never : `${N}` extends `${bigint}` ? N : never

type Length<A> = A extends readonly unknown[] ? A["length"]
  : A extends Scalar.Any ? Scalar.DbTypeOf<A> extends { readonly dimensions: infer N extends number } ? N : number
  : number

type Operands<S extends string> = readonly [Embedding<S>, Embedding<S>]
type Score = ReturnType<typeof Pg.float8> & StoredJson<number | "NaN" | "Infinity" | "-Infinity">
type Pair<S extends string, Args extends readonly unknown[]> = Args & Inputs<Operands<S>, false> &
  ([Length<Args[0]> & Length<Args[1]>] extends [0] ? never : unknown)
type Distance<S extends string, Name extends string> = <const Args extends readonly unknown[]>(
  ...args: Pair<S, Args>
) => RoutineExpression<Args, Score, "propagate", false, true, Name, S, Operands<S>>

export interface Vector<S extends string> {
  readonly type: () => Embedding<S, undefined>
  readonly column: {
    (): ReturnType<Embedding<S, undefined>["column"]>
    <N extends number>(dimensions: N & PositiveInteger<N>): ReturnType<Embedding<S, N>["column"]>
  }
  readonly l2Distance: Distance<S, "<->">
  readonly l1Distance: Distance<S, "<+>">
  readonly cosineDistance: Distance<S, "<=>">
  /** Use this operator in ascending ORDER BY for indexed maximum inner product. */
  readonly negativeInnerProduct: Distance<S, "<#>">
  readonly innerProduct: Distance<S, "inner_product">
  readonly operatorClass: {
    readonly l2: Qualified<S, "vector_l2_ops">
    readonly l1: Qualified<S, "vector_l1_ops">
    readonly cosine: Qualified<S, "vector_cosine_ops">
    readonly innerProduct: Qualified<S, "vector_ip_ops">
  }
}

const element = Schema.Number.check(Schema.makeFilter(n => {
  const f = Math.fround(n)
  return Number.isFinite(f) && (f !== 0 || n === 0)
}))

// The extension accumulates in single precision. Large finite coordinates can
// overflow a distance, and the cosine distance to a zero vector is NaN.
const score = {
  ...Pg.float8() as Score,
  // PostgreSQL stores non-finite floats as strings inside JSON.
  codec: Schema.Union([
    Schema.Number,
    Schema.Literals(["NaN", "Infinity", "-Infinity"]).pipe(Schema.decodeTo(Schema.NumberFromString))
  ]),
  driverValueMapping: {
    fromDriver(value: unknown, db: Scalar.DbType.Any) {
      if (typeof value === "number") return value
      if (value === "NaN" || value === "Infinity" || value === "-Infinity") return Number(value)
      return normalizeDbValue(db, value)
    }
  }
}

const length = (value: unknown) => {
  if (Array.isArray(value)) return value.length
  if (typeof value === "object" && value !== null && Scalar.TypeId in value) {
    const db = (value as Scalar.Any)[Scalar.TypeId].dbType
    if ("dimensions" in db) return db.dimensions
  }
}

const checked = <S extends string, Name extends string>(
  run: Routine<Operands<S>, Score, "propagate", false, true, Name, S>
): Distance<S, Name> =>
  ((...args: Inputs<Operands<S>, false>) => {
    const a = length(args[0])
    const b = length(args[1])
    if (a !== undefined && b !== undefined && a !== b) throw new RangeError("Vector dimensions must match")
    return run<Inputs<Operands<S>, false>>(...args)
  }) as Distance<S, Name>

/** Dense pgvector storage and nearest-neighbor operators, optionally schema-qualified. */
export function make(): Vector<"">
export function make<S extends string>(schema: NonEmptyStringInput<S>): Vector<S>
export function make<S extends string = "">(schema?: S): Vector<S> {
  const qualify = <Name extends string>(name: Name) =>
    (schema === undefined ? name : `${schema}.${name}`) as NonEmptyStringInput<Qualified<S, Name>>
  const witness = <N extends number | undefined>(dimensions: N): Embedding<S, N> => Object.assign(Pg.define({
    name: qualify("vector"),
    extension: "vector",
    schema: Schema.fromJsonString(Schema.Array(element).check(Schema.isBetweenLength(dimensions ?? 1, dimensions ?? 16000))),
    // PostgreSQL drivers may request the extension's opaque binary format.
    driverValueMapping: { selectSql: projectText }
  }), { dimensions })
  const vector = witness(undefined)
  const common = {
    ...(schema === undefined ? {} : { schema }),
    extension: "vector",
    readOnly: true,
    nullability: "propagate"
  } as const
  const operand: Embedding<S> = vector
  const operands = { ...common, left: operand, right: operand, result: score }

  function column(): ReturnType<Embedding<S, undefined>["column"]>
  function column<N extends number>(dimensions: N): ReturnType<Embedding<S, N>["column"]>
  function column(dimensions?: number) {
    if (dimensions === undefined) return vector.column()
    if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16000) {
      throw new RangeError("Expected an integer from 1 to 16000 for vector dimensions")
    }
    return witness(dimensions).column().pipe(ddlType<string>(`${vector.kind}(${dimensions})`))
  }

  return {
    type: () => vector,
    column,
    l2Distance: checked(binary({ ...operands, operator: "<->" })),
    l1Distance: checked(binary({ ...operands, operator: "<+>" })),
    cosineDistance: checked(binary({ ...operands, operator: "<=>" })),
    negativeInnerProduct: checked(binary({ ...operands, operator: "<#>" })),
    innerProduct: checked(define({ ...common, name: "inner_product", parameters: [operand, operand], returns: operands.result })),
    operatorClass: {
      l2: qualify("vector_l2_ops"),
      l1: qualify("vector_l1_ops"),
      cosine: qualify("vector_cosine_ops"),
      innerProduct: qualify("vector_ip_ops")
    }
  }
}

export const { type, column, l2Distance, l1Distance, cosineDistance, negativeInnerProduct, innerProduct, operatorClass } = make()
