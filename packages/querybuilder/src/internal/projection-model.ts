import * as Schema from "effect/Schema"

import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import { resolveImplicationScope, type ImplicationScope } from "./implication-runtime.js"
import { jsonMergeOperandNullability } from "./json/merge.js"
import { isExpression } from "./json/path-operation.js"
import type { StoredOf } from "./json/storage.js"
import type { PredicateFormula } from "./predicate/formula.js"
import { analyzeFormula, assumeFormulaTrue, caseResults, formulaOfExpression, predicateKeyOfExpression, trueFormula, type RuntimeContext } from "./predicate/runtime.js"
import { hasPresence } from "./presence.js"
import { columnResultSchema } from "./result-schema.js"
import { flattenSelection, validateProjections, type Projection } from "./projections.js"
import { inspectExpression } from "./query/inspect-expression.js"
import * as Query from "./query/plan.js"
import type { SqlFeature } from "./query/requirements.js"
import * as RowSet from "./row-set.js"
import { expressionRuntimeSchema, runtimeSchemaForDbType } from "./runtime/schema.js"

/** Logical source of a result column. Column references retain their SQL binding name. */
export type ProjectionOrigin =
  | { readonly kind: "column"; readonly tableName: string; readonly columnName: string }
  | { readonly kind: "expression"; readonly operation: string }

/** SQL bindings and features of the selected expressions, excluding unrelated clauses. */
export interface ProjectionMetadata {
  readonly dependencies: readonly string[]
  readonly requirements: readonly SqlFeature[]
  readonly extensions: readonly string[]
}

/** Stored value before decoding, including any SQL nullability on the expression. */
export type EncodedOf<Value extends Expression.Any> = StoredOf<Value>
/** Application value before narrowing or null extension by an enclosing query. */
export type DecodedOf<Value extends Expression.Any> = Query.ExpressionOutput<Value, {}>

/** The codec maps normalized database values to application values. */
export interface ExpressionMetadata<Value extends Expression.Any = Expression.Any> extends ProjectionMetadata {
  readonly codec: Schema.Top
  /** Type-side validation, including the predicates that narrowed this projection. */
  readonly resultSchema: Expression.Any extends Value ? Schema.Top : Schema.Codec<DecodedOf<Value>>
  readonly dbType: Expression.DbTypeOf<Value>
  readonly driverValueMapping?: Expression.DriverValueMapping | undefined
  readonly nullability: Expression.Any extends Value ? Expression.Nullability : Query.EffectiveNullability<Value, {}>
  readonly dialect: Value[typeof Expression.TypeId]["dialect"]
  readonly kind: Expression.KindOf<Value>
  readonly origin: ProjectionOrigin
}

/** A bound selection leaf after resolving this plan's join and predicate facts. */
export interface ProjectionColumn extends Projection, ExpressionMetadata {}

const astOf = (expression: Expression.Any): ExpressionAst.Any =>
  (expression as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]

export interface ProjectionScope extends ImplicationScope {
  readonly facts: RuntimeContext
  readonly nullabilityOf: (value: Expression.Any) => Expression.Nullability
  readonly branches: (ast: ExpressionAst.CaseNode) => readonly CaseResult[]
  readonly scalar: (plan: Query.Plan.Any) => ProjectionColumn
}
interface CaseResult {
  readonly expression: Expression.Any
  readonly context: ProjectionScope
}

// A CASE branch has its own join and predicate facts. Use the same reachable
// branches for the driver codec, effective nullability and decoded row schema.
const projectionScope = (
  available: Readonly<Record<string, RowSet.Source>>,
  assumptions: PredicateFormula
): ProjectionScope => {
  let facts: RuntimeContext | undefined
  let cases: Map<ExpressionAst.CaseNode, readonly CaseResult[]> | undefined
  const scope: ProjectionScope = {
    ...resolveImplicationScope(available, assumptions),
    get facts() { return facts ??= analyzeFormula(scope.assumptions) },
    nullabilityOf: (value) => effectiveNullability(value, scope),
    scalar: (plan) => projectionColumns(plan)[0]!,
    branches: (ast) => {
      const cached = cases?.get(ast)
      if (cached) return cached
      const results = caseResults(ast, scope.assumptions, scope.nullabilityOf).map((branch) => ({
        expression: branch.expression,
        context: projectionScope(available, branch.assumptions)
      }))
      cases ??= new Map()
      cases.set(ast, results)
      return results
    }
  }
  return scope
}

