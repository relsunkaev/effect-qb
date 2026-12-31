import type * as ExpressionAst from "./expression-ast.js"
import * as Expression from "./scalar.js"
import { toMutationValueExpression, windowInputs } from "./query/dsl-runtime.js"
import { expressionNode } from "./query/visitor.js"
import { expressionRuntimeSchema } from "./runtime/schema.js"
import {
  makeExpression,
  mergeManyDependencies,
  type MergeDialect,
  type MergeNullabilityTuple,
  type TupleDependencies,
  type TupleDialect
} from "./query/plan.js"
import { literal } from "../standard/internal/dsl.js"
import { validateWindowFrame, type WindowFrameConstraint } from "./window-frame.js"
import type { IntegerInRange } from "./literal-number.js"

export interface WindowOrderTerm<
  Value extends Expression.AggregateInput = Expression.AggregateInput
> {
  readonly value: Value
  readonly direction?: "asc" | "desc"
}

export interface WindowOrderSpec<
  PartitionBy extends readonly Expression.AggregateInput[] = readonly Expression.AggregateInput[],
  OrderBy extends readonly [WindowOrderTerm, ...WindowOrderTerm[]] =
    readonly [WindowOrderTerm, ...WindowOrderTerm[]]
> {
  readonly partitionBy?: PartitionBy
  readonly orderBy: OrderBy
  readonly frame?: never
}

export interface WindowSpec<
  PartitionBy extends readonly Expression.AggregateInput[] = readonly Expression.AggregateInput[],
  OrderBy extends readonly [WindowOrderTerm, ...WindowOrderTerm[]] =
    readonly [WindowOrderTerm, ...WindowOrderTerm[]]
> {
  readonly partitionBy?: PartitionBy
  readonly orderBy: OrderBy
  readonly frame?: ExpressionAst.WindowFrameNode<"rows" | "range">
}

type PartitionExpressions<Spec extends WindowSpec> =
  Spec["partitionBy"] extends readonly Expression.Any[] ? Spec["partitionBy"] : readonly []

type OrderExpression<Spec extends WindowSpec> =
  Spec["orderBy"][number] extends WindowOrderTerm<infer Value> ? Value : never

type SpecExpressions<Spec extends WindowSpec> = readonly [
  ...PartitionExpressions<Spec>,
  ...ReadonlyArray<OrderExpression<Spec>>
]

type WindowInputDialect<
  Value extends Expression.AggregateInput,
  Spec extends WindowSpec,
  Extra extends readonly Expression.Any[] = readonly []
> = TupleDialect<readonly [Value, ...SpecExpressions<Spec>, ...Extra]>

type WindowDialectConstraint<
  Dialect extends string,
  Value extends Expression.AggregateInput,
  Spec extends WindowSpec
> = Exclude<WindowInputDialect<Value, Spec>, Dialect | "standard"> extends never
  ? unknown
  : {
      readonly __effect_qb_error__: "effect-qb: window expression is incompatible with this dialect"
      readonly __effect_qb_expression_dialect__: WindowInputDialect<Value, Spec>
      readonly __effect_qb_target_dialect__: Dialect
    }

export type WindowResult<
  Kind extends Extract<ExpressionAst.WindowKind, "lag" | "lead" | "firstValue" | "lastValue">,
  Value extends Expression.AggregateInput,
  Spec extends WindowSpec,
  Nullable extends Expression.Nullability,
  Extra extends readonly Expression.Any[] = readonly [],
  Dialect extends string = WindowInputDialect<Value, Spec, Extra>,
  Default = never,
  Mode extends string = string
> = Expression.Scalar<
  Expression.RuntimeOf<Value>,
  Expression.DbTypeOf<Value>,
  Nullable,
  Dialect,
  "window",
  TupleDependencies<readonly [Value, ...SpecExpressions<Spec>, ...Extra]>
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.WindowNode<
    Kind,
    Value,
    PartitionExpressions<Spec>,
    readonly ExpressionAst.WindowOrderByNode<OrderExpression<Spec>>[]
  > & { readonly _default?: Default; readonly _offsetMode: Mode }
}

