import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import { isPrimitiveValue, primitiveTag } from "../runtime/value.js"
import * as Table from "../table.js"
import * as RowSet from "../row-set.js"
import { flattenSelection } from "../projections.js"
import {
  allDialects, collectUnboundedMutations, deterministicOrdering, tableName,
  type QueryAnalysis, type SourceDependency, type TableAccess, type UnboundedMutation
} from "./analysis.js"
import type { Plan } from "./plan.js"
import { supportedDialects, sqlFeatures } from "./requirements.js"
import * as Ast from "./ast.js"
import { expressionNode, structuredSource } from "./visitor.js"

// Only primitive expressions with no user hooks are stable across renders.
// Keep mutable literals, parameter markers and custom SQL invocation-local.
export const stableExpression = (
  value: Expression.Any,
  node: ExpressionAst.Any,
  check?: (value: Expression.Any) => boolean
): boolean => {
  const { dbType, driverValueMapping, runtimeSchema } = value[Expression.TypeId]
  if (driverValueMapping || dbType.driverValueMapping || "element" in dbType || "base" in dbType) return false
  switch (node.kind) {
    case "column": return !node.casing && !!primitiveTag(runtimeSchema)
    case "literal": return isPrimitiveValue(runtimeSchema, node.value)
    case "not": case "isNull": case "isNotNull":
      return !check || check(node.value)
    case "eq": case "neq": case "lt": case "lte": case "gt": case "gte": case "like":
      return !check || check(node.left) && check(node.right)
    case "and": case "or": case "in": case "notIn": case "between":
      return !check || node.values.every(check)
    default: return false
  }
}

interface PlanFacts {
  readonly tables: TableAccess[]
  readonly dependencies: SourceDependency[]
  parameters: number
  concrete?: boolean
}

// A single scope of physical tables and scalar expressions needs no CTE,
// grouping or feature analysis. Anything else goes through full inspection.
export const simpleFields = (plan: Plan.Any, dialect: string, facts?: PlanFacts) => {
  const ast = plan[Ast.TypeId]
  const update = ast.kind === "update"
  const source = update ? ast.target : ast.from
  if (!source || ast.lock || ast.distinct || ast.distinctOn ||
      ast.fromSources?.length || ast.groupBy.length || ast.having.length || ast.setBase || ast.setOperations) return
  if (update) {
    if (ast.from || ast.joins.length || ast.targets?.length !== 1 || ast.targets[0] !== source ||
        ast.orderBy.length || ast.limit || ast.offset) return
  } else if (ast.kind !== "select") return
  const compatible = (name: string | undefined) => {
    if (!name || name === "standard") return true
    if (facts) facts.concrete = true
    return name === dialect
  }
  if (!compatible(plan[RowSet.TypeId].dialect)) return

  const first = source.tableName
  // A JOIN predicate cannot refer to sources introduced by a later JOIN.
  const sources = ast.joins.length ? new Set<string>() : undefined
  const add = (clause: Ast.FromClause | Ast.JoinClause) => {
    const table = clause.source as Table.AnyTable
    const state = table?.[Table.TypeId]
    if (!state || state.casing || structuredSource(table) || sources?.has(clause.tableName) ||
        !compatible(table[RowSet.TypeId]?.dialect)) return false
    if (facts) {
      const schemaName = state.schemaName ?? "public"
      facts.tables.push(Object.freeze({
        scope: 0, name: state.baseName, schemaName, alias: clause.tableName, access: update ? "write" : "read",
        physicalSchemaName: schemaName, physicalName: state.baseName
      }))
    }
    sources?.add(clause.tableName)
    return true
  }
  const scalar = (value: Expression.Any): boolean => {
    const node = expressionNode(value)
    if (!node || !compatible(value[Expression.TypeId].dialect)) return false
    if (node.kind === "column" && !(sources ? sources.has(node.tableName) : first === node.tableName)) return false
    if (facts) {
      const db = value[Expression.TypeId].dbType
      if ("extension" in db || "fields" in db || "subtype" in db) return false
      if (node.kind === "literal") facts.parameters++
      if (node.kind === "column") facts.dependencies.push(Object.freeze({
        scope: 0, sourceScope: 0, source: node.tableName, column: node.columnName
      }))
    }
    return stableExpression(value, node, scalar)
  }

  if (!add(source)) return
  for (const join of ast.joins) {
    if (join.kind !== "left" && join.kind !== "inner" && join.kind !== "cross") return
    if (!add(join) || (join.on && !scalar(join.on))) return
  }
  // Preserve visitor order for the public dependency list.
  const fields = flattenSelection(ast.select)
  if (update) {
    Table.assertWritable(source.source)
    if (fields.length && !returningDialects.some(engine => engine === dialect)) return
  } else if (!fields.length) return
  for (const { expression } of fields) {
    if (expressionNode(expression)?.kind !== "column" || !scalar(expression)) return
  }
  if (update) {
    for (const entry of ast.set!) if (entry.tableName !== undefined || !scalar(entry.value)) return
  }
  for (const term of ast.where) if (!scalar(term.predicate)) return
  for (const term of ast.orderBy) {
    if ((term.direction !== "asc" && term.direction !== "desc") || !scalar(term.value)) return
  }
  if ((ast.limit && !scalar(ast.limit)) || (ast.offset && !scalar(ast.offset))) return
  return fields
}

const empty: readonly never[] = /*#__PURE__*/ Object.freeze([])
const returning = /*#__PURE__*/ Object.freeze(["returning"] as const)
const returningDialects = /*#__PURE__*/ Object.freeze(supportedDialects.filter(engine => sqlFeatures.returning[engine]))
const writeOnly = /*#__PURE__*/ Object.freeze(["write"] as const)
const readOnly = /*#__PURE__*/ Object.freeze(["read"] as const)

// Collect the complete report during validation. Expressions with their
// own capabilities or type extensions require the general query visitor.
export const inspectSimple = (plan: Plan.Any, dialect: string) => {
  const ast = plan[Ast.TypeId]
  if (ast.kind !== "select" && ast.kind !== "update") return
  const facts: PlanFacts = { tables: [], dependencies: [], parameters: 0 }
  const fields = simpleFields(plan, dialect, facts)
  if (!fields) return
  const update = ast.kind === "update"
  const unbounded: UnboundedMutation[] | undefined = update ? [] : undefined
  if (unbounded) collectUnboundedMutations(ast, unbounded)
  const names = facts.tables.map(table => tableName(table.name, table.schemaName))
  const tables = Object.freeze(names.length === 1 ? names : [...new Set(names)])
  const returnsRows = update && fields.length > 0
  const analysis: QueryAnalysis = Object.freeze({
    statement: ast.kind, deterministicOrdering: deterministicOrdering(ast),
    tables: Object.freeze(facts.tables), reads: update ? empty : tables, writes: update ? tables : empty,
    requirements: returnsRows ? returning : empty,
    dialects: facts.concrete ? Object.freeze(supportedDialects.filter(name => name === dialect)) :
      returnsRows ? returningDialects : allDialects,
    capabilities: update ? writeOnly : readOnly, extensions: empty,
    dependencies: Object.freeze(facts.dependencies), ctes: empty, parameters: facts.parameters, opaque: false,
    unboundedMutations: unbounded ? Object.freeze(unbounded) : empty
  })
  return { fields, analysis }
}
