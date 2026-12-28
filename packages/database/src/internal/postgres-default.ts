import { normalizeDdlExpressionSql, type ColumnModel, type DdlExpressionLike, type TableModel } from "effect-qb/postgres/metadata"
import { astMapper, parse, toSql, type Expr, type IAstMapper } from "pgsql-ast-parser"
import { catalogName, extractCollations } from "./postgres-catalog-refs.js"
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
const collated = (sql: string, kind: string | undefined, mapper?: IAstMapper): string | undefined => {
  const { input, trailing } = extractCollations(sql)
  if (!trailing) return undefined
  try {
    const operand = parse(input, "expr")
    if (operand.type === "binary" || operand.type === "unary") return undefined
    const normalized = mapper?.expr(operand) ?? operand
    return `${toSql.expr(kind === undefined ? normalized : assignmentLiteral(normalized, kind))} COLLATE ${trailing}`
  } catch {
    return undefined
  }
}

// Comparison keys only. Keep the original SQL for dependency checks and rendering.
interface Comparison {
  readonly baseType?: string
  readonly domainCheck?: boolean
  readonly mapper?: IAstMapper
}

const comparable = (sql: string | undefined, { baseType, domainCheck, mapper }: Comparison): string | undefined => {
  if (sql === undefined) return undefined
  // The parser converts numbers to JS values, losing precision and trailing
  // zeroes. PostgreSQL can observe decimal scale via scale() or a text cast.
  const tokens = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, " ")
  if (/\d(?:\.?\d){15}/.test(tokens)) return sql.trim()
  const scales = tokens.match(/\.\d+/g)?.map(fraction => fraction.length - 1)
  const key = (value: string) => scales ? JSON.stringify([value, scales]) : value
  const kind = baseType === undefined ? undefined : assignmentType(baseType)
  try {
    const parsed = parse(sql, "expr")
    const expression = mapper?.expr(parsed) ?? parsed
    if (kind === undefined) return key(toSql.expr(expression))
    if (!domainCheck) return key(toSql.expr(assignmentLiteral(expression, kind)))
    if (expression.type === "binary" && ["=", "!=", "<", ">", "<=", ">="].includes(expression.op) &&
      expression.left.type === "ref" && expression.left.name === "value") {
      return key(toSql.expr({ ...expression, right: assignmentLiteral(expression.right, kind) }))
    }
    return key(toSql.expr(expression))
  } catch {
    // Preserve PostgreSQL syntax beyond the parser's coverage.
    return key(collated(sql, kind, mapper) ?? sql.trim())
  }
}

export const comparableDefault = (sql: string | undefined, baseType: string) =>
  comparable(sql, { baseType })
export const comparableDomainCheck = (sql: string | undefined, baseType: string) =>
  comparable(sql, { baseType, domainCheck: true })

// pg_get_expr exposes the varchar -> text relabel inside these calls.
// Other functions can distinguish the argument type (e.g. pg_typeof).
export const textFunctions: readonly string[] = [
  "lower", "upper", "initcap", "length", "char_length", "character_length", "octet_length", "bit_length", "reverse"
]

const varcharReference = (arg: Expr, table: TableModel) => {
  if (arg.type !== "cast" || arg.operand.type !== "ref" || arg.operand.table) return
  const { to, operand } = arg
  if (to.kind === "array" || to.name !== "text" || to.config || to.doubleQuoted ||
    (to.schema && to.schema !== "pg_catalog")) return
  const name = catalogName(operand.name)
  const column = table.columns.find(c => c.name === name)
  if (column && (!column.typeKind || column.typeKind === "b") &&
    (!column.typeSchema || column.typeSchema === "pg_catalog") &&
    assignmentType(column.ddlType) === "varchar") return operand
}

export const tableExpressions = (table: TableModel, overloads: ReadonlySet<string>) => {
  const mapper = astMapper(base => ({
    call(call) {
      const { name, schema } = call.function
      if (call.args.length === 1 && textFunctions.includes(name) &&
        (schema === "pg_catalog" || (!schema && !overloads.has(name)))) {
        const ref = varcharReference(call.args[0]!, table)
        if (ref) return { ...call, args: [ref] }
      }
      return base.super().call(call)
    }
  }))
  return {
    generated: (column: ColumnModel) => comparable(column.generatedSql, { baseType: column.ddlType, mapper }),
    expression: (value: DdlExpressionLike) => comparable(normalizeDdlExpressionSql(value), { mapper })
  }
}

export type TableExpressions = ReturnType<typeof tableExpressions>
