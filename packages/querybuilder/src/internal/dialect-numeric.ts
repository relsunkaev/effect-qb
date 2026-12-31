import { literalNumber, type LiteralNumber } from "./coercion/number.js"
import type * as ExpressionAst from "./expression-ast.js"
import {
  makeExpression,
  mergeAggregationManyRuntime,
  mergeManyDependencies,
  type MergeAggregation,
  type MergeNullabilityTuple,
  type TupleDependencies
} from "./query/plan.js"
import * as Expression from "./scalar.js"
import { assertAggregateInput } from "./query/unary.js"

export type Input = Expression.Any | number

export type Literal<
  Value extends number,
  Db extends Expression.DbType.Any,
  Dialect extends string
> = Expression.Scalar<Value, Db, "never", Dialect, "scalar", never> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<Value>
}

export type AsExpression<
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string
> = Value extends Expression.Any
  ? Value
  : Literal<Extract<Value, number>, LiteralDb, Dialect>

export type DbTypeOfInput<
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string
> = Expression.DbTypeOf<AsExpression<Value, LiteralDb, Dialect>>

export type InputDialect<
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string
> = AsExpression<Value, LiteralDb, Dialect>[typeof Expression.TypeId]["dialect"]

export type DialectConstraint<
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string
> = Exclude<InputDialect<Value, LiteralDb, Dialect>, Dialect | "standard"> extends never
  ? unknown
  : {
      readonly __effect_qb_error__: "effect-qb: numeric expression is incompatible with this dialect"
      readonly __effect_qb_expression_dialect__: InputDialect<Value, LiteralDb, Dialect>
      readonly __effect_qb_target_dialect__: Dialect
    }

type BinaryValues<
  Left extends Input,
  Right extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string
> = readonly [
  AsExpression<Left, LiteralDb, Dialect>,
  AsExpression<Right, LiteralDb, Dialect>
]

export type BinaryNullability<
  Left extends Input,
  Right extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string
> = MergeNullabilityTuple<BinaryValues<Left, Right, LiteralDb, Dialect>>

// SQLite converts operands to integers before taking a remainder. Division
// keeps the fractional part, so only the former treats 0.5 as a zero divisor.
type ZeroLiteral<N extends number, Truncate extends boolean> =
  N extends 0 ? true : Truncate extends true
    ? `${N}` extends `${"" | "-"}0.${string}` | `${string}e-${string}` ? true : false
    : false

type ZeroPossibility<Value, Truncate extends boolean> =
  [LiteralNumber<Value>] extends [never] ? "possible"
    : number extends LiteralNumber<Value> ? "possible"
    : ZeroLiteral<LiteralNumber<Value>, Truncate> extends true ? "always"
    : true extends ZeroLiteral<LiteralNumber<Value>, Truncate> ? "possible" : "never"

/** Opt in to rejecting known-zero divisors at construction. SQL expressions
 * with unknown values keep each engine's native division semantics. */
export type DivisorPolicy<Value, Truncate extends boolean = false> =
  number extends LiteralNumber<Value> ? { readonly checked: true }
    : true extends ZeroLiteral<LiteralNumber<Value>, Truncate> ? never : { readonly checked: true }

export type ZeroDivisorNullability<
  Left extends Input,
  Right extends Input,
  LiteralDb extends Expression.DbType.Any,
  Dialect extends string,
  Truncate extends boolean = false
> = BinaryNullability<Left, Right, LiteralDb, Dialect> extends infer Nullable extends Expression.Nullability
  ? Nullable extends "always" ? "always"
    : ZeroPossibility<Right, Truncate> extends "always" ? "always"
      : ZeroPossibility<Right, Truncate> extends "possible" ? "maybe" : Nullable
  : never

export type BinaryResult<
  Left extends Input,
  Right extends Input,
  LiteralDb extends Expression.DbType.Any,
  ResultDb extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string,
  Operation extends "modulo" | "divide" = "modulo"
