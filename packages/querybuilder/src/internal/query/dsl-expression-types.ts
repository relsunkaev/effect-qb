import type { RuntimeOfDbType } from "../coercion/analysis.js"
import type { CastTargetError,OperandCompatibilityError } from "../coercion/errors.js"
import type { CanCastDbType,CanCompareDbTypes,CanContainDbTypes,CanTextuallyCoerceDbType } from "../coercion/rules.js"
import type * as ExpressionAst from "../expression-ast.js"
import type { AssumePredicateStateTrue,PredicateStateFacts,PredicateStateFormula } from "../predicate/analysis.js"
import type { TrueFormula } from "../predicate/formula.js"
import type { FormulaOfPredicate } from "../predicate/normalize.js"
import type * as ProjectionAlias from "../projection-alias.js"
import type * as Plan from "../row-set.js"
import type * as Expression from "../scalar.js"
import type { SafeSqlIdentifierInput,SafeSqlIdentifierPathInput } from "../table-options.js"
import type * as QueryAst from "./ast.js"
import type { DialectLiteralExpression } from "./literal.js"
import type * as CoreQuery from "./plan.js"

/** Normalizes a generic scalar input into the expression form used internally. */
export type DialectAsExpression<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Value extends Expression.Any
  ? Value
  : DialectLiteralExpression<Extract<Value, CoreQuery.LiteralValue>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

export type ProjectionAliasedExpression<
  Value extends Expression.Any,
  Alias extends string
> = Value & {
  readonly [ProjectionAlias.TypeId]: ProjectionAlias.State<Alias>
}

/** Normalizes a generic string-capable input into the expression form used internally. */
export type DialectAsStringExpression<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Value extends Expression.Any
  ? Value
  : Value extends string
    ? DialectLiteralExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
    : never

/** Normalizes a numeric-clause input into the expression form used internally. */
export type DialectAsNumericExpression<
  Value extends CoreQuery.NumericExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Value extends Expression.Any
  ? Value
  : DialectLiteralExpression<Extract<Value, number>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

/** Database type carried by a dialect-specialized scalar input. */
export type DialectDbTypeOfInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Expression.DbTypeOf<DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type JoinPresenceFormula<
  Kind extends QueryAst.JoinKind,
  Predicate extends CoreQuery.PredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Kind extends "inner" | "left"
  ? FormulaOfPredicate<DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
  : TrueFormula

export type TextInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = CanTextuallyCoerceDbType<
  DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect
> extends true ? Value : OperandCompatibilityError<
    Operator,
    DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Dialect,
    "a text-compatible db type"
  >

export type CastTarget<
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any
> = Expression.DbType.Any

export type CastResult<
  Value extends CoreQuery.ExpressionInput,
  Target extends Expression.DbType.Any,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Expression.Scalar<
  RuntimeOfDbType<Target>,
  Target,
  Expression.NullabilityOf<DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  Dialect,
  CoreQuery.KindOf<DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  DependenciesOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.CastNode<
    DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Target
  >
}

export type CastInput<
  Value extends CoreQuery.ExpressionInput,
  Target extends Expression.DbType.Any,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CanCastDbType<
    DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Target,
    Dialect
  > extends true ? Target : CastTargetError<
    DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Target,
    Dialect
  >

export type ComparableGuard<
  Left extends CoreQuery.ExpressionInput,
  Right extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = 0 extends (1 & Left)
  ? true
  : 0 extends (1 & Right)
    ? true
    : DialectDbTypeOfInput<
  Left,
  Dialect,
  TextDb,
  NumericDb,
  BoolDb,
  TimestampDb,
  NullDb
> extends infer LeftDb extends Expression.DbType.Any
  ? DialectDbTypeOfInput<
    Right,
    Dialect,
    TextDb,
    NumericDb,
    BoolDb,
    TimestampDb,
    NullDb
  > extends infer RightDb extends Expression.DbType.Any
    ? CanCompareDbTypes<LeftDb, RightDb, Dialect> extends true
      ? true
      : OperandCompatibilityError<
        Operator,
        LeftDb,
        RightDb,
        Dialect,
        "the same db type family"
      >
    : never
  : never

export type TextGuard<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = CanTextuallyCoerceDbType<
  DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect
> extends true ? true : OperandCompatibilityError<
  Operator,
  DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect,
  "a text-compatible db type"
>

