import { jsonSchema } from "../runtime/schema.js"
import * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import * as Query from "../query/plan.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "./path-access.js"
import type { StoredJsonValueOf } from "./storage.js"
import type { JsonLiteralInput, JsonValue } from "./types.js"

export type JsonMergeDialect = "postgres" | "mysql" | "sqlite"
type Dialect = JsonMergeDialect
type Operand<D extends Dialect> = JsonLiteralInput | Expression.Scalar<
  unknown, Expression.DbType.Json<D | "standard", "json" | "jsonb">,
  Expression.Nullability, D | "standard", Expression.ScalarKind, Expression.BindingId
>

type AsArray<Value> = Value extends readonly unknown[] ? Value : readonly [Value]
type JoinArrays<Left, Right> = readonly [...AsArray<Left>, ...AsArray<Right>]
type NonArrayObject<Value> = Value extends object ? Value extends readonly unknown[] ? never : Value : never

type Field<Obj, Key> = Key extends keyof Obj ? Obj[Key] : undefined

type FieldResult<D extends Dialect, Left, Right, Depth extends readonly unknown[]> =
  Right extends undefined ? Left
    : D extends "sqlite"
      ? Right extends null ? undefined : MergeValues<D, Exclude<Left, undefined> | (undefined extends Left ? null : never), Right, Depth>
      : Left extends undefined ? Right
        : D extends "mysql" ? MergeValues<D, Left, Right, Depth> : Right

type Fields<D extends Dialect, Left, Right, Depth extends readonly unknown[]> = {
  [K in keyof Left | keyof Right]-?: FieldResult<D, Field<Left, K>, Field<Right, K>, Depth>
}

type RequiredFields<Values> = {
  readonly [K in keyof Values as undefined extends Values[K] ? never : K]: Values[K]
}

type OptionalFields<Values> = {
  readonly [K in keyof Values as undefined extends Values[K]
    ? Exclude<Values[K], undefined> extends never ? never : K
    : never]?: Exclude<Values[K], undefined>
}

type MergeObjects<D extends Dialect, Left, Right, Depth extends readonly unknown[]> =
  string extends keyof Left | keyof Right ? Readonly<Record<string, JsonValue>>
    : Fields<D, Left, Right, Depth> extends infer Merged
      ? RequiredFields<Merged> & OptionalFields<Merged>
      : never

type MergeValues<D extends Dialect, Left, Right, Depth extends readonly unknown[] = []> =
  Depth["length"] extends 12 ? JsonValue
    : unknown extends Right ? JsonValue
      : D extends "sqlite"
        ? Right extends unknown
          ? Right extends NonArrayObject<Right>
            ? unknown extends Left ? Readonly<Record<string, JsonValue>>
              : Left extends unknown
                ? MergeObjects<D, Left extends NonArrayObject<Left> ? Left : {}, Right, [...Depth, unknown]>
                : never
            : Right
          : never
        : unknown extends Left ? JsonValue
          : Left extends unknown
            ? Right extends unknown
              ? Left extends NonArrayObject<Left>
                ? Right extends NonArrayObject<Right>
                  ? MergeObjects<D, Left, Right, [...Depth, unknown]>
                  : JoinArrays<Left, Right>
                : JoinArrays<Left, Right>
              : never
            : never

export type JsonConversionInput<Value> =
  Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.JsonWrapNode<"jsonToJson" | "jsonToJsonb", infer Input> } ? Input : never

export type IsJsonNullConversion<D extends Dialect, Value> = [JsonConversionInput<Value>] extends [never] ? false
  : D extends "postgres"
    ? JsonConversionInput<Value> extends { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<any> } ? true : false
    : true

type JsonOf<D extends Dialect, Value, InputNullability extends Expression.Nullability> = Value extends Expression.Any
  ? IsJsonNullConversion<D, Value> extends true
    ? InputNullability extends "always" ? null
      : StoredJsonValueOf<Value> | (InputNullability extends "never" ? never : null)
    : StoredJsonValueOf<Value>
  : Value

export type JsonMergeValue<
  D extends Dialect,
  Left,
  Right,
  LeftInputNullability extends Expression.Nullability = Expression.NullabilityOf<JsonConversionInput<Left>>,
  RightInputNullability extends Expression.Nullability = Expression.NullabilityOf<JsonConversionInput<Right>>
> = MergeValues<D, JsonOf<D, Left, LeftInputNullability>, JsonOf<D, Right, RightInputNullability>>

export type JsonMergeNode<D extends Dialect, Left extends Expression.Any, Right extends Expression.Any> =
  ExpressionAst.JsonBinaryNode<ExpressionAst.JsonBinaryKind, Left, Right> & { readonly dialect: D }

