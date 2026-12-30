import type { FunctionCallNode } from "../expression-ast.js"
import type { AssumeFormulaTrue } from "../predicate/analysis.js"
import type { AssumeFactsTrue, PredicateContext } from "../predicate/context.js"
import type { PredicateFormula, TrueFormula } from "../predicate/formula.js"
import type { FormulaOfPredicate } from "../predicate/normalize.js"
import { assumeFormulaTrue, formulaOfExpression, hideBindings } from "../predicate/runtime.js"
import { projectionScope } from "../projection-model.js"
import * as RowSet from "../row-set.js"
import type { QueryScope } from "./visitor.js"
import * as Scalar from "../scalar.js"
import * as Query from "./plan.js"

type Name = "json_object_agg" | "jsonb_object_agg"
type ModifierInputs<N> = N extends { readonly modifiers: infer M } ?
  (M extends { readonly filter: infer F extends Scalar.Any } ? F : never) |
  (M extends { readonly orderBy: readonly { readonly value: infer V extends Scalar.Any }[] } ? V : never)
  : never

// The key may be constructed long before a JOIN makes its source optional.
// Keep the key, its source dependencies and this call's FILTER together.
export type Requirement<Node> = Node extends {
  readonly aggregateCall: true
  readonly name: Name
  readonly args: readonly [infer Key extends Scalar.Any, infer Value extends Scalar.Any]
} ? {
  readonly objectAggregateKey: Key
  readonly aggregateInputs: Scalar.DependenciesOf<Key | Value | ModifierInputs<Node>>
  readonly filter: Node extends { readonly modifiers: { readonly filter: infer F } }
    ? FormulaOfPredicate<F> : TrueFormula
} : never

type Nullable<P extends Query.Plan.Any, Key extends Scalar.Any, Filter extends PredicateFormula,
  A extends PredicateFormula = AssumeFormulaTrue<Query.AssumptionsOfPlan<P>, Filter>,
  F extends PredicateContext = AssumeFactsTrue<Query.FactsOfPlan<P>, Filter>
> = F["contradiction"] extends true ? false
  : Query.EffectiveNullability<Key, Query.EffectiveAvailable<Query.AvailableOfPlan<P>, A, F>, A, F> extends "never"
    ? false : true

export type Invalid<P extends Query.Plan.Any, Requirements> = Requirements extends {
  readonly objectAggregateKey: infer Key extends Scalar.Any
  readonly filter: infer Filter extends PredicateFormula
} ? Nullable<P, Key, Filter> : never

// A correlated key is checked again where its source is bound. An inner WHERE
// can restrict that input only if the inner SELECT owns the aggregate.
export type Outer<P extends Query.Plan.Any, R> = [Query.RequiredOfPlan<P>] extends [never] ? never
  : R extends {
      readonly objectAggregateKey: infer Key extends Scalar.Any
      readonly aggregateInputs: infer Inputs extends string
      readonly filter: infer F extends PredicateFormula
    } ? [Scalar.DependenciesOf<Key> & Query.RequiredOfPlan<P>] extends [never] ? never
      : [Inputs & Query.ScopedNamesOfPlan<P>] extends [never] ? R
      : { readonly objectAggregateKey: Key; readonly aggregateInputs: Inputs; readonly filter: AssumeFormulaTrue<Query.AssumptionsOfPlan<P>, F> }
    : never

export const nullableKey = (
  current: QueryScope, value: Scalar.Any, node: FunctionCallNode, windowCall?: boolean
): Name | undefined => {
  if (!node.aggregateCall || (node.name !== "json_object_agg" && node.name !== "jsonb_object_agg")) return
  const inputs = Object.keys(value[Scalar.TypeId].dependencies)
  while (!windowCall && current.parent && inputs.length && !inputs.some(name => current.aliases.has(name))) {
    current = current.parent
  }
  let { assumptions } = Query.getQueryState(current.plan)
  let available = current.plan[RowSet.TypeId].available
  for (let outer = current.parent; outer; outer = outer.parent) {
    assumptions = assumeFormulaTrue(hideBindings(Query.getQueryState(outer.plan).assumptions, available), assumptions)
    available = { ...outer.plan[RowSet.TypeId].available, ...available }
  }
  const filter = node.modifiers?.filter
  const scope = projectionScope(available, filter ? assumeFormulaTrue(assumptions, formulaOfExpression(filter)) : assumptions)
  if (!scope.facts.contradiction && scope.nullabilityOf(node.args[0]!) !== "never") return node.name
}
