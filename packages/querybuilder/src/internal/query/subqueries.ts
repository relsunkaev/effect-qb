import { rowBounds } from "./row-count.js"
import { requirementsVisitor } from "./inspect-expression.js"
import { assertInequality } from "../datatypes/capabilities.js"
import type * as Ast from "../expression-ast.js"
import * as RowSet from "../row-set.js"
import { projectionColumns, scalarMode } from "../projection-model.js"
import * as Expression from "../scalar.js"
import type {
  AstBackedExpression,
  ComparableGuard,
  DialectAsExpression,
  QuantifiedComparisonOperator,
  ScalarSubqueryInput,
  SubqueryPredicateExpression
} from "./dsl-expression-types.js"
import type { QueryDialectProfile } from "./literal.js"
import * as Q from "./plan.js"
import { visitQuery } from "./visitor.js"

// Only references to the outer scope escape a subquery.
const dependencies = (plan: Q.Plan.Any) => Object.fromEntries(
  Q.currentRequiredList(plan[RowSet.TypeId].required).map(name => [name, true] as const)
)

const dialectOf = <P extends Q.Plan.Any, D extends string>(plan: P, dialect: D) => {
  return Q.concreteDialect(dialect, plan[RowSet.TypeId].dialect) as Q.MergeDialect<D, Q.PlanDialectOf<P>>
}

type Profile = QueryDialectProfile<
  string, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any
>

type Input<D extends Profile, L extends Q.ExpressionInput> = DialectAsExpression<
  L, D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"]
>

type Operand<D extends Profile, L extends Q.ExpressionInput, P extends Q.Plan.Any, Op extends string> =
  ScalarSubqueryInput<P, D["dialect"]> & (
    ComparableGuard<
      L, Q.ScalarOutputOfPlan<P>, D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"], Op
    > extends infer Guard
      ? Guard extends true ? unknown : Guard
      : never
  )

type Predicate<D extends Profile, L extends Expression.Any, P extends Q.Plan.Any, Node extends Ast.Any> =
  SubqueryPredicateExpression<
    D["boolDb"], Q.MergeDialect<Q.DialectOf<L>, Q.PlanDialectOf<P>>,
    Expression.KindOf<L>, Expression.DependenciesOf<L> | Q.OutstandingOfPlan<P>, Node
  >

type Quantified<D extends Profile, Kind extends "comparisonAny" | "comparisonAll"> =
  <L extends Q.ExpressionInput, P extends Q.Plan.Any, Op extends QuantifiedComparisonOperator>(
    value: L, plan: Operand<D, L, P, Op>, operator: Op
  ) => Predicate<D, Input<D, L>, P, Ast.QuantifiedComparisonNode<Kind, Op, Input<D, L>, P>>

// Use the inner query's resolved output, including outer joins that can
// introduce nullable collection elements. No matching row yields SQL NULL.
type ScalarValue<P extends Q.Plan.Any, Row = Q.ProjectionRow<P>> =
  [Q.RowCount<P>] extends [0] ? null
  : Row extends unknown ? Row[keyof Row] | (0 extends Q.RowCount<P> ? null : never) : never

// Keep the function signatures generic until a consumer calls them. Deriving this
// object from the factory's ReturnType instantiates every dialect type on import.
export interface SubqueryApi<D extends Profile> {
  exists: <P extends Q.Plan.Any>(plan: Q.DialectCompatibleNestedPlan<P, D["dialect"]>) => AstBackedExpression<
    boolean, D["boolDb"], "never", Q.MergeDialect<D["dialect"], Q.PlanDialectOf<P>>,
    "scalar", Q.OutstandingOfPlan<P>, Ast.ExistsNode<P>
  >
  scalar: <P extends Q.Plan.Any>(plan: ScalarSubqueryInput<P, D["dialect"]>) => AstBackedExpression<
    ScalarValue<P>,
    Expression.DbTypeOf<Q.ScalarOutputOfPlan<P>>,
    Q.ScalarMode<P>, Q.MergeDialect<D["dialect"], Q.PlanDialectOf<P>>,
    "scalar", Q.OutstandingOfPlan<P>, Ast.ScalarSubqueryNode<P>
  >
  inSubquery: <L extends Q.ExpressionInput, P extends Q.Plan.Any>(
    value: L, plan: Operand<D, L, P, "in">
  ) => Predicate<D, Input<D, L>, P, Ast.InSubqueryNode<Input<D, L>, P>>
  compareAny: Quantified<D, "comparisonAny">
  compareAll: Quantified<D, "comparisonAll">
}

