import { accessSegments, isExpression } from "./path-operation.js"
import { storedAstAtPath } from "./schema-path.js"
import type { AstBackedExpression } from "../query/dsl-expression-types.js"
import type { StoredOf, WithoutStoredJson } from "./storage.js"
import { pipeArguments, type Pipeable } from "effect/Pipeable"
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

type JsonAccessAst<Value> = Value extends {
  readonly [ExpressionAst.TypeId]: infer Ast
} ? Ast : never

type JsonAccessParts<
  Value,
  Acc extends readonly JsonPath.CanonicalSegment[] = readonly [],
  Depth extends readonly unknown[] = []
> =
  Depth["length"] extends 8 ? readonly [Value, Acc] :
    [JsonAccessAst<Value>] extends [never]
      ? readonly [Value, Acc]
      : JsonAccessAst<Value> extends ExpressionAst.JsonAccessNode<ExpressionAst.JsonAccessKind, infer Base extends Expression.Any, infer Segments>
      ? JsonAccessParts<Base, readonly [...SegmentTuple<Segments>, ...Acc], readonly [...Depth, unknown]>
      : readonly [Value, Acc]

type JsonAccessRoot<Value> =
  JsonAccessParts<Value> extends readonly [infer Base, readonly JsonPath.CanonicalSegment[]]
    ? Base
    : Value

type JsonAccessSegments<Value> =
  JsonAccessParts<Value> extends readonly [any, infer Segments extends readonly JsonPath.CanonicalSegment[]]
    ? Segments
    : readonly []

type JsonAccessBase<Value> =
  JsonAccessRoot<Value> extends Expression.Any ? JsonAccessRoot<Value> : Value

type JsonPathOutput<
  Root,
  Segments extends readonly JsonPath.CanonicalSegment[],
  Operation extends string
> =
  JsonValueAtPath<Exclude<Root, null>, JsonPath.Path<Segments>, Operation> |
  (null extends Root ? null : never)

type JsonAccessExpression<
  Base extends AnyJsonExpression,
  Segments extends readonly JsonPath.CanonicalSegment[]
> = WithJsonPathAccess<
  AstBackedExpression<
    JsonPathOutput<StoredOf<JsonAccessBase<Base>>, Segments, "json.get">,
    WithoutStoredJson<Expression.DbTypeOf<JsonAccessBase<Base>>>,
    JsonNullabilityOf<JsonPathOutput<StoredOf<JsonAccessBase<Base>>, Segments, "json.get">>,
    Expression.DbTypeOf<JsonAccessBase<Base>>["dialect"],
    Expression.KindOf<JsonAccessBase<Base>>,
    Expression.DependenciesOf<JsonAccessBase<Base>>,
    ExpressionAst.JsonAccessNode<
      JsonPath.IsExactPath<JsonPath.Path<Segments>> extends true ? "jsonPath" : "jsonTraverse",
      JsonAccessBase<Base>,
      Segments
    >
  >
>

type JsonKeyAccess<
  Base extends AnyJsonExpression,
  Key extends string
> = JsonAccessExpression<Base, readonly [...JsonAccessSegments<Base>, JsonPath.KeySegment<Key>]>

type JsonIndexAccess<
  Base extends AnyJsonExpression,
  Index extends number
> = JsonAccessExpression<Base, readonly [...JsonAccessSegments<Base>, JsonPath.IndexSegment<Index>]>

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

const isJsonExpression = (value: unknown): value is AnyJsonExpression => {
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
  if (!path.length && (node?.kind === "jsonBuildObject" || (node?.kind === "function" && node.collection === "object"))) return true
  const schema = base[Expression.TypeId].runtimeSchema
  return schema !== undefined && objectShape(storedAstAtPath(schema.ast, path))
}

const jsonAccessKind = (
  segments: readonly JsonPath.CanonicalSegment[]
): ExpressionAst.JsonAccessKind =>
  segments.every((segment) => segment.kind === "key" || segment.kind === "index")
    ? segments.length === 1 ? "jsonGet" : "jsonPath"
    : "jsonTraverse"

const makeExpression = <
  Runtime,
  Db extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string,
  Kind extends Expression.ScalarKind,
  Deps extends Expression.BindingId,
  Ast extends ExpressionAst.Any
>(
  state: Expression.State<Runtime, Db, Nullable, Dialect, Kind, Deps>,
  ast: Ast
): Expression.Scalar<Runtime, Db, Nullable, Dialect, Kind, Deps> & {
  readonly [ExpressionAst.TypeId]: Ast
} => {
  const expression = Object.create(null) as Expression.Scalar<Runtime, Db, Nullable, Dialect, Kind, Deps> & {
    [ExpressionAst.TypeId]: Ast
    [Expression.TypeId]: Expression.State<Runtime, Db, Nullable, Dialect, Kind, Deps>
    pipe: Pipeable["pipe"]
  }
  Object.defineProperty(expression, "pipe", {
    configurable: true,
    writable: true,
    value: function(this: Pipeable) {
      return pipeArguments(expression, arguments)
    }
  })
  expression[Expression.TypeId] = state
  expression[ExpressionAst.TypeId] = ast
  return expression
}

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
    if (typeof property === "symbol") {
      return Reflect.get(target, property, receiver)
    }
    if (Reflect.has(target, property) || reservedKeys.has(property)) {
      return Reflect.get(target, property, receiver)
    }
    return makePathExpression(target, property)
  },
  has(target, property) {
    return Reflect.has(target, property)
  }
}

export const withJsonPathAccess = <Value>(value: Value): WithJsonPathAccess<Value> => {
  if (!isJsonExpression(value) || isWrapped(value)) {
    return value as WithJsonPathAccess<Value>
  }
  const proxy = new Proxy(value, pathProxyHandler) as unknown as WithJsonPathAccess<Value> & {
    [WrappedTypeId]: true
  }
  Object.defineProperty(proxy, WrappedTypeId, {
    configurable: false,
    value: true
  })
  return proxy
}
