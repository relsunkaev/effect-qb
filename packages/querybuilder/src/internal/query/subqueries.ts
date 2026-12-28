import type * as Ast from "../expression-ast.js"
import * as RowSet from "../row-set.js"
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
) => {
  const exists = <P extends Q.Plan.Any>(
    plan: Q.DialectCompatibleNestedPlan<P, Dialect>
  ): AstBackedExpression<
    boolean, BoolDb, "never", Q.MergeDialect<Dialect, Q.PlanDialectOf<P>>,
    "scalar", Q.OutstandingOfPlan<P>, Ast.ExistsNode<P>
  > => Q.makeExpression({
    runtime: true as boolean,
    dbType: profile.boolDb,
    nullability: "never",
    dialect: dialectOf<P, Dialect>(plan, profile.dialect),
    kind: "scalar",
    dependencies: dependencies(plan)
  }, { kind: "exists", plan, visitQuery })

  const scalar = <P extends Q.Plan.Any>(
    plan: ScalarSubqueryInput<P, Dialect>
  ): AstBackedExpression<
    Expression.RuntimeOf<Q.ScalarOutputOfPlan<P>> | null,
    Expression.DbTypeOf<Q.ScalarOutputOfPlan<P>>,
    "maybe", Q.MergeDialect<Dialect, Q.PlanDialectOf<P>>,
    "scalar", Q.OutstandingOfPlan<P>, Ast.ScalarSubqueryNode<P>
  > => {
    const output = Q.extractSingleSelectedExpressionRuntime(plan[RowSet.TypeId].selection as Q.SelectionShape)
    const state = output[Expression.TypeId]
    return Q.makeExpression({
      runtime: undefined as Expression.RuntimeOf<Q.ScalarOutputOfPlan<P>> | null,
      dbType: state.dbType as Expression.DbTypeOf<Q.ScalarOutputOfPlan<P>>,
      runtimeSchema: state.runtimeSchema,
      driverValueMapping: state.driverValueMapping,
      nullability: "maybe",
      dialect: dialectOf<P, Dialect>(plan, profile.dialect),
      kind: "scalar",
      dependencies: dependencies(plan)
    }, { kind: "scalarSubquery", plan, visitQuery })
  }

  type Input<L extends Q.ExpressionInput> = DialectAsExpression<L, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  type Operand<L extends Q.ExpressionInput, P extends Q.Plan.Any, Op extends string> =
    ScalarSubqueryInput<P, Dialect> & (
      ComparableGuard<L, Q.ScalarOutputOfPlan<P>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Op> extends infer Guard
        ? Guard extends true ? unknown : Guard
        : never
    )

  const predicate = <L extends Expression.Any, P extends Q.Plan.Any, Node extends Ast.Any>(
    left: L, plan: P, node: Node
  ): SubqueryPredicateExpression<
    BoolDb, Q.MergeDialect<Q.DialectOf<L>, Q.PlanDialectOf<P>>,
    Expression.KindOf<L>, Expression.DependenciesOf<L> | Q.OutstandingOfPlan<P>, Node
  > => {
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
    value: L, plan: Operand<L, P, "in">
  ) => {
    const left = toExpression(value)
    return predicate<Input<L>, P, Ast.InSubqueryNode<Input<L>, P>>(left, plan, { kind: "inSubquery", left, plan, visitQuery })
  }

  const quantified = <Kind extends "comparisonAny" | "comparisonAll">(kind: Kind) =>
    <L extends Q.ExpressionInput, P extends Q.Plan.Any, Op extends QuantifiedComparisonOperator>(
      value: L, plan: Operand<L, P, Op>, operator: Op
    ) => {
      const left = toExpression(value)
      return predicate<Input<L>, P, Ast.QuantifiedComparisonNode<Kind, Op, Input<L>, P>>(
        left, plan, { kind, operator, left, plan, visitQuery }
      )
    }

  return { exists, scalar, inSubquery, compareAny: quantified("comparisonAny"), compareAll: quantified("comparisonAll") }
}