export type CastGuard<
  Value extends CoreQuery.ExpressionInput,
  Target extends Expression.DbType.Any,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CanCastDbType<
  DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Target,
  Dialect
> extends true ? true : CastTargetError<
  DialectDbTypeOfInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Target,
  Dialect
>

export type TextTupleGuard<
  Values extends readonly CoreQuery.ExpressionInput[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = Values extends readonly [infer Head extends CoreQuery.ExpressionInput, ...infer Tail extends readonly CoreQuery.ExpressionInput[]]
  ? Tail extends readonly []
    ? TextGuard<Head, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>
    : TextGuard<Head, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator> extends true
      ? TextTupleGuard<Tail, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>
      : TextGuard<Head, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>
  : true

export type ComparableTupleGuard<
  Values extends readonly CoreQuery.ExpressionInput[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = Values extends readonly [infer Head extends CoreQuery.ExpressionInput, ...infer Tail extends readonly CoreQuery.ExpressionInput[]]
  ? Tail extends readonly []
    ? true
    : ComparableGuard<Values[0], Head, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator> extends true
      ? ComparableTupleGuard<[Values[0], ...Tail], Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>
      : ComparableGuard<Values[0], Head, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>
  : true

export type ContainmentGuard<
  Left extends CoreQuery.ExpressionInput,
  Right extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = CanContainDbTypes<
  DialectDbTypeOfInput<Left, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  DialectDbTypeOfInput<Right, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect
> extends true ? true : OperandCompatibilityError<
  Operator,
  DialectDbTypeOfInput<Left, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  DialectDbTypeOfInput<Right, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect,
  "the same container kind"
>

export type ContainmentArgs<
  Left extends CoreQuery.ExpressionInput,
  Right extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = ContainmentGuard<Left, Right, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator> extends true
  ? readonly [left: Left, right: Right]
  : readonly [ContainmentGuard<Left, Right, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>]

export type TextArgs<
  Left extends CoreQuery.ExpressionInput,
  Right extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = readonly [
  left: Left & TextInput<NoInfer<Left>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>,
  right: Right & TextInput<NoInfer<Right>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>
]

export type MembershipArgs<
  Values extends readonly [CoreQuery.ExpressionInput, CoreQuery.ExpressionInput, ...CoreQuery.ExpressionInput[]],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Operator extends string
> = ComparableTupleGuard<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator> extends true
  ? Values
  : readonly [ComparableTupleGuard<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Operator>]

export type BetweenArgs<
  Value extends CoreQuery.ExpressionInput,
  Lower extends CoreQuery.ExpressionInput,
  Upper extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = ComparableGuard<
  Value,
  Lower,
  Dialect,
  TextDb,
  NumericDb,
  BoolDb,
  TimestampDb,
  NullDb,
  "between"
> extends true
  ? ComparableGuard<
      Value,
      Upper,
      Dialect,
      TextDb,
      NumericDb,
      BoolDb,
      TimestampDb,
      NullDb,
      "between"
    > extends true
      ? readonly [value: Value, lower: Lower, upper: Upper]
      : readonly [ComparableGuard<
          Value,
          Upper,
          Dialect,
          TextDb,
          NumericDb,
          BoolDb,
          TimestampDb,
          NullDb,
          "between"
        >]
  : readonly [ComparableGuard<
      Value,
      Lower,
      Dialect,
      TextDb,
      NumericDb,
      BoolDb,
      TimestampDb,
      NullDb,
      "between"
    >]

/** Dialect carried by a dialect-specialized scalar input. */
export type DialectOfDialectInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.DialectOf<DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Dependency map carried by a dialect-specialized scalar input. */
export type DependenciesOfDialectInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.DependenciesOf<DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Required source names carried by a dialect-specialized scalar input. */
export type RequiredFromDialectInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.RequiredFromDependencies<DependenciesOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Dialect carried by a dialect-specialized string input. */
export type DialectOfDialectStringInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.DialectOf<DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Dependency map carried by a dialect-specialized string input. */
export type DependenciesOfDialectStringInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.DependenciesOf<DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Intrinsic nullability carried by a dialect-specialized string input. */
export type NullabilityOfDialectStringInput<
  Value extends CoreQuery.ExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Expression.NullabilityOf<DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Dialect carried by a numeric-clause input after coercion. */
export type DialectOfDialectNumericInput<
  Value extends CoreQuery.NumericExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.DialectOf<DialectAsNumericExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Dependency map carried by a numeric-clause input after coercion. */
export type DependenciesOfDialectNumericInput<
  Value extends CoreQuery.NumericExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.DependenciesOf<DialectAsNumericExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Required source names carried by a numeric-clause input after coercion. */
export type RequiredFromDialectNumericInput<
  Value extends CoreQuery.NumericExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = CoreQuery.RequiredFromDependencies<DependenciesOfDialectNumericInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

/** Folds aggregation kinds across a tuple of expressions. */
export type MergeAggregationTuple<
  Values extends readonly Expression.Any[],
  Current extends Expression.ScalarKind = "scalar"
> = Values extends readonly [infer Head extends Expression.Any, ...infer Tail extends readonly Expression.Any[]]
  ? MergeAggregationTuple<Tail, CoreQuery.MergeAggregation<Current, CoreQuery.KindOf<Head>>>
  : Current

/** Result nullability for binary `coalesce(...)`. */
export type CoalesceNullability<
  Left extends Expression.Nullability,
  Right extends Expression.Nullability
> = Left extends "never"
  ? "never"
  : Right extends "never"
    ? "never"
    : Left extends "maybe"
      ? "maybe"
      : Right extends "maybe"
        ? "maybe"
        : "always"

/** Result nullability for variadic `coalesce(...)`. */
export type CoalesceNullabilityTuple<
  Values extends readonly Expression.Any[]
> = Values extends readonly [
  infer Head extends Expression.Any,
  ...infer Tail extends readonly Expression.Any[]
]
  ? Tail["length"] extends 0
    ? Expression.NullabilityOf<Head>
    : CoalesceNullability<Expression.NullabilityOf<Head>, CoalesceNullabilityTuple<Tail>>
  : "always"

/** Runtime type of variadic `coalesce(...)` after stripping null branches. */
export type CoalesceRuntimeTuple<
  Values extends readonly Expression.Any[]
> = Exclude<Expression.RuntimeOf<Values[number]>, null>

/** Normalized expression tuple for generic scalar operator inputs. */
export type DialectExpressionTuple<
  Values extends readonly CoreQuery.ExpressionInput[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  readonly [K in keyof Values]: DialectAsExpression<Values[K], Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
}

export type DialectExpressionArray<
  Values extends readonly CoreQuery.ExpressionInput[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> extends infer Tuple extends readonly Expression.Any[]
  ? Tuple
  : never

export type ExtractFunctionFieldInput<
  Value extends CoreQuery.ExpressionInput
> = Value extends string
  ? SafeSqlIdentifierInput<Value>
  : Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<infer Field extends string> }
    ? SafeSqlIdentifierInput<Field> extends never ? never : Value
  : never

export type GenericFunctionNameInput<Name extends string> =
  Name extends "current_date" | "extract" ? never : SafeSqlIdentifierPathInput<Name>

type FunctionCall<
  Dialect extends string,
  Name extends string,
  Inputs extends readonly CoreQuery.ExpressionInput[],
  Args extends readonly Expression.Any[] = {
    readonly [K in keyof Inputs]: Inputs[K] extends Expression.Any ? Inputs[K] : Expression.Scalar<Inputs[K], Expression.DbType.Any>
  }
> = AstBackedExpression<
  unknown,
  Expression.DbType.Any,
  "maybe",
  Dialect | CoreQuery.DialectOf<Extract<Inputs[number], Expression.Any>>,
  MergeAggregationTuple<Args>,
  CoreQuery.TupleDependencies<Args>,
  ExpressionAst.FunctionCallNode<Name, Args> & { readonly readOnly: Name extends "current_date" | "extract" ? true : false }
>

export type FunctionCallApi<Dialect extends string> = {
  (name: "current_date"): FunctionCall<Dialect, "current_date", []>
  <Field extends string, Source extends CoreQuery.ExpressionInput>(
    name: "extract",
    field: SafeSqlIdentifierInput<Field>,
    source: Source
  ): FunctionCall<Dialect, "extract", [Field, Source]>
  <Field extends Expression.Any, Source extends CoreQuery.ExpressionInput>(
    name: "extract",
    field: Field & ExtractFunctionFieldInput<Field>,
    source: Source
  ): FunctionCall<Dialect, "extract", [Field, Source]>
  <Name extends string, Args extends readonly CoreQuery.ExpressionInput[]>(
    name: GenericFunctionNameInput<Name>,
    ...args: Args
  ): FunctionCall<Dialect, Name, Args>
}

/** Normalized expression tuple for generic string operator inputs. */
export type DialectStringExpressionTuple<
  Values extends readonly CoreQuery.ExpressionInput[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  readonly [K in keyof Values]: DialectAsStringExpression<Values[K], Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
}

/** Names of sources already available to a plan. */
export type AvailableNames<Available extends Record<string, Plan.AnySource>> = Extract<keyof Available, string>

export type PlanPredicateStateAfterWhere<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.PredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = AssumePredicateStateTrue<
  CoreQuery.PredicateStateOfPlan<PlanValue>,
  DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
>

export type PlanAssumptionsAfterWhere<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.PredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = PredicateStateFormula<PlanPredicateStateAfterWhere<PlanValue, Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type PlanFactsAfterWhere<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.PredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = PredicateStateFacts<PlanPredicateStateAfterWhere<PlanValue, Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type PlanPredicateStateAfterHaving<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.HavingPredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = AssumePredicateStateTrue<
  CoreQuery.PredicateStateOfPlan<PlanValue>,
  DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
>

export type PlanAssumptionsAfterHaving<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.HavingPredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = PredicateStateFormula<PlanPredicateStateAfterHaving<PlanValue, Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type PlanFactsAfterHaving<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.HavingPredicateInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = PredicateStateFacts<PlanPredicateStateAfterHaving<PlanValue, Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type PlanPredicateStateAfterJoin<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.PredicateInput,
  Kind extends QueryAst.JoinKind,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Kind extends "inner"
  ? AssumePredicateStateTrue<
      CoreQuery.PredicateStateOfPlan<PlanValue>,
      DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
    >
  : CoreQuery.PredicateStateOfPlan<PlanValue>

export type PlanAssumptionsAfterJoin<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.PredicateInput,
  Kind extends QueryAst.JoinKind,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = PredicateStateFormula<PlanPredicateStateAfterJoin<PlanValue, Predicate, Kind, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type PlanFactsAfterJoin<
  PlanValue extends CoreQuery.Plan.Any,
  Predicate extends CoreQuery.PredicateInput,
  Kind extends QueryAst.JoinKind,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = PredicateStateFacts<PlanPredicateStateAfterJoin<PlanValue, Predicate, Kind, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>

export type ScalarSubqueryInput<
  PlanValue extends CoreQuery.Plan.Any,
  EngineDialect extends string
> = PlanValue & CoreQuery.DialectCompatibleNestedPlan<PlanValue, EngineDialect> & (
  CoreQuery.ScalarOutputOfPlan<PlanValue> extends never ? never : unknown
)

export type AstBackedExpression<
  Runtime,
  Db extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string,
  Aggregation extends Expression.ScalarKind,
  Dependencies extends Expression.BindingId,
  Ast extends ExpressionAst.Any
> = Expression.Scalar<
  Runtime,
  Db,
  Nullable,
  Dialect,
  Aggregation,
  Dependencies
> & {
  readonly [ExpressionAst.TypeId]: Ast
}

export type AppendDialectExpressionTuple<
  Current extends readonly Expression.Any[],
  More extends readonly CoreQuery.ExpressionInput[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = readonly [
  ...Current,
  ...DialectExpressionTuple<More, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
]

export type VariadicBooleanExpression<
  Kind extends "and" | "or",
  Values extends readonly Expression.Any[],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = AstBackedExpression<
  boolean,
  BoolDb,
  CoreQuery.BooleanNullability<Values>,
  CoreQuery.TupleDialect<Values>,
  MergeAggregationTuple<Values>,
  CoreQuery.TupleDependencies<Values>,
  ExpressionAst.VariadicNode<Kind, Values>
> & {
  pipe<More extends readonly [CoreQuery.BooleanExpressionInput, ...CoreQuery.BooleanExpressionInput[]]>(
    ...values: More
  ): VariadicBooleanExpression<
    Kind,
    AppendDialectExpressionTuple<Values, More, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Dialect,
    TextDb,
    NumericDb,
    BoolDb,
    TimestampDb,
    NullDb
  >
}

export type CaseBranch<
  Predicate extends Expression.Any = Expression.Any,
  Then extends Expression.Any = Expression.Any
> = {
  readonly when: Predicate
  readonly then: Then
}

export type CasePredicateUnion<Branches extends readonly CaseBranch[]> =
  Branches[number] extends CaseBranch<infer Predicate extends Expression.Any, any> ? Predicate : never

export type CaseResultUnion<Branches extends readonly CaseBranch[]> =
  Branches[number] extends CaseBranch<any, infer Then extends Expression.Any> ? Then : never

export type MergeAggregationUnion<Value extends Expression.Any> =
  Extract<CoreQuery.KindOf<Value>, "window"> extends never
    ? Extract<CoreQuery.KindOf<Value>, "aggregate"> extends never ? "scalar" : "aggregate"
    : "window"

export type CaseNullabilityOfUnion<Value extends Expression.Any> =
  Extract<Expression.NullabilityOf<Value>, "never"> extends never
    ? Extract<Expression.NullabilityOf<Value>, "maybe"> extends never ? "always" : "maybe"
    : Exclude<Expression.NullabilityOf<Value>, "never"> extends never ? "never" : "maybe"

export type CaseAstBranches<
  Branches extends readonly CaseBranch[]
> = {
  readonly [K in keyof Branches]: Branches[K] extends CaseBranch<infer Predicate extends Expression.Any, infer Then extends Expression.Any>
    ? ExpressionAst.CaseBranchNode<Predicate, Then>
    : never
} & readonly ExpressionAst.CaseBranchNode[]

export type CaseResults<Branches extends readonly CaseBranch[], Else extends Expression.Any> =
  CaseResultUnion<Branches> | Else

export type CaseInputs<Branches extends readonly CaseBranch[], Else extends Expression.Any> =
  CasePredicateUnion<Branches> | CaseResults<Branches, Else>

export type CaseExpression<Branches extends readonly CaseBranch[], Else extends Expression.Any> = AstBackedExpression<
  Expression.RuntimeOf<CaseResults<Branches, Else>> |
    (CaseNullabilityOfUnion<CaseResults<Branches, Else>> extends "never" ? never : null),
  Expression.DbTypeOf<CaseResults<Branches, Else>>,
  CaseNullabilityOfUnion<CaseResults<Branches, Else>>,
  CoreQuery.NormalizeDialect<CoreQuery.DialectOf<CaseInputs<Branches, Else>>>,
  MergeAggregationUnion<CaseInputs<Branches, Else>>,
  CoreQuery.DependenciesOf<CaseInputs<Branches, Else>>,
  ExpressionAst.CaseNode<CaseAstBranches<Branches>, Else>
>

export type CaseBuilder<
  Branches extends readonly [CaseBranch<any, any>, ...CaseBranch<any, any>[]],
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  when<Predicate extends CoreQuery.HavingPredicateInput, Then extends CoreQuery.ExpressionInput>(
    predicate: Predicate,
    result: Then
  ): CaseBuilder<
    [...Branches, CaseBranch<
      DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
      DialectAsExpression<Then, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
    >],
    Dialect,
    TextDb,
    NumericDb,
    BoolDb,
    TimestampDb,
    NullDb
  >
  else<Else extends CoreQuery.ExpressionInput>(
    fallback: Else
  ): CaseExpression<
    Branches,
    DialectAsExpression<Else, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  >
}

export type CaseStarter<
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  when<Predicate extends CoreQuery.HavingPredicateInput, Then extends CoreQuery.ExpressionInput>(
    predicate: Predicate,
    result: Then
  ): CaseBuilder<
    [CaseBranch<
      DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
      DialectAsExpression<Then, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
    >],
    Dialect,
    TextDb,
    NumericDb,
    BoolDb,
    TimestampDb,
    NullDb
  >
}

export type WindowPartitionInput = Expression.Scalar<
  any,
  Expression.DbType.Any,
  Expression.Nullability,
  string,
  "scalar",
  Expression.BindingId
>

export type WindowOrderInput = WindowPartitionInput

export type WindowOrderTermInput<Value extends WindowOrderInput = WindowOrderInput> = {
  readonly value: Value
  readonly direction?: CoreQuery.OrderDirection
}

export type NonEmptyWindowOrderTerms = readonly [
  WindowOrderTermInput,
  ...WindowOrderTermInput[]
]

export type OrderedWindowSpecInput<
  PartitionBy extends readonly WindowPartitionInput[] = readonly WindowPartitionInput[],
  OrderBy extends NonEmptyWindowOrderTerms = NonEmptyWindowOrderTerms
> = {
  readonly partitionBy?: PartitionBy
  readonly orderBy: OrderBy
  readonly frame?: never
}

export type WindowOrderExpressionTuple<
  Values extends readonly WindowOrderTermInput[]
> = {
  readonly [K in keyof Values]: Values[K] extends WindowOrderTermInput<infer Value extends WindowOrderInput> ? Value : never
} & readonly Expression.Any[]

export type WindowNodeOf<
  Kind extends ExpressionAst.WindowKind,
  Value extends Expression.Any | undefined,
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
> = ExpressionAst.WindowNode<
  Kind,
  Value,
  PartitionBy,
  {
    readonly [K in keyof OrderBy]: OrderBy[K] extends WindowOrderTermInput<infer OrderValue extends WindowOrderInput>
      ? ExpressionAst.WindowOrderByNode<OrderValue>
      : never
  } & readonly ExpressionAst.WindowOrderByNode[]
>

export type WindowDialectOf<
  Value extends Expression.Any,
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
> = CoreQuery.DialectOf<Value> | CoreQuery.TupleDialect<PartitionBy> | CoreQuery.TupleDialect<WindowOrderExpressionTuple<OrderBy>>

export type WindowDependenciesOf<
  Value extends Expression.Any,
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
> = CoreQuery.DependencyRecord<
  CoreQuery.RequiredFromDependencies<CoreQuery.DependenciesOf<Value>>
  | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<PartitionBy>>
  | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<WindowOrderExpressionTuple<OrderBy>>>
>

export type NumberWindowDialectOf<
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
> = CoreQuery.TupleDialect<PartitionBy> | CoreQuery.TupleDialect<WindowOrderExpressionTuple<OrderBy>>

export type NumberWindowDependenciesOf<
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
> = CoreQuery.DependencyRecord<
  CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<PartitionBy>>
  | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<WindowOrderExpressionTuple<OrderBy>>>
>

export type WindowedExpression<
  Value extends Expression.Any,
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
> = AstBackedExpression<
  Expression.RuntimeOf<Value>,
  Expression.DbTypeOf<Value>,
  Expression.NullabilityOf<Value>,
  WindowDialectOf<Value, PartitionBy, OrderBy>,
  "window",
  WindowDependenciesOf<Value, PartitionBy, OrderBy>,
  WindowNodeOf<"over", Value, PartitionBy, OrderBy>
>

export type RuntimeCaseBranch = {
  readonly when: Expression.Any
  readonly then: Expression.Any
}

export type QuantifiedComparisonOperator = "eq" | "neq" | "lt" | "lte" | "gt" | "gte"

export type BinaryPredicateExpression<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any,
  Left extends CoreQuery.ExpressionInput,
  Right extends CoreQuery.ExpressionInput,
  Kind extends ExpressionAst.BinaryKind,
  Nullability extends Expression.Nullability = "maybe",
  Aggregation extends Expression.ScalarKind = CoreQuery.MergeAggregation<
    Expression.KindOf<DialectAsExpression<Left, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
    Expression.KindOf<DialectAsExpression<Right, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>
  >
> = AstBackedExpression<
  boolean,
  ProfileBoolDb,
  Nullability,
  DialectOfDialectInput<Left, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb> | DialectOfDialectInput<Right, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
  Aggregation,
  CoreQuery.DependencyRecord<
    RequiredFromDialectInput<Left, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb> |
    RequiredFromDialectInput<Right, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>
  >,
  ExpressionAst.BinaryNode<
    Kind,
    DialectAsExpression<Left, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
    DialectAsExpression<Right, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>
  >
>

export type SubqueryPredicateExpression<
  ProfileBoolDb extends Expression.DbType.Any,
    Dialect extends string,
    Aggregation extends Expression.ScalarKind,
    Dependencies extends Expression.BindingId,
    Ast extends ExpressionAst.Any
  > = AstBackedExpression<
    boolean,
    ProfileBoolDb,
    "maybe",
    Dialect,
    Aggregation,
    Dependencies,
    Ast
  >

export type VariadicPredicateExpression<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any,
    Values extends readonly CoreQuery.ExpressionInput[],
    Kind extends ExpressionAst.VariadicKind
> = AstBackedExpression<
  boolean,
  ProfileBoolDb,
  "maybe",
  CoreQuery.TupleDialect<DialectExpressionTuple<Values, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
  MergeAggregationTuple<DialectExpressionTuple<Values, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
  CoreQuery.TupleDependencies<DialectExpressionTuple<Values, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
  ExpressionAst.VariadicNode<Kind, DialectExpressionTuple<Values, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>
>
