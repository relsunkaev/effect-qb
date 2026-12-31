import { isArray, isComposite, isDomain } from "../../internal/datatypes/guards.js"
import type { FamilyOfDbType } from "../../internal/datatypes/lookup.js"
import type * as Ast from "../../internal/expression-ast.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "../../internal/json/path-access.js"
import type { AstBackedExpression } from "../../internal/query/dsl-expression-types.js"
import type { JsonOutputOfInput } from "../../internal/query/dsl-json-types.js"
import { makeDialectLiteral } from "../../internal/query/literal.js"
import * as Query from "../../internal/query/plan.js"
import { nullableKey } from "../../internal/query/object-aggregate-key.js"
import { isJsonDbType } from "../../internal/runtime/driver-value-mapping.js"
import * as Scalar from "../../internal/scalar.js"
import { postgresDatatypes } from "../datatypes/index.js"
import { profile } from "../internal/profile.js"
import type { PgType } from "../internal/routine.js"

type Input = Scalar.Scalar<unknown, PgType, Scalar.Nullability, "standard" | "postgres", "scalar", string>
type Args = readonly [Input] | readonly [Input, Input]
type Name = "array_agg" | "string_agg" | "json_agg" | "jsonb_agg" | "json_object_agg" | "jsonb_object_agg"

type ResultDb<N extends Name, Db extends PgType> =
  N extends "array_agg" ? Scalar.DbType.Array<"postgres", Db, `${Db["kind"]}[]`>
  : N extends "string_agg" ? ReturnType<typeof postgresDatatypes.text>
  : Scalar.DbType.Json<"postgres", N extends `jsonb${string}` ? "jsonb" : "json">

type Element<V extends Input, Runtime> = Runtime | (Scalar.NullabilityOf<V> extends "never" ? never : null)
type Output<N extends Name, A extends Args> =
  N extends "array_agg" ? readonly Element<A[0], Scalar.RuntimeOf<A[0]>>[]
  : N extends "string_agg" ? string
  : A extends readonly [Input, infer V extends Input] ? Readonly<Record<string, Element<V, JsonOutputOfInput<V>>>>
  : readonly Element<A[0], JsonOutputOfInput<A[0]>>[]

/** PostgreSQL returns SQL NULL for an empty collection. Array elements retain their codecs. */
export interface CollectionExpression<N extends Name, A extends Args> extends AstBackedExpression<
  Output<N, A>, ResultDb<N, Scalar.DbTypeOf<A[0]>>, "maybe", "postgres", "aggregate", Query.TupleDependencies<A>,
  Ast.FunctionCallNode<N, A> & { readonly aggregateCall: true; readonly readOnly: true }
> {}

type NonArray<V extends Input> =
  Extract<FamilyOfDbType<Scalar.DbTypeOf<V>>, "array" | "null"> extends never ? unknown : never
type JsonInput<V extends Input> = NonArray<V> & (
  Extract<Scalar.DbTypeOf<V>, { readonly runtime: "bytes" }> extends never ? unknown : never
)
type Key = Scalar.Scalar<unknown, PgType, "never", "standard" | "postgres", "scalar", string>
type KeyInput<K extends Key> =
  Extract<FamilyOfDbType<Scalar.DbTypeOf<K>>, "json" | "array" | "record" | "null"> extends never ? unknown : never
type TextInput<V extends Input> = FamilyOfDbType<Scalar.DbTypeOf<V>> extends "text" ? unknown : never
type Separator<D extends string | Input> = D extends Input ? D : AstBackedExpression<
  D, ReturnType<typeof postgresDatatypes.text>, "never", "postgres", "scalar", never, Ast.LiteralNode<D>
>

const base = (db: Scalar.DbType.Any): Scalar.DbType.Any => isDomain(db) ? base(db.base) : db

