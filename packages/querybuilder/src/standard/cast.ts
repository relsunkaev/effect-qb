import { assertLossless, type LosslessInput } from "../internal/coercion/number.js"
import type { CheckedCastTarget } from "../internal/coercion/cast.js"
import type * as ExpressionAst from "../internal/expression-ast.js"
import type { RuntimeOfDbType } from "../internal/coercion/analysis.js"
import type { DialectOf, ExpressionInput, NormalizeDialect } from "../internal/query/plan.js"
import type * as Expression from "../internal/scalar.js"
import { cast as standardCast } from "./internal/dsl.js"
import type { standardDatatypes } from "./datatypes/index.js"
import type { standardDatatypeFamilies } from "./datatypes/spec.js"

type CastInput = ExpressionInput
type CastTarget = Expression.DbType.Any

type StandardNullDb = Expression.DbType.Base<"standard", "null"> & {
  readonly family: "null"
  readonly runtime: "unknown"
  readonly compareGroup: "null"
  readonly castTargets: typeof standardDatatypeFamilies.null.castTargets
  readonly traits: {}
}

type LiteralDbType<Value> =
  Value extends string ? ReturnType<typeof standardDatatypes.text> :
    Value extends number ? ReturnType<typeof standardDatatypes.real> :
      Value extends boolean ? ReturnType<typeof standardDatatypes.boolean> :
        Value extends Date ? ReturnType<typeof standardDatatypes.timestamp> :
          StandardNullDb

type CastSourceDbType<Value extends CastInput> = Value extends Expression.Any
  ? Expression.DbTypeOf<Value>
  : LiteralDbType<Value>

type CastDialect<Value extends CastInput, Target extends CastTarget> =
  NormalizeDialect<CastSourceDbType<Value>["dialect"] | Target["dialect"] |
    (Value extends Expression.Any ? DialectOf<Value> : "standard")>

type CastNullability<Value extends CastInput> = Value extends Expression.Any
  ? Expression.NullabilityOf<Value>
  : Value extends null ? "always" : "never"

type CastKind<Value extends CastInput> = Value extends Expression.Any
  ? Expression.KindOf<Value>
  : "scalar"

type CastDependencies<Value extends CastInput> = Value extends Expression.Any
  ? Expression.DependenciesOf<Value>
  : never

type CastTargetInput<Value extends CastInput, Target extends CastTarget> =
  CheckedCastTarget<Value, CastSourceDbType<Value>, Target, CastDialect<Value, Target>>

type CastValueInput<Value extends CastInput, Target extends CastTarget> =
  CastTargetInput<Value, Target> extends Target
    ? Value
    : CastTargetInput<Value, Target>

type CastExpression<
  Value extends CastInput,
  Target extends CastTarget
> = Expression.Scalar<
  RuntimeOfDbType<Target>,
  Target,
  CastNullability<Value>,
  CastDialect<Value, Target>,
  CastKind<Value>,
  CastDependencies<Value>
> & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.CastNode<Value extends Expression.Any ? Value : Expression.Any, Target>
}

export const to: {
  <Value extends CastInput, Target extends CastTarget>(
    value: Value,
    target: Target & CastTargetInput<NoInfer<Value>, NoInfer<Target>>
  ): CastExpression<Value, Target>
  // `NoInfer` keeps `Value` out of its own inference constraint: it is inferred
  // from the argument, then validated against the already-fixed `Target`.
  // Without it, the validation forms an inference fixpoint that explodes under
  // higher-order inference (e.g. `.pipe`).
  <Target extends CastTarget>(
    target: Target
  ): <Value extends CastInput>(value: Value & CastValueInput<NoInfer<Value>, Target>) => CastExpression<Value, Target>
} = ((...args: [CastInput, CastTarget] | [CastTarget]) =>
  args.length === 1
    ? ((value: CastInput) => standardCast(value as never, args[0] as never))
    : standardCast(args[0] as never, args[1] as never)) as unknown as typeof to

/**
 * Apply the native cast matrix and reject numeric literals that would be
 * rounded by a float4 or integer target or overflow the integer range.
 * Dynamic SQL values stay native.
 */
export const checked = <const Value extends CastInput, Target extends CastTarget>(
  value: Value,
  target: Target & CastTargetInput<NoInfer<Value>, NoInfer<Target>> & LosslessInput<NoInfer<Value>, NoInfer<Target>["kind"]>
): CastExpression<Value, Target> => {
  assertLossless(value, target.kind)
  return to<Value, Target>(value, target)
}
