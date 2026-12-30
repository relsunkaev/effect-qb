import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import { isPrimitiveValue, primitiveTag } from "../runtime/value.js"
import * as Table from "../table.js"
import * as RowSet from "../row-set.js"
import { flattenSelection } from "../projections.js"
import { deterministicOrdering, tableName, type QueryAnalysis, type SourceDependency, type TableAccess } from "./analysis.js"
import type { Plan } from "./plan.js"
import { supportedDialects } from "./requirements.js"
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

interface SelectFacts {
  readonly tables: TableAccess[]
  readonly dependencies: SourceDependency[]
  parameters: number
  concrete?: boolean
}

// A single scope of physical tables and scalar expressions needs no CTE,
// grouping or feature analysis. Anything else goes through full inspection.
export const simpleSelection = (plan: Plan.Any, dialect: string, facts?: SelectFacts) => {
  const ast = plan[Ast.TypeId]
  if (ast.kind !== "select" || !ast.from || ast.lock || ast.distinct || ast.distinctOn ||
      ast.fromSources?.length || ast.groupBy.length || ast.having.length || ast.setBase || ast.setOperations) return
  const compatible = (name: string | undefined) => {
    if (!name || name === "standard") return true
    if (facts) facts.concrete = true
    return name === dialect
  }
  if (!compatible(plan[RowSet.TypeId].dialect)) return

  const first = ast.from.tableName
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
        scope: 0, name: state.baseName, schemaName, alias: clause.tableName, access: "read",
        physicalName: state.baseName, physicalSchemaName: schemaName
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

  if (!add(ast.from)) return
  for (const join of ast.joins) {
    if (join.kind !== "left" && join.kind !== "inner" && join.kind !== "cross") return
    if (!add(join) || (join.on && !scalar(join.on))) return
  }
  // Preserve visitor order for the public dependency list.
  const fields = flattenSelection(ast.select)
  if (!fields.length) return
  for (const { expression } of fields) {
    if (expressionNode(expression)?.kind !== "column" || !scalar(expression)) return
  }
  for (const term of ast.where) if (!scalar(term.predicate)) return
  for (const term of ast.orderBy) {
    if ((term.direction !== "asc" && term.direction !== "desc") || !scalar(term.value)) return
  }
  if ((ast.limit && !scalar(ast.limit)) || (ast.offset && !scalar(ast.offset))) return
  return fields
}

const empty: readonly never[] = /*#__PURE__*/ Object.freeze([])
const dialectsAll = /*#__PURE__*/ Object.freeze([...supportedDialects])
const readOnly = /*#__PURE__*/ Object.freeze(["read"] as const)

// Collect the complete read report during validation. Expressions with their
// own capabilities or type extensions require the general query visitor.
export const inspectSelect = (plan: Plan.Any, dialect: string) => {
  const facts: SelectFacts = { tables: [], dependencies: [], parameters: 0 }
  const fields = simpleSelection(plan, dialect, facts)
  if (!fields) return
  const reads = new Set<string>()
  for (const table of facts.tables) reads.add(tableName(table.name, table.schemaName))
  const analysis: QueryAnalysis = Object.freeze({
    statement: "select", deterministicOrdering: deterministicOrdering(plan[Ast.TypeId]),
    tables: Object.freeze(facts.tables), reads: Object.freeze([...reads]), writes: empty,
    requirements: empty, capabilities: readOnly, extensions: empty,
    dialects: facts.concrete ? Object.freeze(supportedDialects.filter(name => name === dialect)) : dialectsAll,
    dependencies: Object.freeze(facts.dependencies), ctes: empty, parameters: facts.parameters, opaque: false,
    unboundedMutations: empty
  })
  return { fields, analysis }
}
