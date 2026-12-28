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

// pgsql-ast-parser has no COLLATE expression node. Parse a trailing collation
// and its operand independently. Both must parse, so words inside literals
// cannot act as a clause. Preserve schema qualification and quoted case.
const collated = (sql: string, kind: string): string | undefined => {
  for (const clause of sql.matchAll(/\s+collate\s+/gi)) {
    const tail = sql.slice(clause.index + clause[0].length).trim()
    const name = tail.replace(/[)\s]+$/, "")
    try {
      const collation = parse(name, "expr")
      if (collation.type !== "ref") continue
      const operand = parse(sql.slice(0, clause.index) + tail.slice(name.length), "expr")
      if (operand.type === "binary" || operand.type === "unary") continue
      return `${toSql.expr(assignmentLiteral(operand, kind))} COLLATE ${toSql.expr(collation)}`
    } catch {
      // A literal or quoted identifier may itself contain the word COLLATE.
    }
  }
  return undefined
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
    return collated(sql, inferPostgresTypeKind(baseType)) ?? sql.trim()
  }
}

export const comparableDefault = (sql: string | undefined, baseType: string) => comparable(sql, baseType, false)
export const comparableDomainCheck = (sql: string | undefined, baseType: string) => comparable(sql, baseType, true)
