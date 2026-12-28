import { parse, toSql, type Expr } from "pgsql-ast-parser"
import { inferPostgresTypeKind } from "./postgres-type-utils.js"

// pg_get_expr deparses values with explicit casts. Removing casts *inside* an
// expression can change operator resolution, e.g. integer vs numeric division.
const assignmentLiteral = (expression: Expr, kind: string): Expr => {
  if (expression.type !== "cast" || "arrayOf" in expression.to ||
    expression.to.schema || expression.to.config) return expression
  const target = inferPostgresTypeKind(expression.to.name)
  const literal = expression.operand
  if (target === kind && ["string", "integer", "numeric", "boolean"].includes(literal.type)) return literal
  if (literal.type === "string" && kind === "varchar" && target === "text") return literal
  return expression
}

// Compare deparsed defaults and checks without ever using this representation for executable DDL.
const comparable = (sql: string | undefined, baseType: string, check: boolean): string | undefined => {
  if (sql === undefined) return undefined
  try {
    // pgsql-ast-parser converts numeric tokens to JS numbers. Avoid precision loss.
    const tokens = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "")
    if (/\d(?:\.?\d){15}/.test(tokens)) return sql.trim()
    const expression = parse(sql, "expr")
    const kind = inferPostgresTypeKind(baseType)
    if (!check) return toSql.expr(assignmentLiteral(expression, kind))
    if (expression.type === "binary" && ["=", "!=", "<", ">", "<=", ">="].includes(expression.op) &&
      expression.left.type === "ref" && expression.left.name === "value") {
      return toSql.expr({ ...expression, right: assignmentLiteral(expression.right, kind) })
    }
    return toSql.expr(expression)
  } catch {
    // Preserve PostgreSQL syntax beyond the parser's coverage.
    return sql.trim()
  }
}

export const comparableDefault = (sql: string | undefined, baseType: string) => comparable(sql, baseType, false)
export const comparableDomainCheck = (sql: string | undefined, baseType: string) => comparable(sql, baseType, true)
