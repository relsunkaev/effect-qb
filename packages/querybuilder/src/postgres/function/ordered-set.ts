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
type Fraction = AstBackedExpression<number, Float, "never", "postgres", "scalar", never, Ast.LiteralNode<number>>

export interface Percentile<V extends Input> extends AstBackedExpression<
  number, Float, "maybe", "postgres", "aggregate", Scalar.DependenciesOf<V>,
  Ast.FunctionCallNode<"percentile_cont", readonly [Fraction, V]> & {
    readonly aggregateCall: true
    readonly withinGroup: "asc" | "desc"
    readonly readOnly: true
  }
> {}

/** Interpolated PostgreSQL percentile. Returns NULL when no non-null values remain. */
export const percentileCont = <V extends Input>(
  fraction: number,
  value: V & (Numeric<Scalar.DbTypeOf<NoInfer<V>>> extends true ? unknown : never),
  direction: "asc" | "desc" = "asc"
): Percentile<V> => {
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
