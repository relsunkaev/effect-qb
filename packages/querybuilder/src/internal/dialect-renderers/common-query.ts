import * as Expression from "../scalar.js"
import { expressionNode } from "../query/visitor.js"
import type * as QueryAst from "../query/ast.js"
import type { RenderState, SqlDialect, RenderedAst } from "../dialect.js"
import { flattenSelection, type Projection } from "../projections.js"
import { renderSelectSql } from "../runtime/driver-value-mapping.js"
import { expressionDriverContext } from "./common-expression.js"

export const selectionProjections = (selection: Record<string, unknown>): readonly Projection[] =>
  flattenSelection(selection).map(({ path, alias }) => ({
    path,
    alias
  }))

// An untyped PostgreSQL SELECT parameter becomes text before an outer query
// can infer its type. Preserve numeric comparisons and dates across that
// boundary, including VALUES sources lowered to UNION ALL. JS numbers use
// float8 to avoid the precision loss of float4 or integral truncation.
export const renderProjectedExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const sql = dialect.renderExpression(expression, state, dialect)
  if (dialect.name !== "postgres") return sql
  const ast = expressionNode(expression)
  if (ast.kind !== "literal") return sql
  const { kind } = expression[Expression.TypeId].dbType
  if (typeof ast.value === "number" && (kind === "real" || kind === "float8")) return `cast(${sql} as float8)`
  if (ast.value instanceof Date && kind === "timestamp") return `cast(${sql} as timestamp)`
  return sql
}

export const renderSelectionList = (
  selection: Record<string, unknown>,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  const flattened = flattenSelection(selection)
  const projections = selectionProjections(selection)
  const sql = flattened.map(({ expression, alias }) => {
    const value = renderProjectedExpression(expression, state, dialect)
    // Driver transport belongs only at the result boundary. Derived columns,
    // views and insert-select rows must retain database-native values.
    const selected = state.projection === "server" ? value
      : renderSelectSql(value, expressionDriverContext(expression, state, dialect))
    return `${selected} as ${dialect.quoteIdentifier(alias)}`
  }).join(", ")
  return {
    sql,
    projections
  }
}

export const renderSelectClauses = (
  ast: QueryAst.Ast<Record<string, unknown>, any, QueryAst.QueryStatement>,
  state: RenderState,
  dialect: SqlDialect
): readonly string[] => {
  const clauses: string[] = []
  if (ast.from) {
    clauses.push(`from ${dialect.renderSourceReference(ast.from.source, ast.from.tableName, ast.from.baseTableName, state, dialect)}`)
  }
  for (const join of ast.joins) {
    const source = dialect.renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)
    clauses.push(
      join.kind === "cross"
        ? `cross join ${source}`
        : `${join.kind} join ${source} on ${dialect.renderExpression(join.on!, state, dialect)}`
    )
  }
  if (ast.where.length > 0) {
    clauses.push(`where ${ast.where.map((entry: QueryAst.WhereClause) => dialect.renderExpression(entry.predicate, state, dialect)).join(" and ")}`)
  }
  if (ast.groupBy.length > 0) {
    clauses.push(`group by ${ast.groupBy.map((value: QueryAst.Ast["groupBy"][number]) => dialect.renderExpression(value, state, dialect)).join(", ")}`)
  }
  if (ast.having.length > 0) {
    clauses.push(`having ${ast.having.map((entry: QueryAst.HavingClause) => dialect.renderExpression(entry.predicate, state, dialect)).join(" and ")}`)
  }
  if (ast.orderBy.length > 0) {
    clauses.push(`order by ${ast.orderBy.map((entry: QueryAst.OrderByClause) => `${dialect.renderExpression(entry.value, state, dialect)} ${entry.direction}`).join(", ")}`)
  }
  if (ast.limit) {
    clauses.push(`limit ${dialect.renderExpression(ast.limit, state, dialect)}`)
  } else if (ast.offset && dialect.name === "mysql") {
    clauses.push("limit 18446744073709551615")
  } else if (ast.offset && dialect.name === "sqlite") {
    clauses.push("limit -1")
  }
  if (ast.offset) {
    clauses.push(`offset ${dialect.renderExpression(ast.offset, state, dialect)}`)
  }
  return clauses
}
