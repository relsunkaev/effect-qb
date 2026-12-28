import { parse, toSql, type Expr } from "pgsql-ast-parser"
import { extractCollations } from "./postgres-catalog-refs.js"
import { canonicalizePostgresTypeName } from "./postgres-type-utils.js"

// A bare cast can match a column with a type modifier (e.g. varchar(10)).
// Keep the schema and quoted spelling to distinguish "Text" from text.
const assignmentType = (name: string) => canonicalizePostgresTypeName(name).replace(/\([^()]+\)$/, "")

// pg_get_expr deparses values with explicit casts. Removing casts *inside* an
// expression can change operator resolution, e.g. integer vs numeric division.
const assignmentLiteral = (expression: Expr, kind: string): Expr => {
  if (expression.type !== "cast" || "arrayOf" in expression.to || expression.to.config) return expression
  const target = assignmentType(toSql.dataType(expression.to))
  const literal = expression.operand
  if (target === kind && ["string", "integer", "numeric", "boolean"].includes(literal.type)) return literal
  if (literal.type === "string" && kind === "varchar" && target === "text") return literal
  return expression
}

// Only compare a single trailing collation on a simple operand. Removing it
// from a compound expression would lose which subexpression it applies to.
const collated = (sql: string, kind: string): string | undefined => {
  const { input, trailing } = extractCollations(sql)
  if (!trailing) return undefined
  try {
    const operand = parse(input, "expr")
    if (operand.type === "binary" || operand.type === "unary") return undefined
    return `${toSql.expr(assignmentLiteral(operand, kind))} COLLATE ${trailing}`
  } catch {
    return undefined
  }
}

// Compare deparsed defaults and checks without ever using this representation for executable DDL.
const comparable = (sql: string | undefined, baseType: string, check: boolean): string | undefined => {
  if (sql === undefined) return undefined
  // The parser converts numbers to JS values, losing precision and trailing
  // zeroes. PostgreSQL can observe decimal scale via scale() or a text cast.
  const tokens = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, " ")
  if (/\d(?:\.?\d){15}/.test(tokens)) return sql.trim()
  const scales = tokens.match(/\.\d+/g)?.map(fraction => fraction.length - 1)
  const key = (value: string) => scales ? JSON.stringify([value, scales]) : value
  const kind = assignmentType(baseType)
  try {
    const expression = parse(sql, "expr")
    if (!check) return key(toSql.expr(assignmentLiteral(expression, kind)))
    if (expression.type === "binary" && ["=", "!=", "<", ">", "<=", ">="].includes(expression.op) &&
      expression.left.type === "ref" && expression.left.name === "value") {
      return key(toSql.expr({ ...expression, right: assignmentLiteral(expression.right, kind) }))
    }
    return key(toSql.expr(expression))
  } catch {
    // Preserve PostgreSQL syntax beyond the parser's coverage.
    return key(collated(sql, kind) ?? sql.trim())
  }
}

export const comparableDefault = (sql: string | undefined, baseType: string) => comparable(sql, baseType, false)
export const comparableDomainCheck = (sql: string | undefined, baseType: string) => comparable(sql, baseType, true)