/** Mirrors expression nullability after the join and predicate facts of this scope. */
const effectiveNullability = (
  expression: Expression.Any,
  scope: ProjectionScope
): Expression.Nullability => {
  const { nullability, dialect, dependencies } = expression[Expression.TypeId]
  const ast = astOf(expression)
  const resolve = scope.nullabilityOf
  if (ast.kind === "customSql" && "resultNullability" in ast && "arguments" in ast && Array.isArray(ast.arguments)) {
    return ast.resultNullability === "propagate"
      ? ast.arguments.reduce((n: Expression.Nullability, arg: Expression.Any) =>
        Query.mergeNullabilityRuntime(n, resolve(arg)), "never")
      : nullability
  }
  switch (ast.kind) {
    case "jsonMerge":
    case "jsonConcat":
      if ((dialect === "postgres" || dialect === "mysql" || dialect === "sqlite") &&
        ast.left !== undefined && ast.right !== undefined) {
        return Query.mergeNullabilityRuntime(
          jsonMergeOperandNullability(dialect, ast.left, resolve),
          jsonMergeOperandNullability(dialect, ast.right, resolve)
        )
      }
      break
    case "isNull":
    case "isNotNull":
    case "isDistinctFrom":
    case "isNotDistinctFrom":
    case "count":
    case "exists":
    case "jsonBuildObject":
    case "jsonBuildArray":
      return "never"
    case "jsonHasKey":
    case "jsonKeyExists":
    case "jsonHasAnyKeys":
    case "jsonHasAllKeys":
    case "jsonPathExists":
      if (ast.kind === "jsonPathExists" && ast.base && isExpression(ast.query)) {
        return Query.mergeNullabilityRuntime(resolve(ast.base), resolve(ast.query))
      }
      if (ast.base) return resolve(ast.base)
      break
    case "jsonTypeOf":
    case "jsonLength":
    case "jsonKeys":
    case "jsonStripNulls":
      if (ast.value && resolve(ast.value) === "always") return "always"
      break
    case "upper":
    case "lower":
    case "abs":
    case "negate":
    case "round":
    case "collate":
    case "cast":
    case "not":
      return resolve(ast.value)
    case "coalesce": {
      const inputs = ast.values.map(resolve)
      return inputs.includes("never") ? "never" : inputs.includes("maybe") ? "maybe" : "always"
    }
    case "concat":
      return ast.values.reduce<Expression.Nullability>((acc, value) =>
        Query.mergeNullabilityRuntime(acc, resolve(value)), "never")
    case "in":
    case "notIn":
    case "between":
    case "and":
    case "or": {
      // A matching candidate or a false bound can decide the result even
      // when another candidate or bound is NULL.
      const inputs = ast.values.map(resolve)
      if (ast.kind !== "and" && ast.kind !== "or" && inputs[0] === "always") return "always"
      return inputs.every(mode => mode === inputs[0]) ? inputs[0]! : "maybe"
    }
    case "window":
      if ((ast.function === "firstValue" || ast.function === "lastValue") &&
        ast.value && nullability === "never" && resolve(ast.value) !== "never") return "maybe"
      return nullability
    case "min":
    case "max":
    case "sum":
    case "avg":
    case "inSubquery":
    case "comparisonAny":
    case "comparisonAll":
    case "scalarSubquery":
      // A missing outer source doesn't preclude a correlated count or an
      // empty set, where even NULL IN (...) is FALSE and NULL = ALL (...) TRUE.
      return nullability
    case "case": {
      const modes = scope.branches(ast).map(({ expression, context }) => context.nullabilityOf(expression))
      return modes.every(mode => mode === modes[0]) ? modes[0]! : "maybe"
    }
    default:
      // The remaining binary operators are strict. Division and modulo
      // can also yield NULL for a zero divisor even with non-NULL inputs.
      if ("left" in ast && "right" in ast && ast.left && ast.right) {
        const inputs = Query.mergeNullabilityRuntime(resolve(ast.left), resolve(ast.right))
        return ast.kind === "divide" || ast.kind === "modulo"
          ? Query.mergeNullabilityRuntime(nullability, inputs)
          : inputs
      }
  }
  if (nullability === "always") return "always"
  if ("base" in ast && ast.base && resolve(ast.base) === "always") return "always"
  const key = predicateKeyOfExpression(expression)
  if (key !== undefined) {
    if (scope.nullKeys.has(key)) return "always"
    if (scope.nonNullKeys.has(key)) return "never"
  }
  const sources = Object.keys(dependencies)
  // Dependencies track SQL scope. Only direct references are necessarily
  // NULL when a source is missing. Wrappers need their own propagation rule.
  if (sources.some((name) => scope.absentSourceNames.has(name))) return ast.kind === "column" ? "always" : "maybe"
  return sources.some((name) => scope.sourceModes.get(name) === "optional") ? "maybe" : nullability
}

