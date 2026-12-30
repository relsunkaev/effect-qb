import type { BoundedNumber } from "../../internal/literal-number.js"
import { isDomain } from "../../internal/datatypes/guards.js"
import type * as Ast from "../../internal/expression-ast.js"
import type { AstBackedExpression } from "../../internal/query/dsl-expression-types.js"
import { makeDialectLiteral } from "../../internal/query/literal.js"
import { makeExpression } from "../../internal/query/plan.js"
import * as Scalar from "../../internal/scalar.js"
import { profile } from "../internal/profile.js"

type Input = Scalar.Scalar<unknown, Scalar.DbType.Base<"postgres" | "standard", string>, Scalar.Nullability,
  "postgres" | "standard", "scalar", string>
type Numeric<Db> = Db extends { readonly base: infer Base } ? Numeric<Base>
  : Db extends { readonly family: "integer" | "real" | "numeric" } ? true : false
type Float = typeof profile.numericDb
type Fraction<F extends number> = AstBackedExpression<number, Float, "never", "postgres", "scalar", never, Ast.LiteralNode<F>>

type Order = "asc" | "desc"

export interface Percentile<V extends Input, F extends number = number, Direction extends Order = Order> extends AstBackedExpression<
  number, Float, "maybe", "postgres", "aggregate", Scalar.DependenciesOf<V>,
  Ast.FunctionCallNode<"percentile_cont", readonly [Fraction<F>, V]> & {
    readonly aggregateCall: true
    readonly withinGroup: Direction
    readonly readOnly: true
  }
> {}

type NumericInput<V extends Input> = V & (Numeric<Scalar.DbTypeOf<NoInfer<V>>> extends true ? unknown : never)

/** Interpolated PostgreSQL percentile. Returns NULL when no non-null values remain. */
export function percentileCont<V extends Input, const F extends number = number>(
  fraction: BoundedNumber<F, 1>, value: NumericInput<V>, direction?: undefined
): Percentile<V, F, "asc">
export function percentileCont<V extends Input, const F extends number = number, D extends Order | undefined = Order | undefined>(
  fraction: BoundedNumber<F, 1>, value: NumericInput<V>, direction: D
): Percentile<V, F, D extends Order ? D : "asc">
export function percentileCont<V extends Input, const F extends number = number>(
  fraction: BoundedNumber<F, 1>, value: NumericInput<V>, direction?: Order
): Percentile<V, F>
export function percentileCont<V extends Input, F extends number>(
  fraction: BoundedNumber<F, 1>, value: NumericInput<V>, direction: Order = "asc"
): Percentile<V, F> {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) throw new RangeError("Expected a fraction between zero and one")
  const state = value?.[Scalar.TypeId]
  let db: Scalar.DbType.Any = state?.dbType
  while (db && isDomain(db)) db = db.base
  if (state?.kind !== "scalar" || !["standard", "postgres"].includes(state.dialect) ||
    !["integer", "real", "numeric"].includes(db?.family ?? "") || direction !== "asc" && direction !== "desc") {
    throw new TypeError("percentileCont requires a numeric scalar and an asc or desc direction")
  }
  return makeExpression({
    runtime: 0, dbType: profile.numericDb, kind: "aggregate", nullability: "maybe", dialect: "postgres",
    dependencies: state.dependencies
  }, {
    kind: "function", name: "percentile_cont" as const, args: [makeDialectLiteral(profile, fraction), value] as const,
    readOnly: true as const, aggregateCall: true as const, withinGroup: direction
  })
}