type OperandExpression<Value> = Value extends Expression.Any ? Value
  : Expression.Scalar<Value, Expression.DbType.Json, "never", "standard", "scalar", never> &
    { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<Value> }

type OperandNullability<D extends Dialect, Value> = Value extends Expression.Any
  ? Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<any> } ? "never"
    : IsJsonNullConversion<D, Value> extends true ? "never" : Expression.NullabilityOf<Value>
  : "never"

type MergeNullability<D extends Dialect, Left, Right> =
  OperandNullability<D, Left> extends "always" ? "always"
    : OperandNullability<D, Right> extends "always" ? "always"
      : (OperandNullability<D, Left> | OperandNullability<D, Right>) extends "never" ? "never" : "maybe"

type OperandKind<Value> = Value extends Expression.Any ? Expression.KindOf<Value> : "scalar"
type OperandDependencies<Value> = Value extends Expression.Any ? Expression.DependenciesOf<Value> : never

type MergeExpression<D extends Dialect, Db extends Expression.DbType.Json<D, any>, Left, Right> = WithJsonPathAccess<
  ReturnType<typeof Query.makeExpression<
    JsonMergeValue<D, Left, Right>,
    Db,
    MergeNullability<D, Left, Right>,
    D,
    Query.MergeAggregation<OperandKind<Left>, OperandKind<Right>>,
    OperandDependencies<Left | Right>,
    JsonMergeNode<D, OperandExpression<Left>, OperandExpression<Right>>
  >>
>

export type JsonMergeOperator<D extends Dialect, Db extends Expression.DbType.Json<D, any>> =
  <const Left extends Operand<D>, const Right extends Operand<D>>(
    left: Left,
    right: Right
  ) => MergeExpression<D, Db, Left, Right>

const astOf = (expression: Expression.Any) =>
  (expression as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]

export const jsonMergeOperandNullability = (
  dialect: JsonMergeDialect,
  value: Expression.Any,
  nullabilityOf: (value: Expression.Any) => Expression.Nullability
): Expression.Nullability => {
  const ast = astOf(value)
  if (ast.kind === "literal") return "never"
  if ((ast.kind === "jsonToJson" || ast.kind === "jsonToJsonb") && ast.value !== undefined) {
    // MySQL and SQLite JSON conversion turns SQL NULL into a JSON value.
    if (dialect !== "postgres" || astOf(ast.value).kind === "literal") return "never"
    return nullabilityOf(ast.value)
  }
  return nullabilityOf(value)
}

/** Constructs the dialect-only operators over the same JSON literals used by its other helpers. */
export const makeJsonMerge = <D extends Dialect, Db extends Expression.DbType.Json<D, any>>(
  dialect: D,
  dbType: Db,
  literal: (value: JsonLiteralInput) => Expression.Any
) => (kind: "jsonMerge" | "jsonConcat"): JsonMergeOperator<D, Db> => <const Left extends Operand<D>, const Right extends Operand<D>>(
  left: Left,
  right: Right
): MergeExpression<D, Db, Left, Right> => {
  const toExpression = (value: Operand<D>): Expression.Any =>
    typeof value === "object" && value !== null && Expression.TypeId in value ? value : literal(value)
  const leftExpression = toExpression(left)
  const rightExpression = toExpression(right)
  const operands = [leftExpression, rightExpression] as const
  const nullabilityOf = (value: Expression.Any) => value[Expression.TypeId].nullability ?? "maybe"
  const nullability = Query.mergeNullabilityRuntime(
    jsonMergeOperandNullability(dialect, leftExpression, nullabilityOf),
    jsonMergeOperandNullability(dialect, rightExpression, nullabilityOf)
  )
  const ast = { kind, dialect, left: leftExpression, right: rightExpression } as
    JsonMergeNode<D, OperandExpression<Left>, OperandExpression<Right>>
  return withJsonPathAccess(Query.makeExpression<
    JsonMergeValue<D, Left, Right>,
    Db,
    MergeNullability<D, Left, Right>,
    D,
    Query.MergeAggregation<OperandKind<Left>, OperandKind<Right>>,
    OperandDependencies<Left | Right>,
    typeof ast
  >({
    runtime: undefined as unknown as JsonMergeValue<D, Left, Right>,
    dbType,
    dialect,
    nullability: nullability as MergeNullability<D, Left, Right>,
    kind: Query.mergeAggregationManyRuntime(operands) as Query.MergeAggregation<OperandKind<Left>, OperandKind<Right>>,
    dependencies: Query.mergeManyDependencies(operands)
  }, Object.assign(ast, { jsonSchema })))
}
