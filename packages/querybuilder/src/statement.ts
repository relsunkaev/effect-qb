import type { CheckInputRow, FieldInput, InputValue } from "./internal/field-input.js"
import type { ProjectionPath } from "./internal/execution/outcome.js"
import type { AnyColumnDefinition, SelectType } from "./internal/column-state.js"
import type * as Ast from "./internal/expression-ast.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "./internal/json/path-access.js"
import { parameter, type ParameterMarker, type Unbound, type UnboundPlan } from "./internal/parameter.js"
import { makeExpression, type Plan } from "./internal/query/plan.js"
import type * as Query from "./internal/query/plan.js"
import * as Scalar from "./internal/scalar.js"

export type { UnboundPlan } from "./internal/parameter.js"

/** A column supplies its codec and SQL type without introducing a source. */
export type Parameter<Name extends string, Column extends AnyColumnDefinition, Owner = unknown> =
  WithJsonPathAccess<Scalar.Scalar<
    SelectType<Column>,
    Scalar.DbTypeOf<Column>,
    Scalar.NullabilityOf<Column>
  > & {
    readonly [Ast.TypeId]: Ast.ParameterNode<Name> & {
      readonly value: ParameterMarker<Name, { readonly field: Column; readonly scope: Owner }>
    }
  }>

type Columns = Readonly<Record<string, AnyColumnDefinition>>
/** Object.entries materializes a numeric property key as its string name. */
export type InputName<Input> = `${keyof Input & (string | number)}`
type Scope<Fields, Identity> = readonly [Fields, Identity]
type SameScope<A, B> = [A, B] extends [B, A] ? true : false
type ParametersOf<Fields extends Columns, Identity> = {
  readonly [Name in keyof Fields]: Parameter<`${Name & (string | number)}`, Fields[Name], Scope<Fields, Identity>>
}
type InputsOf<Fields extends Columns> = {
  readonly [Name in keyof Fields]: FieldInput<SelectType<Fields[Name]>, Scalar.DbTypeOf<Fields[Name]>>
}

export const TypeId: unique symbol = Symbol.for("effect-qb/Statement")

/**
 * The builder has finished composing the query. Keep the resolved row and
 * execution requirements without exporting internal AST nodes, predicates,
 * or branded source bindings from a consumer's declaration files.
 */
export interface ExecutablePlan<
  Row, Dialect extends string, Requirements extends Query.PlanRequirement, Kind extends Query.QueryStatement,
  Count extends 0 | 1 | "many" = 0 | 1 | "many",
  Path extends readonly string[] = readonly string[]
> extends Query.QueryPlan<
  { readonly [Key in keyof Row]: Scalar.Scalar<Row[Key], Scalar.DbType.Any> },
  never, {}, Dialect, never, never, never, Query.TrueAssumptions, Requirements, Kind
> {
  readonly _resolvedRows: Count
  readonly _projectionPath: Path
}

export type Resolved<P extends Plan.Any> = P extends Plan.Any ? ExecutablePlan<
  Query.ResultRow<P>, Query.PlanDialectOf<P>, Exclude<Query.NestedRequirements<P>, ParameterMarker>, Query.StatementOfPlan<P>,
  Query.RowCount<P>, ProjectionPath<Query.SelectionOfPlan<P>>
> : never

interface Definition {
  readonly marker: ParameterMarker
  readonly column: AnyColumnDefinition
}

/** A fixed SQL shape with named, per-invocation inputs. */
export interface Statement<Input, P extends Plan.Any, Kinds = unknown> {
  /** Inspect the plan or derive its result schema. Execute through prepare or bind. */
  readonly plan: P & UnboundPlan
  readonly [TypeId]: {
    readonly parameters: ReadonlyMap<string, Definition>
    readonly input?: Input
    // Keep differently encoded statements distinct when their result rows coincide.
    readonly kinds?: Kinds
  }
}

export type InputOf<S> = S extends Statement<infer Input, Plan.Any>
  ? { [K in keyof Input]: InputValue<Input[K]> } : never
export type PlanOf<S> = S extends Statement<unknown, Plan.Any> ? S["plan"] : never

// keyof on a union alone omits keys present on only some inputs.
type SuppliedKeys<Supplied> = Supplied extends unknown ? keyof Supplied : never

// A compiled union can select any encoder. Every branch must accept the whole input.
type AcceptsInput<Input, Supplied> = Input extends unknown
  ? [Supplied] extends [Input] ? unknown extends CheckInputRow<Input, Supplied> ? true : false : false
  : never

/** Check parameter names even when the caller passes a variable or spread. */
export type ExactInput<Input, Supplied extends Input> =
  unknown extends Input ? Supplied : Supplied & Record<Exclude<SuppliedKeys<Supplied>, keyof Input>, never> &
    NoInfer<false extends AcceptsInput<Input, Supplied> ? { readonly __effect_qb_error__: "Invalid field input" } : unknown>

export const isStatement = (value: unknown): value is Statement<unknown, Plan.Any> =>
  typeof value === "object" && value !== null && TypeId in value

// Check each possible plan separately. An input used only by a different
// conditional branch would be missing from the compiled SQL in this branch.
type InvalidSlots<Fields extends Columns, Identity, P extends Plan.Any> =
  P extends unknown ? ValidateSlots<Fields, Identity, Query.PlanRequirements<P>> : never

// A parameter annotated with its public two-argument type can lose its
// layout, but its column still rules out mismatched declarations.
type ForeignSlot<Fields extends Columns, Identity, Slot> =
  Slot extends ParameterMarker<infer Name, infer Owner>
    ? Name extends InputName<Fields>
      ? Owner extends { readonly field: infer Field; readonly scope: infer OwnerScope }
        ? unknown extends OwnerScope
          ? Field extends Fields[Name] ? never : Name
          : SameScope<Scope<Fields, Identity>, OwnerScope> extends true ? never : Name
        : never
      : Name
    : never

type ValidateSlots<Fields extends Columns, Identity, Requirements,
  Slots extends ParameterMarker = Extract<Requirements, ParameterMarker>
> =
  | (typeof Unbound extends Requirements ? "unbound plan" : never)
  | (string extends keyof Fields ? never : Exclude<InputName<Fields>, Slots["name"]>)
  | ForeignSlot<Fields, Identity, Slots>

type CheckedSlots<Fields extends Columns, Identity, P extends Plan.Any> =
  [InvalidSlots<Fields, Identity, P>] extends [never] ? unknown : {
    readonly __effect_qb_error__: "effect-qb: unused or foreign statement parameters"
    readonly __effect_qb_parameters__: InvalidSlots<Fields, Identity, P>
  }

/**
 * The builder runs once. Use its parameter expressions in place of literals.
 * Pass a distinct symbol when the checker must distinguish identical input
 * shapes. At runtime each declaration always receives fresh markers.
 */
export const make = <const Fields extends Columns, P extends Plan.Any, const Identity extends symbol | undefined = undefined>(
  fields: Fields,
  build: (parameters: ParametersOf<Fields, Identity>) =>
    P & Query.CompletePlan<NoInfer<P>> & NoInfer<CheckedSlots<Fields, Identity, P>>,
  _identity?: Identity
): Statement<InputsOf<Fields>, Resolved<P>, { [K in keyof Fields]: Scalar.DbTypeOf<Fields[K]>["kind"] }> => {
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
  const plan = build(Object.fromEntries(expressions) as ParametersOf<Fields, Identity>)
  return { plan: plan as unknown as Resolved<P> & UnboundPlan, [TypeId]: { parameters } }
}