const collect = <N extends Name, const A extends Args>(
  name: N, args: A, result: PgType | undefined, checkObjectKey?: typeof nullableKey
): CollectionExpression<N, A> => {
  for (const value of args) {
    const state = value?.[Scalar.TypeId]
    if (!state || state.kind !== "scalar" || !["standard", "postgres"].includes(state.dialect) ||
      !["standard", "postgres"].includes(state.dbType.dialect)) {
      throw new TypeError(`${name} expects scalar PostgreSQL expressions`)
    }
    const db = base(state.dbType)
    if (isArray(db) || db.kind === "null" || (name === "string_agg" && db.family !== "text")) {
      throw new TypeError(`Unsupported ${name} input type: ${db.kind}`)
    }
  }
  const first = args[0][Scalar.TypeId]
  const element = first.driverValueMapping ? { ...first.dbType, driverValueMapping: first.driverValueMapping } : first.dbType
  const object = name === "json_object_agg" || name === "jsonb_object_agg"
  if (object && (first.nullability !== "never" || isComposite(base(element)) || isJsonDbType(element))) {
    throw new TypeError(`${name} requires a non-null scalar key`)
  }
  if (name.startsWith("json") && base(args.at(-1)![Scalar.TypeId].dbType).runtime === "bytes") {
    throw new TypeError("Encode binary values as text before aggregating them into JSON")
  }
  const dbType = result ?? { dialect: "postgres", kind: `${element.kind}[]`, element }
  return Query.makeExpression({
    runtime: undefined as unknown as Output<N, A>,
    dbType: dbType as ResultDb<N, Scalar.DbTypeOf<A[0]>>,
    dialect: "postgres", kind: "aggregate", nullability: "maybe",
    dependencies: Query.mergeManyDependencies(args)
  }, {
    kind: "function", name, args, aggregateCall: true as const, readOnly: true as const,
    // Only the object constructors require a proof against the final join scope.
    ...(checkObjectKey && { checkObjectKey }),
    collection: name === "array_agg" ? "array" : name === "string_agg" ? undefined : object ? "object" : "json"
  })
}

/** Collect decoded scalar values, including SQL NULL elements, into a native PostgreSQL array. */
export const arrayAgg = <V extends Input>(value: V & NonArray<NoInfer<V>>): CollectionExpression<"array_agg", readonly [V]> =>
  collect("array_agg", [value], undefined)

/** Collect stored values into a JSON array, without decoding whole-column codecs. */
export const jsonAgg = <V extends Input>(value: V & JsonInput<NoInfer<V>>):
  WithJsonPathAccess<CollectionExpression<"json_agg", readonly [V]>> =>
  withJsonPathAccess(collect<"json_agg", readonly [V]>("json_agg", [value], postgresDatatypes.json()))

/** Collect stored values into a JSONB array. */
export const jsonbAgg = <V extends Input>(value: V & JsonInput<NoInfer<V>>):
  WithJsonPathAccess<CollectionExpression<"jsonb_agg", readonly [V]>> =>
  withJsonPathAccess(collect<"jsonb_agg", readonly [V]>("jsonb_agg", [value], postgresDatatypes.jsonb()))

/** Build a JSON object. Keys must remain non-null after any outer joins. */
export const jsonObjectAgg = <K extends Key, V extends Input>(key: K & KeyInput<NoInfer<K>>, value: V & JsonInput<NoInfer<V>>):
  WithJsonPathAccess<CollectionExpression<"json_object_agg", readonly [K, V]>> =>
  withJsonPathAccess(collect<"json_object_agg", readonly [K, V]>("json_object_agg", [key, value], postgresDatatypes.json(), nullableKey))

/** Build a JSONB object. Keys must remain non-null after any outer joins. */
export const jsonbObjectAgg = <K extends Key, V extends Input>(key: K & KeyInput<NoInfer<K>>, value: V & JsonInput<NoInfer<V>>):
  WithJsonPathAccess<CollectionExpression<"jsonb_object_agg", readonly [K, V]>> =>
  withJsonPathAccess(collect<"jsonb_object_agg", readonly [K, V]>("jsonb_object_agg", [key, value], postgresDatatypes.jsonb(), nullableKey))

/** Concatenate non-null text inputs with a bound delimiter or text expression. */
export const stringAgg = <V extends Input, const D extends string | Input>(
  value: V & TextInput<NoInfer<V>>, delimiter: D & (D extends Input ? TextInput<D> : unknown)
): CollectionExpression<"string_agg", readonly [V, Separator<D>]> => {
  const separator = typeof delimiter === "string" ? makeDialectLiteral(profile, delimiter) : delimiter
  return collect("string_agg", [value, separator as Separator<D>], postgresDatatypes.text())
}
