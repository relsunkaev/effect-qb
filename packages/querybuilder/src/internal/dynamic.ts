import * as Schema from "effect/Schema"

import { standardDatatypes } from "../standard/datatypes/index.js"
import * as ExpressionAst from "./expression-ast.js"
import * as Expression from "./scalar.js"
import type { AstBackedExpression } from "./query/dsl-expression-types.js"
import {
  makeExpression,
  mergeManyDependencies,
  booleanNullabilityRuntime,
  type BooleanNullability,
  type PredicateInput,
  type TupleDependencies,
  type TupleDialect
} from "./query/plan.js"

type BooleanLiteral<Value extends boolean | null> = AstBackedExpression<
  Value,
  ReturnType<typeof standardDatatypes.boolean>,
  Value extends null ? "always" : "never",
  "standard",
  "scalar",
  never,
  ExpressionAst.LiteralNode<Value>
>

type AsPredicate<Value extends PredicateInput> =
  Value extends Expression.Any ? Value : BooleanLiteral<Extract<Value, boolean | null>>

type PredicateTuple<Values extends readonly PredicateInput[]> = {
  readonly [Key in keyof Values]: AsPredicate<Values[Key]>
}

type CombinedPredicate<
  Kind extends "and" | "or",
  Values extends readonly PredicateInput[]
> = Values extends readonly [] ? BooleanLiteral<Kind extends "and" ? true : false> : AstBackedExpression<
  boolean,
  ReturnType<typeof standardDatatypes.boolean>,
  BooleanNullability<PredicateTuple<Values>>,
  TupleDialect<PredicateTuple<Values>>,
  "scalar",
  TupleDependencies<PredicateTuple<Values>>,
  ExpressionAst.VariadicNode<Kind, PredicateTuple<Values>>
>

const booleanLiteral = <const Value extends boolean | null>(
  value: Value
): BooleanLiteral<Value> => makeExpression({
  runtime: value,
  dbType: standardDatatypes.boolean(),
  runtimeSchema: value === null ? Schema.Null : Schema.Boolean,
  nullability: (value === null ? "always" : "never") as Value extends null ? "always" : "never",
  dialect: "standard",
  kind: "scalar",
  dependencies: {}
}, {
  kind: "literal",
  value
})

const combine = <
  Kind extends "and" | "or",
  const Values extends readonly PredicateInput[]
>(
  kind: Kind,
  values: Values,
  identity: boolean
): CombinedPredicate<Kind, Values> => {
  if (values.length === 0) {
    return booleanLiteral(identity) as unknown as CombinedPredicate<Kind, Values>
  }
  const expressions = values.map((value) =>
    value === null || typeof value === "boolean" ? booleanLiteral(value) : value) as PredicateTuple<Values>
  return makeExpression({
    runtime: identity,
    dbType: standardDatatypes.boolean(),
    runtimeSchema: Schema.Boolean,
    nullability: booleanNullabilityRuntime(expressions),
    dialect: expressions.find((value) => value[Expression.TypeId].dialect !== "standard")?.[Expression.TypeId].dialect ??
      expressions[0]![Expression.TypeId].dialect,
    kind: "scalar",
    dependencies: mergeManyDependencies(expressions)
  }, {
    kind,
    values: expressions
  }) as CombinedPredicate<Kind, Values>
}

/** Combines a runtime list of predicates; an empty list is SQL true. */
export const andAll = <
  const Values extends readonly PredicateInput[]
>(values: Values): CombinedPredicate<"and", Values> =>
  combine("and", values, true)

/** Combines a runtime list of predicates; an empty list is SQL false. */
export const orAll = <
  const Values extends readonly PredicateInput[]
>(values: Values): CombinedPredicate<"or", Values> =>
  combine("or", values, false)

/** Applies a query modifier only when the condition is true. */
export const when = <
  const Condition extends boolean,
  Value,
  Modified
>(
  condition: Condition,
  modifier: (value: Value) => Modified
) => (
  value: Value
): Condition extends true ? Modified : Value =>
  (condition ? modifier(value) : value) as never

/**
 * Returns a selection fragment suitable for object spread.
 *
 * Dynamic conditions correctly make the selected fields optional.
 */
export const includeIf = <
  const Condition extends boolean,
  const Selection extends Readonly<Record<string, unknown>>
>(
  condition: Condition,
  selection: Selection
): Condition extends true
  ? Selection
  : Condition extends false
    ? {}
    : Partial<Selection> =>
  (condition ? selection : {}) as never
