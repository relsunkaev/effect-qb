import { promoteDb, type PromotedBranch } from "./coercion/branch.js"
import { fitsInteger, literalNumber, type FitsInteger, type LiteralNumber } from "./coercion/number.js"
import * as Schema from "effect/Schema"

import { standardDatatypes } from "../standard/datatypes/index.js"
import type * as ExpressionAst from "./expression-ast.js"
import * as Expression from "./scalar.js"
import {
  makeExpression,
  mergeAggregationManyRuntime,
  mergeManyDependencies,
  mergeNullabilityManyRuntime,
  type MergeAggregation,
  type MergeNullabilityTuple,
  type NumericExpressionInput,
  type TupleDependencies,
  type TupleDialect
} from "./query/plan.js"

type NumberLiteral<Value extends number> = Expression.Scalar<
  Value,
  ReturnType<typeof standardDatatypes.real>,
  "never",
  "standard",
  "scalar",
  never
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<Value>
}

type AsExpression<Value extends NumericExpressionInput> =
  Value extends Expression.Any ? Value : NumberLiteral<Extract<Value, number>>

type DbOf<Value extends NumericExpressionInput> = Expression.DbTypeOf<AsExpression<Value>>

type LiteralResult<N extends number, Original extends Expression.DbType.Any, Other extends Expression.DbType.Any> =
  number extends N ? Original | Other : N extends unknown
    ? FitsInteger<N, Other["kind"]> extends true ? Other : PromotedBranch<Original | Other>
    : never

type BinaryDb<Left extends NumericExpressionInput, Right extends NumericExpressionInput> =
  [LiteralNumber<Left>] extends [never]
    ? [LiteralNumber<Right>] extends [never] ? PromotedBranch<DbOf<Left> | DbOf<Right>>
      : LiteralResult<LiteralNumber<Right>, DbOf<Right>, DbOf<Left>>
    : [LiteralNumber<Right>] extends [never] ? LiteralResult<LiteralNumber<Left>, DbOf<Left>, DbOf<Right>>
      : PromotedBranch<DbOf<Left> | DbOf<Right>>

export type BinaryResult<
  Kind extends Extract<ExpressionAst.BinaryKind, "add" | "subtract" | "multiply" | "divide">,
  Left extends NumericExpressionInput,
  Right extends NumericExpressionInput
> = Expression.Scalar<
  number,
  BinaryDb<Left, Right>,
  MergeNullabilityTuple<readonly [AsExpression<Left>, AsExpression<Right>]>,
  TupleDialect<readonly [AsExpression<Left>, AsExpression<Right>]>,
  MergeAggregation<Expression.KindOf<AsExpression<Left>>, Expression.KindOf<AsExpression<Right>>>,
  TupleDependencies<readonly [AsExpression<Left>, AsExpression<Right>]>
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.BinaryNode<Kind, AsExpression<Left>, AsExpression<Right>>
}

const numberLiteral = <const Value extends number>(value: Value): NumberLiteral<Value> =>
  makeExpression({
    runtime: value,
    dbType: standardDatatypes.real(),
    runtimeSchema: Schema.Number,
    nullability: "never",
    dialect: "standard",
    kind: "scalar",
    dependencies: {}
  }, {
    kind: "literal",
    value
  })

const toExpression = <Value extends NumericExpressionInput>(
  value: Value
): AsExpression<Value> =>
  (typeof value === "number" ? numberLiteral(value) : value) as AsExpression<Value>

// An in-range integer can use the column's integer operator. Keep fractions
// and wider numbers as floating parameters, even on the left of an operator.
const alignLiteral = (value: Expression.Any, other: Expression.Any): Expression.Any => {
  const n = literalNumber(value)
  const dbType = other[Expression.TypeId].dbType
  if (n === undefined || literalNumber(other) !== undefined || !fitsInteger(n, dbType.kind)) return value
  return makeExpression({ ...value[Expression.TypeId], dbType }, { kind: "literal", value: n })
}

const binary = <
  Kind extends Extract<ExpressionAst.BinaryKind, "add" | "subtract" | "multiply" | "divide">,
  Left extends NumericExpressionInput,
  Right extends NumericExpressionInput
