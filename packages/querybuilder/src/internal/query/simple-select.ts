import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import { isPrimitiveValue, primitiveTag } from "../runtime/value.js"
import * as Table from "../table.js"
import * as RowSet from "../row-set.js"
import { flattenSelection } from "../projections.js"
import type { Plan } from "./plan.js"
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

// A single scope of physical tables and scalar expressions needs no CTE,
// grouping or feature analysis. Anything else goes through full inspection.
export const simpleSelection = (plan: Plan.Any, dialect: string) => {
  const ast = plan[Ast.TypeId]
  if (ast.kind !== "select" || !ast.from || ast.lock || ast.distinct || ast.distinctOn ||
      ast.groupBy.length || ast.having.length || ast.setBase || ast.setOperations) return
  const compatible = (name: string | undefined) => !name || name === "standard" || name === dialect
  if (!compatible(plan[RowSet.TypeId].dialect)) return

  const first = ast.from.tableName
  // A JOIN predicate cannot refer to sources introduced by a later JOIN.
  const sources = ast.joins.length ? new Set<string>() : undefined
  const add = (clause: Ast.FromClause | Ast.JoinClause) => {
    const table = clause.source as Table.AnyTable
    const state = table?.[Table.TypeId]
    if (!state || state.casing || structuredSource(table) || sources?.has(clause.tableName) ||
        !compatible(table[RowSet.TypeId]?.dialect)) return false
    sources?.add(clause.tableName)
    return true
  }
  const scalar = (value: Expression.Any): boolean => {
    const node = expressionNode(value)
    if (!node || !compatible(value[Expression.TypeId].dialect)) return false
    if (node.kind === "column" && !(sources ? sources.has(node.tableName) : first === node.tableName)) return false
    return stableExpression(value, node, scalar)
  }

  if (!add(ast.from)) return
  for (const join of ast.joins) {
    if (join.kind !== "left" && join.kind !== "inner" && join.kind !== "cross") return
    if (!add(join) || (join.on && !scalar(join.on))) return
  }
  for (const term of ast.where) if (!scalar(term.predicate)) return
  for (const term of ast.orderBy) {
    if ((term.direction !== "asc" && term.direction !== "desc") || !scalar(term.value)) return
  }
  if ((ast.limit && !scalar(ast.limit)) || (ast.offset && !scalar(ast.offset))) return
  const fields = flattenSelection(ast.select)
  if (!fields.length) return
  for (const { expression } of fields) {
    if (expressionNode(expression)?.kind !== "column" || !scalar(expression)) return
  }
  return fields
}
