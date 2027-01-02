import { pipeArguments, type Pipeable } from "effect/Pipeable"
import type * as Schema from "effect/Schema"
import * as Expression from "../scalar.js"
import * as RowSet from "../row-set.js"
import * as ExpressionAst from "../expression-ast.js"
import * as QueryAst from "./ast.js"
import type { PredicateContext } from "../predicate/context.js"
import type { PredicateFormula } from "../predicate/formula.js"
import { trueFormula } from "../predicate/runtime.js"
import { hasPresence } from "../presence.js"
import type {
  PlanRequirement,
  TupleDependencies,
  GroupingKeyOfAst,
  TrueAssumptions,
  InsertSourceState,
  QueryPlan,
  Plan,
  StatementOfPlan,
  SelectionShape,
  QueryState
} from "./plan-types.js"

export type * from "./plan-types.js"
export { union_query_capabilities } from "./requirements.js"

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Internal symbol used to preserve query-only phantom metadata through inference. */
export const QueryTypeId: unique symbol = Symbol.for("effect-qb/Query/internal")

/**
 * Creates a runtime query-plan value from public plan metadata plus the
 * internal clause AST.
 */
export const makePlan = <
  Selection,
  Required,
  Available extends Record<string, RowSet.AnySource>,
  Dialect extends string,
  Grouped extends string = never,
  ScopedNames extends string = Extract<keyof Available, string>,
  Outstanding extends string = Extract<Required, string>,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Capabilities extends PlanRequirement = "read",
  Statement extends QueryAst.QueryStatement = "select",
  Target = any,
  InsertState extends InsertSourceState = InsertSourceState,
  Facts extends PredicateContext = PredicateContext
>(
  state: RowSet.State<Selection, Required, Available, Dialect>,
  ast: QueryAst.Input<Selection, Grouped, Statement>,
  options: {
    readonly assumptions?: Assumptions
    readonly capabilities?: Capabilities
    readonly statement?: Statement
    readonly target?: Target
    readonly insertSource?: InsertState
    readonly facts?: Facts
  } = {}
): QueryPlan<Selection, Required, Available, Dialect, Grouped, ScopedNames, Outstanding, Assumptions, Capabilities, Statement, Target, InsertState, Facts> => {
  const plan = new PipeValue() as Mutable<QueryPlan<
    Selection, Required, Available, Dialect, Grouped, ScopedNames, Outstanding, Assumptions, Capabilities, Statement, Target, InsertState, Facts
  >>
  plan[RowSet.TypeId] = state
  // Modifiers already pass a new complete AST. Only initial plans need defaults.
  plan[QueryAst.TypeId] = ast.where && ast.having && ast.joins && ast.groupBy && ast.orderBy
    ? ast as QueryAst.Ast<Selection, Grouped, Statement>
    : {
      ...ast,
      where: ast.where ?? [],
      having: ast.having ?? [],
      joins: ast.joins ?? [],
      groupBy: ast.groupBy ?? [],
      orderBy: ast.orderBy ?? []
    }
  plan[QueryTypeId] = {
    required: undefined as unknown as Outstanding,
    availableNames: undefined as unknown as ScopedNames,
    grouped: undefined as unknown as Grouped,
    assumptions: ((options.assumptions ?? trueFormula()) as Assumptions),
    facts: ((options.facts ?? undefined) as unknown as Facts),
    capabilities: undefined as unknown as Capabilities,
    statement: (options.statement ?? ("select" as Statement)) as Statement,
    target: (options.target ?? (undefined as unknown as Target)) as Target,
    insertSource: (options.insertSource ?? ("ready" as InsertState)) as InsertState
  }
  return plan
}

/** Typed construction inputs; public DSL signatures supply phantom result types. */
export const makeRuntimePlan: (...args: Parameters<typeof makePlan>) => any = makePlan

/**
 * Acknowledge an intentional full-table UPDATE, DELETE or TRUNCATE for
 * Executor.requireMutationFilter. Nested writes need their own acknowledgment.
 */
export const allowAllRows = <P extends Plan.Any>(
  plan: P & (StatementOfPlan<P> extends "update" | "delete" | "truncate" ? unknown : never)
): import("./dsl-selection-types.js").WithPlanRequirements<P, "allowAllRows"> => {
  const ast = plan?.[QueryAst.TypeId]
  if (!ast || (ast.kind !== "update" && ast.kind !== "delete" && ast.kind !== "truncate")) {
    throw new TypeError("allowAllRows requires an UPDATE, DELETE or TRUNCATE statement")
  }
  return makeRuntimePlan(plan[RowSet.TypeId], { ...ast, allowAllRows: true }, getQueryState(plan))
}