const normalizeSpec = <Spec extends WindowSpec>(spec: Spec, dialect: string) => {
  validateWindowFrame(spec.frame, spec.orderBy, dialect)
  return {
    partitionBy: spec.partitionBy ?? [],
    orderBy: spec.orderBy.map((term) => ({
      value: term.value,
      direction: term.direction ?? "asc"
    })),
    frame: spec.frame
  }
}

const rejectExplicitPortableFrame = (
  functionName: string,
  spec: WindowOrderSpec
): void => {
  if ((spec as WindowSpec).frame !== undefined) {
    throw new Error(
      `${functionName} does not accept an explicit frame on the portable Function API; use a dialect Function helper`
    )
  }
}

const windowExpression = <
  Kind extends Extract<ExpressionAst.WindowKind, "lag" | "lead" | "firstValue" | "lastValue">,
  Value extends Expression.AggregateInput,
  Spec extends WindowSpec,
  Nullable extends Expression.Nullability
>(
  kind: Kind,
  value: Value,
  spec: Spec,
  nullability: Nullable,
  options: {
    readonly offset?: Expression.Any
    readonly defaultValue?: Expression.Any
    readonly fallbackDialect?: string
  } = {}
): WindowResult<Kind, Value, Spec, Nullable> => {
  const normalized = normalizeSpec(spec, options.fallbackDialect ?? "standard")
  const { fallbackDialect, ...astOptions } = options
  const expressions = windowInputs([
    value,
    ...normalized.partitionBy,
    ...normalized.orderBy.map((term) => term.value),
    ...(options.offset === undefined ? [] : [options.offset]),
    ...(options.defaultValue === undefined ? [] : [options.defaultValue])
  ])
  return makeExpression({
    runtime: undefined as unknown as Expression.RuntimeOf<Value>,
    dbType: value[Expression.TypeId].dbType,
    runtimeSchema: value[Expression.TypeId].runtimeSchema,
    driverValueMapping: value[Expression.TypeId].driverValueMapping,
    nullability,
    dialect: expressions.find((entry) => entry[Expression.TypeId].dialect !== "standard")?.[Expression.TypeId].dialect ??
      fallbackDialect ??
      value[Expression.TypeId].dialect,
    kind: "window",
    dependencies: mergeManyDependencies(expressions)
  }, {
    kind: "window",
    function: kind,
    value,
    ...astOptions,
    ...normalized
  }) as never
}

export interface OffsetOptions<
  Value extends Expression.AggregateInput,
  Spec extends WindowOrderSpec,
  Default extends Expression.RuntimeOf<Value> = Expression.RuntimeOf<Value>
> {
  readonly spec: Spec
  readonly offset?: number
  readonly default?: Default
}

const windowDefault = (value: Expression.Any, fallback: unknown) => {
  const state = value[Expression.TypeId]
  // Expressions such as CASE, COALESCE and array_agg derive their codec
  // from their inputs. Encode defaults with the same codec used to read them.
  const runtimeSchema = expressionRuntimeSchema(value)
  return toMutationValueExpression(fallback, runtimeSchema && !state.runtimeSchema
    ? makeExpression({ ...state, runtimeSchema }, expressionNode(value))
    : value)
}

// A fallback is used only when the row is absent. It does not replace
// SQL NULL in a row which exists. Zero always refers to the current row.
type OffsetMode = "current" | "default" | "absent" | "optional"
type ResolvedMode<Mode extends OffsetMode, Default> = Mode extends "default"
  ? null extends Default ? "optional" : undefined extends Default ? "optional" : "default"
  : Mode extends "current" ? "current" : "optional"

type OffsetNullability<Value extends Expression.Any, Mode extends OffsetMode> =
  Mode extends "current" ? Expression.NullabilityOf<Value>
  : Mode extends "default" ? Expression.NullabilityOf<Value> extends "never" ? "never" : "maybe"
  : "maybe"

type OffsetOverload<Kind extends "lag" | "lead", Mode extends OffsetMode> = <
  Value extends Expression.AggregateInput,
  Spec extends WindowOrderSpec,
  const Default extends Expression.RuntimeOf<Value> = Expression.RuntimeOf<Value>,
  const Offset extends number = number
