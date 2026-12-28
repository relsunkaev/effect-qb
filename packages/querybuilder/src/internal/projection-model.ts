import * as Schema from "effect/Schema"

import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import { resolveImplicationScope, type ImplicationScope } from "./implication-runtime.js"
import { jsonMergeOperandNullability } from "./json/merge.js"
import type { PredicateFormula } from "./predicate/formula.js"
import { analyzeFormula, caseResults, predicateKeyOfExpression, type RuntimeContext } from "./predicate/runtime.js"
import { columnResultSchema } from "./result-schema.js"
import { flattenSelection, validateProjections, type FlattenedProjection, type Projection } from "./projections.js"
import * as Query from "./query/plan.js"
import * as RowSet from "./row-set.js"
import { expressionRuntimeSchema } from "./runtime/schema.js"

/** Logical source of a result column. Column references retain their SQL binding name. */
export type ProjectionOrigin =
  | { readonly kind: "column"; readonly tableName: string; readonly columnName: string }
  | { readonly kind: "expression"; readonly operation: string }

/** Resolved once per plan. The codec maps normalized database values to application values. */
export interface ProjectionColumn extends Projection {
  readonly codec: Schema.Top
  /** Type-side validation, including the predicates that narrowed this projection. */
  readonly resultSchema: Schema.Top
  readonly dbType: Expression.DbType.Any
  readonly driverValueMapping?: Expression.DriverValueMapping | undefined
  readonly nullability: Expression.Nullability
  readonly dialect: string
  readonly kind: Expression.ScalarKind
  readonly dependencies: readonly string[]
  readonly origin: ProjectionOrigin
}

const astOf = (expression: Expression.Any): ExpressionAst.Any =>
  (expression as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]

export interface ProjectionScope extends ImplicationScope {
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
  let cases: Map<ExpressionAst.CaseNode, readonly CaseResult[]> | undefined
  const scope: ProjectionScope = {
    ...resolveImplicationScope(available, assumptions),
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
    case "upper":
    case "lower":
    case "not":
      return resolve(ast.value)
    case "coalesce": {
      const inputs = ast.values.map(resolve)
      return inputs.includes("never") ? "never" : inputs.includes("maybe") ? "maybe" : "always"
    }
    case "concat":
      return ast.values.reduce<Expression.Nullability>((acc, value) =>
        Query.mergeNullabilityRuntime(acc, resolve(value)), "never")
    case "and":
    case "or":
      return ast.values.every((value) => resolve(value) === "never") ? "never" : "maybe"
    case "eq":
      return resolve(ast.left) === "never" && resolve(ast.right) === "never" ? "never" : "maybe"
    case "window":
      if ((ast.function === "firstValue" || ast.function === "lastValue") &&
        ast.value && nullability === "never" && resolve(ast.value) !== "never") return "maybe"
      return nullability
    case "min":
    case "max":
    case "sum":
    case "avg":
    case "scalarSubquery":
      // An inner query can return a value even for a missing outer join
      // (for example, a correlated count), or NULL when it has no row.
      return nullability
    case "case": {
      const modes = scope.branches(ast).map(({ expression, context }) => context.nullabilityOf(expression))
      return modes.every(mode => mode === modes[0]) ? modes[0]! : "maybe"
    }
  }
  if (nullability === "always") return "always"
  const key = predicateKeyOfExpression(expression)
  if (key !== undefined) {
    if (scope.nullKeys.has(key)) return "always"
    if (scope.nonNullKeys.has(key)) return "never"
  }
  const sources = Object.keys(dependencies)
  if (sources.some((name) => scope.absentSourceNames.has(name))) return "always"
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

const setColumns = (operands: readonly Query.Plan.Any[]): readonly ProjectionColumn[] => {
  const branches = operands.map(projectionColumns)
  if (branches.length === 1) return branches[0]!
  return Object.freeze(branches[0]!.map((first, index) => {
    const members = branches.map((branch) => branch[index]!)
    const nullability = members.every((part) => part.nullability === first.nullability)
      ? first.nullability : "maybe"
    let schema: Schema.Top | undefined
    return Object.freeze({
      alias: first.alias,
      path: first.path,
      codec: unionSchema(members.map((column) => column.codec)),
      get resultSchema() { return schema ??= unionSchema(members.map((column) => column.resultSchema)) },
      dbType: first.dbType,
      driverValueMapping: first.driverValueMapping,
      nullability,
      dialect: first.dialect,
      kind: first.kind,
      dependencies: Object.freeze([...new Set(members.flatMap((column) => column.dependencies))]),
      origin: first.origin
    })
  }))
}

/** Used by both derived sources and executors. Never retains rendered SQL or invocation params. */
export const projectionColumns = (plan: Query.Plan.Any): readonly ProjectionColumn[] => {
  const cached = columnsByPlan.get(plan)
  if (cached) return cached
  const operands = resultOperands(plan)
  if (operands) {
    const columns = setColumns(operands)
    columnsByPlan.set(plan, columns)
    return columns
  }
  const projections = flattenSelection(Query.getAst(plan).select as Record<string, unknown>)
  validateProjections(projections)
  const scope = projectionScope(plan[RowSet.TypeId].available, Query.getQueryState(plan).assumptions)
  let facts: RuntimeContext | undefined
  const describe = (
    { path, alias, expression }: FlattenedProjection,
    current: ProjectionScope
  ): ProjectionColumn => {
    const state = expression[Expression.TypeId]
    const ast = astOf(expression)
    let schema: Schema.Top | undefined
    const column: ProjectionColumn = {
      alias,
      path: Object.freeze(path),
      codec: expressionRuntimeSchema(expression, current) ?? Schema.Unknown,
      get resultSchema() {
        if (ast.kind === "case") {
          return schema ??= unionSchema(current.branches(ast).map((branch) =>
            describe({ path, alias, expression: branch.expression }, branch.context).resultSchema
          ))
        }
        return schema ??= columnResultSchema(
          column,
          predicateKeyOfExpression(expression),
          current === scope ? facts ??= analyzeFormula(scope.assumptions) : analyzeFormula(current.assumptions),
          ast.kind === "scalarSubquery" ? current.scalar(ast.plan).resultSchema : inherited.get(state)?.resultSchema
        )
      },
      dbType: state.dbType,
      driverValueMapping: state.driverValueMapping,
      nullability: effectiveNullability(expression, current),
      dialect: state.dialect,
      kind: state.kind,
      dependencies: Object.freeze(Object.keys(state.dependencies)),
      origin: ast.kind === "column"
        ? { kind: "column", tableName: ast.tableName, columnName: ast.columnName }
        : { kind: "expression", operation: ast.kind }
    }
    return Object.freeze(column)
  }
  const columns = projections.map((projection) => describe(projection, scope))
  columnsByPlan.set(plan, Object.freeze(columns))
  return columns
}