> = Expression.Scalar<
  Expression.RuntimeOfDbType<ResultDb>,
  ResultDb,
  Nullable,
  Dialect,
  MergeAggregation<
    Expression.KindOf<AsExpression<Left, LiteralDb, Dialect>>,
    Expression.KindOf<AsExpression<Right, LiteralDb, Dialect>>
  >,
  TupleDependencies<BinaryValues<Left, Right, LiteralDb, Dialect>>
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.BinaryNode<Operation>
}

export type RoundResult<
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  ResultDb extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string,
  WithScale extends boolean
> = Expression.Scalar<
  Expression.RuntimeOfDbType<ResultDb>,
  ResultDb,
  Nullable,
  Dialect,
  Expression.KindOf<AsExpression<Value, LiteralDb, Dialect>>,
  Expression.DependenciesOf<AsExpression<Value, LiteralDb, Dialect>>
> & {
  readonly [ExpressionAst.TypeId]: WithScale extends true
    ? ExpressionAst.FunctionCallNode<"round">
    : ExpressionAst.UnaryNode<"round">
}

// Keep the computed AST member on a named type so consumer declarations
// can reference a modified sum or average without importing our AST symbol.
export interface AggregateResult<
  Kind extends "sum" | "avg",
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  ResultDb extends Expression.DbType.Any,
  Dialect extends string
> extends Expression.Scalar<
  Expression.RuntimeOfDbType<ResultDb>,
  ResultDb,
  "maybe",
  Dialect,
  "aggregate",
  Expression.DependenciesOf<AsExpression<Value, LiteralDb, Dialect>>
> {
  readonly [ExpressionAst.TypeId]: ExpressionAst.UnaryNode<
    Kind,
    AsExpression<Value, LiteralDb, Dialect>
  >
}

const literal = <
  Value extends number,
  Db extends Expression.DbType.Any,
  Dialect extends string
>(
  value: Value,
  dbType: Db,
  dialect: Dialect
): Literal<Value, Db, Dialect> =>
  makeExpression({
    runtime: value,
    dbType,
    driverValueMapping: dbType.driverValueMapping,
    nullability: "never",
    dialect,
    kind: "scalar",
    dependencies: {}
  }, {
    kind: "literal",
    value
  })

const asExpression = <
  Value extends Input,
  Db extends Expression.DbType.Any,
  Dialect extends string
>(
  value: Value,
  literalDb: Db,
  dialect: Dialect
): AsExpression<Value, Db, Dialect> =>
  (typeof value === "number"
    ? literal(value, literalDb, dialect)
    : value) as AsExpression<Value, Db, Dialect>

export const binary = <
  Operation extends "modulo" | "divide",
  Left extends Input,
  Right extends Input,
  LiteralDb extends Expression.DbType.Any,
  ResultDb extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string
>(
  operation: Operation,
  left: Left,
  right: Right,
  options: {
    readonly dialect: Dialect
    readonly literalDb: LiteralDb
    readonly resultDb: ResultDb
    readonly checked?: boolean
    readonly nullability: Nullable
  }
): BinaryResult<Left, Right, LiteralDb, ResultDb, Nullable, Dialect, Operation> => {
  if (options.checked) {
    const n = literalNumber(right)
    if (n !== undefined && (operation === "modulo" && options.dialect === "sqlite" ? Math.trunc(n) : n) === 0) {
      throw new RangeError("Expected a non-zero divisor")
    }
  }
  const leftExpression = asExpression(left, options.literalDb, options.dialect)
  const rightExpression = asExpression(right, options.literalDb, options.dialect)
  const values = [leftExpression, rightExpression] as const
  return (makeExpression as any)({
    runtime: undefined,
    dbType: options.resultDb,
    driverValueMapping: options.resultDb.driverValueMapping,
    nullability: options.nullability,
    dialect: options.dialect,
    kind: mergeAggregationManyRuntime(values),
    dependencies: mergeManyDependencies(values)
  }, {
    kind: operation,
    left: leftExpression,
    right: rightExpression
  }) as BinaryResult<Left, Right, LiteralDb, ResultDb, Nullable, Dialect, Operation>
}

