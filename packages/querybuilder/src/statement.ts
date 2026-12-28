import type { AnyColumnDefinition, SelectType } from "./internal/column-state.js"
import type * as Ast from "./internal/expression-ast.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "./internal/json/path-access.js"
import { parameter, type ParameterMarker, type UnboundPlan } from "./internal/parameter.js"
import { makeExpression, type Plan } from "./internal/query/plan.js"
import type * as Query from "./internal/query/plan.js"
import * as Scalar from "./internal/scalar.js"

export type { UnboundPlan } from "./internal/parameter.js"

/** A column supplies its codec and SQL type without introducing a source. */
export type Parameter<Name extends string, Column extends AnyColumnDefinition> =
  WithJsonPathAccess<Scalar.Scalar<
    SelectType<Column>,
    Scalar.DbTypeOf<Column>,
    Scalar.NullabilityOf<Column>
  > & { readonly [Ast.TypeId]: Ast.ParameterNode<Name> }>

type Columns = Readonly<Record<string, AnyColumnDefinition>>
type ParametersOf<Fields extends Columns> = {
  readonly [Name in keyof Fields]: Parameter<Name & string, Fields[Name]>
}
type InputsOf<Fields extends Columns> = {
  readonly [Name in keyof Fields]: SelectType<Fields[Name]>
}

export const TypeId: unique symbol = Symbol.for("effect-qb/Statement")

/**
 * The builder has finished composing the query. Keep the resolved row and
 * execution requirements without exporting internal AST nodes, predicates,
 * or branded source bindings from a consumer's declaration files.
 */
export interface ExecutablePlan<
  Row, Dialect extends string, Requirements extends Query.PlanRequirement, Kind extends Query.QueryStatement
> extends Query.QueryPlan<
  { readonly [Key in keyof Row]: Scalar.Scalar<Row[Key], Scalar.DbType.Any> },
  never, {}, Dialect, never, never, never, Query.TrueAssumptions, Requirements, Kind
> {}

export type Resolved<P extends Plan.Any> = P extends Plan.Any ? ExecutablePlan<
  Query.ResultRow<P>, Query.PlanDialectOf<P>, Query.NestedRequirements<P>, Query.StatementOfPlan<P>
> : never

interface Definition {
  readonly marker: ParameterMarker
  readonly column: AnyColumnDefinition
}

/** A fixed SQL shape with named, per-invocation inputs. */
export interface Statement<Input, P extends Plan.Any> {
  /** Inspect the plan or derive its result schema. Execute through prepare or bind. */
  readonly plan: P & UnboundPlan
  readonly [TypeId]: {
    readonly parameters: ReadonlyMap<string, Definition>
    readonly input?: Input
  }
}

export type InputOf<S> = S extends Statement<infer Input, Plan.Any> ? Input : never
export type PlanOf<S> = S extends Statement<unknown, Plan.Any> ? S["plan"] : never

// keyof on a union alone omits keys present on only some inputs.
type SuppliedKeys<Supplied> = Supplied extends unknown ? keyof Supplied : never

/** Check parameter names even when the caller passes a variable or spread. */
export type ExactInput<Input, Supplied extends Input> =
  unknown extends Input ? Supplied : Supplied & Record<Exclude<SuppliedKeys<Supplied>, keyof Input>, never>

export const isStatement = (value: unknown): value is Statement<unknown, Plan.Any> =>
  typeof value === "object" && value !== null && TypeId in value

/** The builder runs once. Use the parameter expressions in place of literals. */
export const make = <const Fields extends Columns, P extends Plan.Any>(
  fields: Fields,
  build: (parameters: ParametersOf<Fields>) => P & Query.CompletePlan<NoInfer<P>>
): Statement<InputsOf<Fields>, Resolved<P>> => {
  const parameters = new Map<string, Definition>()
  const expressions = Object.entries(fields).map(([name, column]) => {
    const marker = parameter(name)
    parameters.set(name, { marker, column })
    const expression = makeExpression({
      ...column[Scalar.TypeId],
      dependencies: {}
    }, { kind: "parameter", value: marker })
    return [name, withJsonPathAccess(expression)] as const
  })
  const plan = build(Object.fromEntries(expressions) as ParametersOf<Fields>)
  return { plan: plan as unknown as Resolved<P> & UnboundPlan, [TypeId]: { parameters } }
}