// Rebinding preserves the wire codec and the type-side constraints independently.
// A projection alias reuses its expression state, so look up the state rather than the wrapper.
const inherited = new WeakMap<object, ProjectionColumn>()
export const inheritProjection = <A extends Expression.Any>(value: A, column: ProjectionColumn): A => {
  inherited.set(value[Expression.TypeId], column)
  return value
}

const columnsByPlan = new WeakMap<Query.Plan.Any, readonly ProjectionColumn[]>()

/** INTERSECT and EXCEPT filter their left operand. Only UNION contributes additional row shapes. */
export const resultOperands = (plan: Query.Plan.Any): readonly Query.Plan.Any[] | undefined => {
  const ast = Query.getAst(plan)
  if (ast.kind !== "set" || !ast.setBase) return undefined
  return [
    ast.setBase as Query.Plan.Any,
    ...(ast.setOperations ?? []).flatMap((op) => op.kind === "union" ? [op.query as Query.Plan.Any] : [])
  ]
}

export const unionSchema = (schemas: readonly Schema.Top[]): Schema.Top => {
  const options = [...new Set(schemas)]
  return options.length === 1 ? options[0]! : Schema.Union(options)
}

const unique = <A>(values: readonly A[]): readonly A[] => Object.freeze([...new Set(values)])

export const projectionMetadata = (columns: readonly ProjectionColumn[]): ProjectionMetadata =>
  Object.freeze({
    dependencies: unique(columns.flatMap((column) => column.dependencies)),
    requirements: unique(columns.flatMap((column) => column.requirements)),
    extensions: unique(columns.flatMap((column) => column.extensions))
  })

// An arm with a provably absent group never decodes that group's fields.
// Including its NULLs in the codec union would hide a present JSON null.
type ScopedColumn = ProjectionColumn & { readonly unreachable?: boolean }

const setColumns = (branches: readonly (readonly ScopedColumn[])[]): readonly ScopedColumn[] => {
  if (branches.length === 1) return branches[0]!
  return Object.freeze(branches[0]!.map((first, index) => {
    const members = branches.map((branch) => branch[index]!).filter(column => !column.unreachable)
    if (members.length <= 1) return members[0] ?? first
    const nullability = members.every((part) => part.nullability === first.nullability)
      ? first.nullability : "maybe"
    let schema: Schema.Top | undefined
    let metadata: ProjectionMetadata | undefined
    return Object.freeze({
      alias: first.alias,
      path: first.path,
      ...(first.presence ? { presence: true as const } : {}),
      codec: unionSchema(members.map((column) => column.codec)),
      get resultSchema() { return schema ??= unionSchema(members.map((column) => column.resultSchema)) },
      dbType: first.dbType,
      driverValueMapping: first.driverValueMapping,
      nullability,
      dialect: first.dialect,
      kind: first.kind,
      get dependencies() { return (metadata ??= projectionMetadata(members)).dependencies },
      get requirements() { return (metadata ??= projectionMetadata(members)).requirements },
      get extensions() { return (metadata ??= projectionMetadata(members)).extensions },
      origin: first.origin
    })
  }))
}