>(
  value: Value,
  options: OffsetOptions<Value, Spec, Mode extends "absent" ? never : Default> & {
    readonly offset?: Offset & (IntegerInRange<NoInfer<Offset>, 0, 9007199254740991> extends true ? unknown : never)
  } & (Mode extends "current" ? { readonly offset: 0 } : Mode extends "default" ? { readonly default: Default } : unknown)
) => WindowResult<
  Kind, Value, Spec, OffsetNullability<Value, ResolvedMode<Mode, Default>>, readonly [], WindowInputDialect<Value, Spec>,
  Mode extends "current" | "absent" ? never : Default,
  ResolvedMode<Mode, Default>
>

type OffsetFunction<Kind extends "lag" | "lead"> =
  OffsetOverload<Kind, "current"> & OffsetOverload<Kind, "default"> &
  OffsetOverload<Kind, "absent"> & OffsetOverload<Kind, "optional">

const offsetWindow = <Kind extends "lag" | "lead">(kind: Kind): OffsetFunction<Kind> => <
  Value extends Expression.AggregateInput, Spec extends WindowOrderSpec
>(value: Value, options: OffsetOptions<Value, Spec>) => {
  rejectExplicitPortableFrame(kind, options.spec)
  if (options.offset !== undefined && (!Number.isSafeInteger(options.offset) || options.offset < 0)) {
    throw new Error(`${kind} offset must be a non-negative safe integer`)
  }
  const mode = value[Expression.TypeId].nullability
  const nullability = options.offset === 0 ? mode
    : options.default != null && mode === "never" ? "never" : "maybe"
  return windowExpression(kind, value, options.spec, nullability, {
    ...(options.offset === undefined && options.default === undefined
      ? {}
      : { offset: literal(options.offset ?? 1) }),
    // The default occupies the same SQL value slot as the window input.
    ...(options.default === undefined ? {} : { defaultValue: windowDefault(value, options.default) })
  }) as never
}

/** Value from a preceding row in the ordered window. */
export const lag = /* @__PURE__ */ offsetWindow("lag")

/** Value from a following row in the ordered window. */
export const lead = /* @__PURE__ */ offsetWindow("lead")

/** First value in the portable default window frame. */
export const firstValue = <
  Value extends Expression.AggregateInput,
  Spec extends WindowOrderSpec
>(
  value: Value,
  spec: Spec
): WindowResult<"firstValue", Value, Spec, Expression.NullabilityOf<Value>> => {
  rejectExplicitPortableFrame("firstValue", spec)
  return windowExpression("firstValue", value, spec, value[Expression.TypeId].nullability)
}

/** Last value in the portable default window frame. */
export const lastValue = <
  Value extends Expression.AggregateInput,
  Spec extends WindowOrderSpec
>(
  value: Value,
  spec: Spec
): WindowResult<"lastValue", Value, Spec, Expression.NullabilityOf<Value>> => {
  rejectExplicitPortableFrame("lastValue", spec)
  return windowExpression("lastValue", value, spec, value[Expression.TypeId].nullability)
}

export const makeDialectFirstValue = <Dialect extends string>(dialect: Dialect) =>
  <
    Value extends Expression.AggregateInput,
    const Spec extends WindowSpec
  >(
    value: Value,
    spec: Spec & WindowDialectConstraint<Dialect, Value, Spec> &
      WindowFrameConstraint<Dialect, NoInfer<Spec>["orderBy"], NoInfer<Spec>["frame"]>
  ): WindowResult<
    "firstValue",
    Value,
    Spec,
    "maybe",
    readonly [],
    MergeDialect<WindowInputDialect<Value, Spec>, Dialect>
  > => windowExpression("firstValue", value, spec, "maybe", { fallbackDialect: dialect }) as never

export const makeDialectLastValue = <Dialect extends string>(dialect: Dialect) =>
  <
    Value extends Expression.AggregateInput,
    const Spec extends WindowSpec
  >(
    value: Value,
    spec: Spec & WindowDialectConstraint<Dialect, Value, Spec> &
      WindowFrameConstraint<Dialect, NoInfer<Spec>["orderBy"], NoInfer<Spec>["frame"]>
  ): WindowResult<
    "lastValue",
    Value,
    Spec,
    "maybe",
    readonly [],
    MergeDialect<WindowInputDialect<Value, Spec>, Dialect>
  > => windowExpression("lastValue", value, spec, "maybe", { fallbackDialect: dialect }) as never