export const outstandingSources = (required: unknown, available: object, added: readonly string[]) => {
  // Avoid a Set for short clauses while keeping large dependency lists linear.
  if (Array.isArray(required) && required.length + added.length <= 8) {
    const names: string[] = []
    for (const name of required) if (!Object.hasOwn(available, name) && !names.includes(name)) names.push(name)
    for (const name of added) if (!Object.hasOwn(available, name) && !names.includes(name)) names.push(name)
    return names
  }
  return [...new Set([...currentRequiredList(required), ...added])].filter(name => !Object.hasOwn(available, name))
}

/** Updates selection/grouping, merging source requirements and retaining query metadata. */
export const updatePlan = (
  plan: Plan.Any,
  changes: {
    readonly ast: Partial<Pick<QueryAst.Ast<SelectionShape>, "select" | "groupBy">>
    readonly additionalRequired: readonly string[]
  }
): Plan.Any => {
  const current = plan[RowSet.TypeId]
  return makePlan({
    ...current,
    selection: changes.ast.select ?? current.selection,
    required: outstandingSources(current.required, current.available, changes.additionalRequired)
  }, {
    ...getAst(plan),
    ...changes.ast
  }, getQueryState(plan))
}

/** Returns the internal AST carried by a query plan. */
export const getAst = <
  Selection,
  Grouped extends string,
  Statement extends QueryAst.QueryStatement
>(
  plan: QueryPlan<Selection, any, any, any, Grouped, any, any, any, any, Statement>
): QueryAst.Ast<Selection, Grouped, Statement> => plan[QueryAst.TypeId]

/** Returns the internal phantom query state carried by a query plan. */
export const getQueryState = (
  plan: Plan.Any
): QueryState<any, any, any, any, any, any, any, any, any> => plan[QueryTypeId]

/**
 * Creates a runtime expression object from fully computed static metadata.
 *
 * The query helpers use this instead of exposing ad hoc object shapes, so every
 * produced expression has the same structural contract as bound columns.
 */
export const makeExpression = <
  Runtime,
  Db extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Dialect extends string,
  Kind extends Expression.ScalarKind,
  Deps extends Expression.BindingId = never,
  Ast extends ExpressionAst.Any = ExpressionAst.Any,
  GroupKey extends string = GroupingKeyOfAst<Ast>
>(
  state: {
    readonly runtime: Runtime
    readonly dbType: Db
    readonly runtimeSchema?: Schema.Top
    readonly driverValueMapping?: Expression.DriverValueMapping
    readonly nullability: Nullable
    readonly dialect: Dialect
    readonly kind?: Kind
    readonly dependencies?: Record<string, true>
  },
  ast: Ast
): Expression.Scalar<Runtime, Db, Nullable, Dialect, Kind, Deps, GroupKey> & {
  readonly [ExpressionAst.TypeId]: Ast
} => {
  const expression = new PipeValue() as Mutable<Expression.Scalar<Runtime, Db, Nullable, Dialect, Kind, Deps, GroupKey>> & {
    [ExpressionAst.TypeId]: Ast
  }
  expression[Expression.TypeId] = {
    runtime: state.runtime,
    dbType: state.dbType,
    runtimeSchema: state.runtimeSchema,
    driverValueMapping: state.driverValueMapping,
    nullability: state.nullability,
    dialect: state.dialect,
    kind: state.kind ?? ("scalar" as Kind),
    dependencies: state.dependencies ?? {}
  } as Expression.State<Runtime, Db, Nullable, Dialect, Kind, Deps>
  expression[ExpressionAst.TypeId] = ast
  return expression
}

// Most intermediate plans and operands are never piped. Bind on first
// access so an extracted pipe still operates on its original receiver.
const bindPipe = (self: Pipeable): Pipeable["pipe"] =>
  function() { return pipeArguments(self, arguments) }