const describe = <Binding extends object>(
  expression: Expression.Any,
  scope: ProjectionScope,
  binding: Binding
): Binding & ExpressionMetadata => {
  const state = expression[Expression.TypeId]
  // Unbound column definitions carry scalar state, but have no SQL reference yet.
  const ast = astOf(expression)
  let schema: Schema.Top | undefined
  let inspection: ReturnType<typeof inspectExpression> | undefined
  const codec = ast ? expressionRuntimeSchema(expression, scope) : state.runtimeSchema ?? runtimeSchemaForDbType(state.dbType)
  const column: Binding & ExpressionMetadata = {
    ...binding,
    codec: codec ?? Schema.Unknown,
    get resultSchema(): Schema.Top {
      if (ast?.kind === "case") {
        return schema ??= unionSchema(scope.branches(ast).map((branch) =>
          describe(branch.expression, branch.context, {}).resultSchema
        ))
      }
      return schema ??= columnResultSchema(
        column,
        ast && predicateKeyOfExpression(expression),
        scope.facts,
        ast?.kind === "scalarSubquery" ? scope.scalar(ast.plan).resultSchema : inherited.get(state)?.resultSchema
      )
    },
    dbType: state.dbType,
    driverValueMapping: state.driverValueMapping,
    nullability: ast ? scope.nullabilityOf(expression) : state.nullability,
    dialect: state.dialect,
    kind: state.kind,
    dependencies: Object.freeze(Object.keys(state.dependencies)),
    get requirements() { return (inspection ??= inspectExpression(expression)).requirements },
    get extensions() { return (inspection ??= inspectExpression(expression)).extensions },
    origin: Object.freeze(ast?.kind === "column"
      ? { kind: "column", tableName: ast.tableName, columnName: ast.columnName }
      : { kind: "expression", operation: ast?.kind ?? "unboundColumn" })
  }
  return Object.freeze(column)
}

const descriptions = new WeakMap<Expression.Any, ExpressionMetadata>()

/** Describe a scalar on its own. Use compile(plan).columns for context-sensitive facts. */
export function describeExpression<Value extends Expression.Any>(expression: Value): ExpressionMetadata<Value>
export function describeExpression(expression: Expression.Any): ExpressionMetadata {
  let metadata = descriptions.get(expression)
  if (!metadata) {
    metadata = describe(expression, projectionScope({}, trueFormula()), {})
    descriptions.set(expression, metadata)
  }
  return metadata
}

/** Used by both derived sources and executors. Never retains rendered SQL or invocation params. */
export const projectionColumns = (plan: Query.Plan.Any): readonly ProjectionColumn[] => {
  const cached = columnsByPlan.get(plan)
  if (cached) return cached
  const operands = resultOperands(plan)
  if (operands) {
    const columns = setColumns(operands.map(projectionColumns))
    columnsByPlan.set(plan, columns)
    return columns
  }
  const projections = flattenSelection(Query.getAst(plan).select as Record<string, unknown>)
  validateProjections(projections)
  const scope = projectionScope(plan[RowSet.TypeId].available, Query.getQueryState(plan).assumptions)
  const columns = projections.map(({ path, expression, ...binding }) =>
    describe(expression, scope, { ...binding, path: Object.freeze(path) })
  )
  columnsByPlan.set(plan, Object.freeze(columns))
  return columns
}

/**
 * Traverse in the same order as flattenSelection. Ordinary leaves reuse their
 * compiled column. A presence check adds evidence only inside its own object,
 * so derived SQL columns and siblings retain their outer nullability.
 */
export const applicationProjection = (plan: Query.Plan.Any): {
  readonly columns: readonly ScopedColumn[]
  readonly schema: Schema.Top
} => {
  const operands = resultOperands(plan)
  if (operands) {
    const branches = operands.map(applicationProjection)
    return {
      columns: setColumns(branches.map(branch => branch.columns)),
      schema: unionSchema(branches.map(branch => branch.schema))
    }
  }
  const columns = projectionColumns(plan).slice()
  const available = plan[RowSet.TypeId].available
  let index = 0
  const visit = (value: Query.SelectionShape, scope?: ProjectionScope, unreachable = false): Schema.Top => {
    if (Expression.TypeId in value) {
      if (scope) {
        const { path, alias } = columns[index]!
        columns[index] = describe(value, scope, { path, alias, unreachable })
      }
      return columns[index++]!.resultSchema
    }
    const test = hasPresence(value) ? value.$present : undefined
    let mode: Expression.Nullability = "never"
    if (test) {
      scope ??= projectionScope(available, Query.getQueryState(plan).assumptions)
      mode = scope.nullabilityOf(test[ExpressionAst.TypeId].value)
      scope = projectionScope(available, assumeFormulaTrue(scope.assumptions, formulaOfExpression(test)))
    }
    const fields = Object.entries(value).flatMap(([key, child]) => {
      if (test && key === "$present") {
        index++
        return []
      }
      return [[key, visit(child, scope, unreachable || mode === "always")] as const]
    })
    const schema = Schema.Struct(Object.fromEntries(fields))
    return mode === "never" ? schema : mode === "maybe" ? Schema.NullOr(schema) : Schema.Null
  }
  return { columns, schema: visit(Query.getAst(plan).select) }
}