export const round = <
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  ScaleDb extends Expression.DbType.Any,
  ResultDb extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string,
  WithScale extends boolean
>(
  value: Value,
  scale: number | undefined,
  options: {
    readonly dialect: Dialect
    readonly literalDb: LiteralDb
    readonly scaleDb: ScaleDb
    readonly resultDb: ResultDb
    readonly nullability: Nullable
  }
): RoundResult<Value, LiteralDb, ResultDb, Nullable, Dialect, WithScale> => {
  const expression = asExpression(value, options.literalDb, options.dialect)
  if (scale === undefined) {
    return (makeExpression as any)({
      runtime: undefined,
      dbType: options.resultDb,
      driverValueMapping: options.resultDb.driverValueMapping,
      nullability: options.nullability,
      dialect: options.dialect,
      kind: expression[Expression.TypeId].kind,
      dependencies: expression[Expression.TypeId].dependencies
    }, {
      kind: "round",
      value: expression
    }) as RoundResult<Value, LiteralDb, ResultDb, Nullable, Dialect, WithScale>
  }
  if (!Number.isSafeInteger(scale)) {
    throw new Error("round scale must be a safe integer")
  }
  const scaleExpression = literal(scale, options.scaleDb, options.dialect)
  return (makeExpression as any)({
    runtime: undefined,
    dbType: options.resultDb,
    driverValueMapping: options.resultDb.driverValueMapping,
    nullability: options.nullability,
    dialect: options.dialect,
    kind: expression[Expression.TypeId].kind,
    dependencies: expression[Expression.TypeId].dependencies
  }, {
    kind: "function",
    name: "round",
    args: [expression, scaleExpression]
  }) as RoundResult<Value, LiteralDb, ResultDb, Nullable, Dialect, WithScale>
}

export const aggregate = <
  Kind extends "sum" | "avg",
  Value extends Input,
  LiteralDb extends Expression.DbType.Any,
  ResultDb extends Expression.DbType.Any,
  Dialect extends string
>(
  kind: Kind,
  value: Value,
  options: {
    readonly dialect: Dialect
    readonly literalDb: LiteralDb
    readonly resultDb: ResultDb
  }
): AggregateResult<Kind, Value, LiteralDb, ResultDb, Dialect> => {
  const expression = asExpression(value, options.literalDb, options.dialect)
  assertAggregateInput(expression)
  return (makeExpression as any)({
    runtime: undefined,
    dbType: options.resultDb,
    driverValueMapping: options.resultDb.driverValueMapping,
    nullability: "maybe",
    dialect: options.dialect,
    kind: "aggregate",
    dependencies: expression[Expression.TypeId].dependencies
  }, {
    kind,
    value: expression
  }) as AggregateResult<Kind, Value, LiteralDb, ResultDb, Dialect>
}

const inputNullability = (value: Input): Expression.Nullability =>
  typeof value === "number"
    ? "never"
    : value[Expression.TypeId].nullability

export const binaryInputNullability = (
  left: Input,
  right: Input
): Expression.Nullability => {
  const leftNullability = inputNullability(left)
  const rightNullability = inputNullability(right)
  if (leftNullability === "always" || rightNullability === "always") {
    return "always"
  }
  return leftNullability === "maybe" || rightNullability === "maybe"
    ? "maybe"
    : "never"
}

export const nullableForZeroDivisor = (
  left: Input,
  right: Input,
  truncate = false
): Expression.Nullability => {
  const merged = binaryInputNullability(left, right)
  if (merged === "always") {
    return "always"
  }
  const n = literalNumber(right)
  if (n !== undefined) return (truncate ? Math.trunc(n) : n) === 0 ? "always" : merged
  return "maybe"
}