class PipeValue {
  #pipe?: Pipeable["pipe"]
  get pipe(): Pipeable["pipe"] {
    if (#pipe in this) return this.#pipe ??= bindPipe(this)
    // A renderer template inherits from its plan and needs its own receiver.
    return bindPipe(this)
  }
}

/** Merges two expression dependency records into a single normalized record. */
export const mergeDependencies = <
  Left extends Expression.BindingId = never,
  Right extends Expression.BindingId = never
>(
  left: Record<Left, true> | undefined,
  right: Record<Right, true> | undefined = undefined
): Record<Left | Right, true> => ({
  ...(left ?? {}),
  ...(right ?? {})
}) as Record<Left | Right, true>

/** Merges expression aggregation kinds at runtime. */
export const mergeAggregationRuntime = (
  left: Expression.ScalarKind,
  right: Expression.ScalarKind = "scalar"
): Expression.ScalarKind =>
  left === "window" || right === "window"
    ? "window"
    : left === "aggregate" || right === "aggregate"
      ? "aggregate"
      : "scalar"

/** Folds runtime aggregation across a list of expressions. */
export const mergeAggregationManyRuntime = (
  values: readonly Expression.Any[]
): Expression.ScalarKind =>
  values.reduce(
    (current, value) => mergeAggregationRuntime(current, value[Expression.TypeId].kind),
    "scalar" as Expression.ScalarKind
  )

/** Merges expression nullability for null-propagating scalar operators. */
export const mergeNullabilityRuntime = (
  left: Expression.Nullability,
  right: Expression.Nullability = "never"
): Expression.Nullability =>
  left === "always" || right === "always"
    ? "always"
    : left === "maybe" || right === "maybe"
      ? "maybe"
      : "never"

/** Folds runtime nullability across a list of expressions. */
export const mergeNullabilityManyRuntime = (
  values: readonly Expression.Any[]
): Expression.Nullability =>
  values.reduce(
    (current, value) => mergeNullabilityRuntime(current, value[Expression.TypeId].nullability),
    "never" as Expression.Nullability
  )

export const booleanNullabilityRuntime = (values: readonly Expression.Any[]): Expression.Nullability => {
  if (values.every((value) => value[Expression.TypeId].nullability === "never")) return "never"
  if (values.every((value) => value[Expression.TypeId].nullability === "always")) return "always"
  return "maybe"
}

/** Merges dependency maps across a variadic expression input list. */
export const mergeManyDependencies = <Values extends readonly Expression.Any[]>(
  values: Values
): Record<TupleDependencies<Values>, true> =>
  values.reduce<Record<string, true>>(
    (current, value) => mergeDependencies(current, value[Expression.TypeId].dependencies) as Record<string, true>,
    {}
  ) as Record<TupleDependencies<Values>, true>

// A portable clause never masks an engine-specific expression or source.
// Analysis still visits every node to detect conflicting engines.
export const concreteDialect = (...dialects: readonly (string | undefined)[]): string => {
  for (const dialect of dialects) if (dialect !== undefined && dialect !== "standard") return dialect
  return "standard"
}

// Snapshot all record fields (including getters), without treating class
// methods or the prototype's constructor as SQL columns.
const sourceNames = (row: object): string[] => {
  const own = Object.getOwnPropertyNames(row)
  const parent = Object.getPrototypeOf(row)
  if (parent === Object.prototype || parent === null) return own
  const names = new Set(own)
  for (let proto = parent; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      const field = Object.getOwnPropertyDescriptor(proto, key)
      if (field && (field.get || typeof field.value !== "function")) names.add(key)
    }
  }
  return [...names]
}

export const sourceFields = <A>(row: Record<string, A>) =>
  sourceNames(row).map(name => [name, row[name]!] as const)

// A proxy can hide keys during enumeration. Until an insert target is known
// these keys cannot be distinguished from intentionally omitted defaults.
export const sourceInputs = /*#__PURE__*/ new WeakMap<object, readonly Record<string, unknown>[]>()

/** Collect the inputs and engine of a projection in one walk. */
export const selectionMetadata = (selection: SelectionShape, dialect = "standard") => {
  if (hasPresence(selection)) throw new Error("Selection.optional must be nested under a result key")
  // Most projections mention only one table or a pair of joined tables.
  const required: string[] = []
  let seen: Set<string> | undefined
  const visit = (value: SelectionShape): SelectionShape => {
    if (Expression.TypeId in value) {
      const state = value[Expression.TypeId]
      if (dialect === "standard") dialect = state.dialect
      for (const name of Object.keys(state.dependencies)) {
        if (seen ? seen.has(name) : required.includes(name)) continue
        required.push(name)
        if (seen) seen.add(name)
        else if (required.length === 8) seen = new Set(required)
      }
      return value
    }
    // Read every getter once before descending into nested selections.
    const keys = sourceNames(value)
    const snapshot: Record<string, SelectionShape> = {}
    for (const key of keys) {
      if (key === "__proto__") Object.defineProperty(snapshot, key, { value: value[key]!, enumerable: true, writable: true })
      else snapshot[key] = value[key]!
    }
    for (const key of keys) snapshot[key] = visit(snapshot[key]!)
    return Object.freeze(snapshot)
  }
  const fields = visit(selection)
  return { selection: fields, required, dialect }
}

/** Extracts the single top-level expression from a scalar subquery selection. */
export const extractSingleSelectedExpressionRuntime = (selection: SelectionShape): Expression.Any => {
  const values = Object.values(selection)
  const output = values[0]
  if (values.length !== 1 || !output || !(Expression.TypeId in output)) {
    throw new Error("scalar and quantified subqueries must project exactly one top-level expression")
  }
  return output
}

/** Converts the plan's runtime `required` metadata into a mutable string list. */
export const currentRequiredList = (required: unknown): string[] =>
  Array.isArray(required) ? [...required] : required === undefined ? [] : [required as string]