>(
  kind: Kind,
  left: Left,
  right: Right
): BinaryResult<Kind, Left, Right> => {
  const lhs = toExpression(left)
  const rhs = toExpression(right)
  const leftExpression = alignLiteral(lhs, rhs)
  const rightExpression = alignLiteral(rhs, lhs)
  const dbType = promoteDb(leftExpression[Expression.TypeId].dbType, rightExpression[Expression.TypeId].dbType)
  const values = [leftExpression, rightExpression] as const
  return makeExpression({
    runtime: 0,
    dbType,
    runtimeSchema: Schema.Number,
    driverValueMapping: dbType.driverValueMapping,
    nullability: mergeNullabilityManyRuntime(values),
    dialect: values.find((value) => value[Expression.TypeId].dialect !== "standard")?.[Expression.TypeId].dialect ??
      leftExpression[Expression.TypeId].dialect,
    kind: mergeAggregationManyRuntime(values),
    dependencies: mergeManyDependencies(values)
  }, {
    kind,
    left: leftExpression,
    right: rightExpression
  }) as BinaryResult<Kind, Left, Right>
}

export const add = <Left extends NumericExpressionInput, Right extends NumericExpressionInput>(
  left: Left,
  right: Right
): BinaryResult<"add", Left, Right> => binary("add", left, right)

export const subtract = <Left extends NumericExpressionInput, Right extends NumericExpressionInput>(
  left: Left,
  right: Right
): BinaryResult<"subtract", Left, Right> => binary("subtract", left, right)

export const multiply = <Left extends NumericExpressionInput, Right extends NumericExpressionInput>(
  left: Left,
  right: Right
): BinaryResult<"multiply", Left, Right> => binary("multiply", left, right)

export const divide = <Left extends NumericExpressionInput, Right extends NumericExpressionInput>(
  left: Left,
  right: Right
): BinaryResult<"divide", Left, Right> => binary("divide", left, right)

export type UnaryResult<
  Kind extends Extract<ExpressionAst.UnaryKind, "abs" | "negate">,
  Value extends NumericExpressionInput,
  Nullable extends Expression.Nullability,
  ResultKind extends Expression.ScalarKind
> = Expression.Scalar<
  number,
  Expression.DbTypeOf<AsExpression<Value>>,
  Nullable,
  AsExpression<Value>[typeof Expression.TypeId]["dialect"],
  ResultKind,
  Expression.DependenciesOf<AsExpression<Value>>
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.UnaryNode<Kind, AsExpression<Value>>
}

const unary = <
  Kind extends Extract<ExpressionAst.UnaryKind, "abs" | "negate">,
  Value extends NumericExpressionInput,
  Nullable extends Expression.Nullability,
  ResultKind extends Expression.ScalarKind
>(
  kind: Kind,
  value: Value,
  nullability: Nullable,
  resultKind: ResultKind
): UnaryResult<Kind, Value, Nullable, ResultKind> => {
  const expression = toExpression(value)
  return makeExpression({
    runtime: 0,
    dbType: expression[Expression.TypeId].dbType,
    runtimeSchema: Schema.Number,
    driverValueMapping: expression[Expression.TypeId].driverValueMapping,
    nullability,
    dialect: expression[Expression.TypeId].dialect,
    kind: resultKind,
    dependencies: expression[Expression.TypeId].dependencies
  }, {
    kind,
    value: expression
  }) as UnaryResult<Kind, Value, Nullable, ResultKind>
}

export const abs = <Value extends NumericExpressionInput>(
  value: Value
): UnaryResult<"abs", Value, Expression.NullabilityOf<AsExpression<Value>>, Expression.KindOf<AsExpression<Value>>> => {
  const expression = toExpression(value)
  return unary("abs", value, expression[Expression.TypeId].nullability, expression[Expression.TypeId].kind) as never
}

export const negate = <Value extends NumericExpressionInput>(
  value: Value
): UnaryResult<"negate", Value, Expression.NullabilityOf<AsExpression<Value>>, Expression.KindOf<AsExpression<Value>>> => {
  const expression = toExpression(value)
  return unary("negate", value, expression[Expression.TypeId].nullability, expression[Expression.TypeId].kind) as never
}
