import { accessSegments, isExpression } from "./path-operation.js"
import { storedAstAtPath } from "./schema-path.js"
import type { AstBackedExpression } from "../query/dsl-expression-types.js"
import type { StoredOf, WithoutStoredJson } from "./storage.js"
import { makeExpression } from "../query/plan.js"
import type * as SchemaAST from "effect/SchemaAST"

import * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import * as JsonPath from "./path.js"
import type { JsonValueAtPath } from "./types.js"

const WrappedTypeId: unique symbol = Symbol.for("effect-qb/JsonPathAccess")

type JsonDb = Expression.DbType.Json<any, any>

type AnyJsonExpression = Expression.Scalar<
  any,
  JsonDb,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type JsonNullabilityOf<Output> =
  null extends Output
    ? Exclude<Output, null> extends never ? "always" : "maybe"
    : "never"

type IsAny<Value> = 0 extends (1 & Value) ? true : false

type SegmentTuple<Segments> = Segments extends readonly JsonPath.CanonicalSegment[]
  ? Segments
  : readonly JsonPath.CanonicalSegment[]

// Follow the same base chain as accessSegments, prepending each node's path.
// An erased base or segment tuple cannot establish an exact mutation target.
export type JsonAccessParts<
  Value,
  Acc extends readonly JsonPath.CanonicalSegment[] = readonly []
> = Value extends {
  readonly [ExpressionAst.TypeId]: ExpressionAst.JsonAccessNode<ExpressionAst.JsonAccessKind, infer Base, infer Segments>
}
  ? IsAny<Base> extends true ? readonly [Value, readonly JsonPath.CanonicalSegment[]]
    : number extends Segments["length"] ? readonly [Value, readonly JsonPath.CanonicalSegment[]]
    : JsonAccessParts<Base, readonly [...SegmentTuple<Segments>, ...Acc]>
  : readonly [Value, Acc]

export type JsonAccessRoot<Value> =
  JsonAccessParts<Value> extends readonly [infer Base, readonly JsonPath.CanonicalSegment[]]
    ? Base
    : Value

export type JsonAccessSegments<Value> =
  JsonAccessParts<Value> extends readonly [any, infer Segments extends readonly JsonPath.CanonicalSegment[]]
    ? Segments
    : readonly []

export type JsonAccessBase<Value> =
  JsonAccessRoot<Value> extends Expression.Any ? JsonAccessRoot<Value> : Value

type JsonPathOutput<
  Root,
  Segments extends readonly JsonPath.CanonicalSegment[],
  Operation extends string
> =
  JsonValueAtPath<Exclude<Root, null>, JsonPath.Path<Segments>, Operation> |
  (null extends Root ? null : never)

// Append the property to each complete path. Collecting roots and segments
// separately would allow an array's index to be applied to an object root.
type JsonAccessExpression<Parts> =
  Parts extends readonly [infer Root extends AnyJsonExpression, infer Segments extends readonly JsonPath.CanonicalSegment[]]
    ? WithJsonPathAccess<AstBackedExpression<
        JsonPathOutput<StoredOf<Root>, Segments, "json.get">,
        WithoutStoredJson<Expression.DbTypeOf<Root>>,
        JsonNullabilityOf<JsonPathOutput<StoredOf<Root>, Segments, "json.get">>,
        Expression.DbTypeOf<Root>["dialect"],
        Expression.KindOf<Root>,
        Expression.DependenciesOf<Root>,
        ExpressionAst.JsonAccessNode<
          JsonPath.IsExactPath<JsonPath.Path<Segments>> extends true ? "jsonPath" : "jsonTraverse",
          Root,
          Segments
        >
      >>
    : never

type JsonKeyAccess<
  Base extends AnyJsonExpression,
  Key extends string
> = JsonAccessExpression<JsonAccessParts<Base, readonly [JsonPath.KeySegment<Key>]>>

type JsonIndexAccess<
  Base extends AnyJsonExpression,
  Index extends number
> = JsonAccessExpression<JsonAccessParts<Base, readonly [JsonPath.IndexSegment<Index>]>>

type ReservedPathKey =
  | "pipe"
  | "then"
  | "toString"
  | "toJSON"
  | "valueOf"
  | "constructor"
  | "__proto__"
  | "prototype"
  | "inspect"
  | "schema"
  | "metadata"
  | "columns"
  | "name"

type KeysOfUnion<Value> = Value extends unknown ? keyof Value : never

type JsonObjectKey<Key> = Key extends string
  ? Key extends ReservedPathKey ? never :
    Key extends `${number}` ? never :
      Key
  : never

type TupleNumberKey<Key> = Key extends `${infer Index extends number}` ? Index : never

type JsonTupleAccessors<
  Base extends AnyJsonExpression,
  Runtime extends readonly unknown[]
> = {
  readonly [Key in Extract<keyof Runtime, `${number}`> as TupleNumberKey<Key>]: JsonIndexAccess<Base, TupleNumberKey<Key>>
} & {
  readonly [index: number]: JsonIndexAccess<Base, number>
}

type JsonArrayAccessors<
  Base extends AnyJsonExpression,
  Runtime extends readonly unknown[]
> = number extends Runtime["length"]
  ? {
      readonly [index: number]: JsonIndexAccess<Base, number>
    }
  : JsonTupleAccessors<Base, Runtime>

type JsonObjectAccessors<
  Base extends AnyJsonExpression,
  Runtime extends object
> = {
  readonly [Key in KeysOfUnion<Runtime> as JsonObjectKey<Key>]: JsonKeyAccess<Base, JsonObjectKey<Key>>
}

type JsonObjectPredicateKeys<Runtime> =
  Runtime extends readonly unknown[]
    ? never
    : Runtime extends object
      ? Extract<KeysOfUnion<Runtime>, string>
      : never

