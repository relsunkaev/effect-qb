import * as Schema from "effect/Schema"
import type { IntegerInRange } from "../internal/literal-number.js"
import { ddlType } from "../internal/column.js"
import type { StoredJson } from "../internal/json/storage.js"
import { normalizeDbValue } from "../internal/runtime/normalize.js"
import * as Scalar from "../internal/scalar.js"
import { type IdentifierInput, qualify, type Qualified } from "./internal/schema-identifier.js"
import { define, type Inputs, type Routine, type RoutineExpression } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { binary } from "./operator.js"
import { define as defineType, type DefinedType } from "./type.js"
import { postgresDatatypes as Pg } from "./datatypes/index.js"

export interface Embedding<S extends string, N extends number | undefined = number | undefined>
  extends DefinedType<Qualified<S, "vector">, Schema.Codec<readonly number[], string>, "vector"> {
  readonly dimensions: N
}

type Dimension<N extends number> = N & (IntegerInRange<NoInfer<N>, 1, 16000> extends true ? unknown : never)

type Length<A> = A extends readonly unknown[] ? A["length"]
  : A extends Scalar.Any ? Scalar.DbTypeOf<A> extends { readonly dimensions: infer N extends number } ? N : number
  : number

type Operands<S extends string> = readonly [Embedding<S>, Embedding<S>]
type Score = ReturnType<typeof Pg.float8> & StoredJson<number | "NaN" | "Infinity" | "-Infinity">
type Distance<S extends string, Name extends string> = <const Args extends Inputs<Operands<S>, false>>(
  ...args: Args & ([Length<Args[0]> & Length<Args[1]>] extends [0] ? never : unknown)
) => RoutineExpression<Args, Score, "propagate", false, true, Name, S, Operands<S>, "vector", string, "immutable">

export interface Vector<S extends string> {
  readonly type: () => Embedding<S, undefined>
  readonly column: {
    (): ReturnType<Embedding<S, undefined>["column"]>
    <N extends number>(dimensions: Dimension<N>): ReturnType<Embedding<S, N>["column"]>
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

const element = /*#__PURE__*/ (() => Schema.Number.check(Schema.makeFilter(n => {
  const f = Math.fround(n)
  return Number.isFinite(f) && (f !== 0 || n === 0)
})))()

// The extension accumulates in single precision. Large finite coordinates can
// overflow a distance, and the cosine distance to a zero vector is NaN.
const score = /*#__PURE__*/ (() => ({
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
}))()

const length = (value: unknown) => {
  if (Array.isArray(value)) return value.length
  if (typeof value === "object" && value !== null && Scalar.TypeId in value) {
    const db = (value as Scalar.Any)[Scalar.TypeId].dbType
    if ("dimensions" in db) return db.dimensions
  }
}

const checked = <S extends string, Name extends string>(
  run: Routine<Operands<S>, Score, "propagate", false, true, Name, S, "vector", string, "immutable">
): Distance<S, Name> =>
  ((...args: Inputs<Operands<S>, false>) => {
    const a = length(args[0])
    const b = length(args[1])
    if (a !== undefined && b !== undefined && a !== b) throw new RangeError("Vector dimensions must match")
    return run<Inputs<Operands<S>, false>>(...args)
  }) as Distance<S, Name>

const storage = <S extends string = "">(schema?: IdentifierInput<S>) => {
  const witness = <N extends number | undefined>(dimensions: N): Embedding<S, N> => Object.assign(defineType({
    name: qualify(schema, "vector"),
    extension: "vector",
    schema: Schema.fromJsonString(Schema.Array(element).check(Schema.isBetweenLength(dimensions ?? 1, dimensions ?? 16000))),
    // PostgreSQL drivers may request the extension's opaque binary format.
    driverValueMapping: { selectSql: projectText }
  }), { dimensions })
  const vector = witness(undefined)

  function column(): ReturnType<Embedding<S, undefined>["column"]>
  function column<N extends number>(dimensions: N): ReturnType<Embedding<S, N>["column"]>
  function column(dimensions?: number) {
    if (dimensions === undefined) return vector.column()
    if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16000) {
      throw new RangeError("Expected an integer from 1 to 16000 for vector dimensions")
    }
    return witness(dimensions).column().pipe(ddlType<string>(`${vector.kind}(${dimensions})`))
  }

  return { vector, column }
}

const operators = <S extends string = "">(vector: Embedding<S>, schema?: IdentifierInput<S>) => {
  const common = {
    ...(schema === undefined ? {} : { schema }),
    extension: "vector",
    readOnly: true,
    volatility: "immutable",
    nullability: "propagate"
  } as const
  const operands = { ...common, left: vector, right: vector, result: score }

  return {
    l2Distance: () => checked(binary({ ...operands, operator: "<->" })),
    l1Distance: () => checked(binary({ ...operands, operator: "<+>" })),
    cosineDistance: () => checked(binary({ ...operands, operator: "<=>" })),
    negativeInnerProduct: () => checked(binary({ ...operands, operator: "<#>" })),
    innerProduct: () => checked(define({ ...common, name: "inner_product", parameters: [vector, vector], returns: score }))
  }
}

const classNames = () => ({
  l2: "vector_l2_ops",
  l1: "vector_l1_ops",
  cosine: "vector_cosine_ops",
  innerProduct: "vector_ip_ops"
} as const)

/** Dense pgvector storage and nearest-neighbor operators, optionally schema-qualified. */
export function make(): Vector<"">
export function make<S extends string>(schema: IdentifierInput<S>): Vector<S>
export function make<S extends string = "">(schema?: IdentifierInput<S>): Vector<S> {
  const { vector, column } = storage<S>(schema)
  const ops = operators<S>(vector, schema)
  const names = classNames()
  return {
    type: () => vector,
    column,
    l2Distance: ops.l2Distance(),
    l1Distance: ops.l1Distance(),
    cosineDistance: ops.cosineDistance(),
    negativeInnerProduct: ops.negativeInnerProduct(),
    innerProduct: ops.innerProduct(),
    operatorClass: {
      l2: qualify(schema, names.l2),
      l1: qualify(schema, names.l1),
      cosine: qualify(schema, names.cosine),
      innerProduct: qualify(schema, names.innerProduct)
    }
  }
}

const defaults = /*#__PURE__*/ storage()
const ops = /*#__PURE__*/ (() => operators<"">(defaults.vector))()

export const type: Vector<"">["type"] = () => defaults.vector
export const column: Vector<"">["column"] = /*#__PURE__*/ (() => defaults.column)()
export const l2Distance: Vector<"">["l2Distance"] = /*#__PURE__*/ ops.l2Distance()
export const l1Distance: Vector<"">["l1Distance"] = /*#__PURE__*/ ops.l1Distance()
export const cosineDistance: Vector<"">["cosineDistance"] = /*#__PURE__*/ ops.cosineDistance()
export const negativeInnerProduct: Vector<"">["negativeInnerProduct"] = /*#__PURE__*/ ops.negativeInnerProduct()
export const innerProduct: Vector<"">["innerProduct"] = /*#__PURE__*/ ops.innerProduct()
export const operatorClass: Vector<"">["operatorClass"] = /*#__PURE__*/ classNames()