export const makeScalar = <D extends Profile>({ dialect }: D): SubqueryApi<D>["scalar"] =>
  <P extends Q.Plan.Any>(plan: ScalarSubqueryInput<P, D["dialect"]>) => {
    Q.extractSingleSelectedExpressionRuntime(plan[RowSet.TypeId].selection as Q.SelectionShape)
    // Preserve the subquery's own join and set-operation scope when it later
    // becomes an input to VALUES, UNNEST, or a comparison.
    const state = projectionColumns(plan)[0]!
    return Q.makeExpression({
      runtime: undefined as unknown as ScalarValue<P>,
      dbType: state.dbType as Expression.DbTypeOf<Q.ScalarOutputOfPlan<P>>,
      runtimeSchema: state.codec,
      driverValueMapping: state.driverValueMapping,
      nullability: scalarMode(rowBounds(plan), state.nullability) as Q.ScalarMode<P>,
      dialect: dialectOf<P, D["dialect"]>(plan, dialect),
      kind: "scalar",
      dependencies: dependencies(plan)
    }, { kind: "scalarSubquery", plan, visitQuery, requirementsVisitor, rowBounds })
  }

export const bindSubqueries = <
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
>(
  profile: QueryDialectProfile<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  toExpression: <Value extends Q.ExpressionInput>(value: Value) =>
    DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
): Omit<SubqueryApi<typeof profile>, "scalar"> => {
  type D = typeof profile

  const exists = <P extends Q.Plan.Any>(
    plan: Q.DialectCompatibleNestedPlan<P, Dialect>
  ) => Q.makeExpression({
    runtime: true as boolean,
    dbType: profile.boolDb,
    nullability: "never",
    dialect: dialectOf<P, Dialect>(plan, profile.dialect),
    kind: "scalar",
    dependencies: dependencies(plan)
  }, { kind: "exists", plan, visitQuery, requirementsVisitor })

  const predicate = <L extends Expression.Any, P extends Q.Plan.Any, Node extends Ast.Any>(
    left: L, plan: P, node: Node
  ): Predicate<D, L, P, Node> => {
    Q.extractSingleSelectedExpressionRuntime(plan[RowSet.TypeId].selection)
    const state = left[Expression.TypeId]
    return Q.makeExpression({
      runtime: true as boolean,
      dbType: profile.boolDb,
      nullability: "maybe",
      dialect: dialectOf<P, Q.DialectOf<L>>(plan, state.dialect),
      kind: state.kind,
      dependencies: Q.mergeDependencies(state.dependencies, dependencies(plan))
    }, node)
  }

  const inSubquery = <L extends Q.ExpressionInput, P extends Q.Plan.Any>(
    value: L, plan: Operand<D, L, P, "in">
  ) => {
    const left = toExpression(value)
    return predicate<Input<D, L>, P, Ast.InSubqueryNode<Input<D, L>, P>>(left, plan, { kind: "inSubquery", left, plan, visitQuery, requirementsVisitor, rowBounds })
  }

  const quantified = <Kind extends "comparisonAny" | "comparisonAll">(kind: Kind) =>
    <L extends Q.ExpressionInput, P extends Q.Plan.Any, Op extends QuantifiedComparisonOperator>(
      value: L, plan: Operand<D, L, P, Op>, operator: Op
    ) => {
      const left = toExpression(value)
      if (operator !== "eq" && operator !== "neq") {
        assertInequality(left[Expression.TypeId].dbType)
        assertInequality(Q.extractSingleSelectedExpressionRuntime(plan[RowSet.TypeId].selection)[Expression.TypeId].dbType)
      }
      return predicate<Input<D, L>, P, Ast.QuantifiedComparisonNode<Kind, Op, Input<D, L>, P>>(
        left, plan, { kind, operator, left, plan, visitQuery, requirementsVisitor, rowBounds }
      )
    }

  return { exists, inSubquery, compareAny: quantified("comparisonAny"), compareAll: quantified("comparisonAll") }
}