export type JsonObjectKeyOf<Value extends Expression.Any> =
  IsAny<StoredOf<Value>> extends true
    ? string
    : Exclude<StoredOf<Value>, null> extends infer Runtime
      ? string extends JsonObjectPredicateKeys<Runtime>
        ? string
        : JsonObjectPredicateKeys<Runtime>
      : never

type JsonPathAccessors<Base extends AnyJsonExpression> =
  IsAny<StoredOf<Base>> extends true ? {}
    : [Exclude<StoredOf<Base>, null>] extends [never] ? {}
      : Exclude<StoredOf<Base>, null> extends infer Runtime
        ? Runtime extends readonly unknown[]
          ? JsonArrayAccessors<Base, Runtime>
          : Runtime extends object
            ? JsonObjectAccessors<Base, Runtime>
            : {}
        : {}

export type WithJsonPathAccess<Value> = Value extends AnyJsonExpression
  ? Value & JsonPathAccessors<Value>
  : Value

const reservedKeys = new Set<string>([
  "pipe",
  "then",
  "toString",
  "toJSON",
  "valueOf",
  "constructor",
  "__proto__",
  "prototype",
  "inspect",
  "schema",
  "metadata",
  "columns",
  "name"
])

export const isJsonExpression = (value: unknown): value is AnyJsonExpression => {
  if (!isExpression(value)) {
    return false
  }
  const dbType = value[Expression.TypeId].dbType as { readonly kind?: string; readonly variant?: string }
  return dbType.kind === "json" || dbType.kind === "jsonb" || dbType.variant === "json" || dbType.variant === "jsonb"
}

const isWrapped = (value: object): boolean =>
  (value as { readonly [WrappedTypeId]?: true })[WrappedTypeId] === true

// JavaScript passes both doc[1] and doc["1"] to the proxy as "1". Only
// integers on arrays are indexes. Object aggregates have no column schema.
const objectShape = (ast: SchemaAST.AST | undefined): boolean =>
  ast?._tag === "Objects" || (ast?._tag === "Union" && ast.types.some(objectShape))

const isObjectExpression = (base: Expression.Any, path: readonly JsonPath.CanonicalSegment[]): boolean => {
  const node = (base as { readonly [ExpressionAst.TypeId]?: ExpressionAst.Any })[ExpressionAst.TypeId]
  // Conversions and value windows preserve the stored object's keys.
  if ((node?.kind === "jsonToJson" || node?.kind === "jsonToJsonb" || node?.kind === "window" ||
    node?.kind === "jsonStripNulls") && node.value) return isObjectExpression(node.value, path)
  if (node?.kind === "coalesce") return node.values.some(value => isObjectExpression(value, path))
  if (node?.kind === "case") return isObjectExpression(node.else, path) ||
    node.branches.some(branch => isObjectExpression(branch.then, path))
  if (!path.length && node) {
    if (node.kind === "jsonBuildObject" || (node.kind === "function" && node.collection === "object")) return true
    if (node.kind === "literal") return node.value !== null && typeof node.value === "object" && !Array.isArray(node.value)
    if ((node.kind === "jsonMerge" || node.kind === "jsonConcat") && node.left && node.right) {
      // SQLite patches use the right shape. Other dialects concatenate arrays
      // when either operand isn't an object.
      return isObjectExpression(node.right, path) &&
        (base[Expression.TypeId].dialect === "sqlite" || isObjectExpression(node.left, path))
    }
    if ("base" in node && node.base) return isObjectExpression(node.base, path)
  }
  const schema = base[Expression.TypeId].runtimeSchema
  return schema !== undefined && objectShape(storedAstAtPath(schema.ast, path))
}

const jsonAccessKind = (
  segments: readonly JsonPath.CanonicalSegment[]
): ExpressionAst.JsonAccessKind =>
  segments.every((segment) => segment.kind === "key" || segment.kind === "index")
    ? segments.length === 1 ? "jsonGet" : "jsonPath"
    : "jsonTraverse"

const makePathExpression = (
  value: AnyJsonExpression,
  property: string
): AnyJsonExpression => {
  const { base, segments } = accessSegments(value)
  const index = Number(property)
  // An index must round-trip without losing digits or the sign of "-0".
  segments.push(Number.isSafeInteger(index) && String(index) === property && !isObjectExpression(base, segments)
    ? JsonPath.index(index) : JsonPath.key(property))
  const { dbType, dialect, kind, dependencies, nullability } = (base as AnyJsonExpression)[Expression.TypeId]
  return withJsonPathAccess(makeExpression(
    {
      dbType, dialect, kind, dependencies,
      runtime: undefined,
      // SQL path access may find no value even on a non-null document.
      nullability: nullability === "always" ? "always" : "maybe"
    },
    {
      kind: jsonAccessKind(segments),
      base,
      segments
    } satisfies ExpressionAst.JsonAccessNode<ExpressionAst.JsonAccessKind, any, any>
  ) as AnyJsonExpression)
}

const pathProxyHandler: ProxyHandler<AnyJsonExpression> = {
  get(target, property, receiver) {
    if (property === WrappedTypeId) return true
    if (typeof property === "symbol" || Reflect.has(target, property) || reservedKeys.has(property)) {
      return Reflect.get(target, property, receiver)
    }
    return makePathExpression(target, property)
  }
}

export const withJsonPathAccess = <Value>(value: Value): WithJsonPathAccess<Value> => {
  if (!isJsonExpression(value) || isWrapped(value)) {
    return value as WithJsonPathAccess<Value>
  }
  return new Proxy(value, pathProxyHandler) as unknown as WithJsonPathAccess<Value>
}
