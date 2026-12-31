import { parse, toSql } from "pgsql-ast-parser"
import type { RenderState } from "../../internal/dialect.js"
import type { DdlExpressionLike } from "../../internal/table-options.js"
import { renderDdlExpressionSql } from "./schema-ddl.js"

// Mask identifiers and literals before inspecting parentheses or numeric tokens.
const quoted = /'(?:[^']|'')*'|"(?:[^"]|"")*"/g

const stripRedundantOuterParens = (value: string): string => {
  let current = value.trim()
  while (current.startsWith("(") && current.endsWith(")")) {
    const inner = current.slice(1, -1)
    let depth = 0
    for (const char of inner.replace(quoted, " ")) {
      if (char === "(") depth++
      if (char === ")") depth--
      if (depth < 0) return current
    }
    if (depth !== 0) break
    current = inner.trim()
  }
  return current
}

// COLLATE is outside pgsql-ast-parser's grammar. Normalize simple casts
// and whitespace without erasing quoted case, qualification or literal data.
const normalizeUnparsed = (value: string): string =>
  stripRedundantOuterParens(value
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\s+|\bCOLLATE\b/g, token => {
      if (token === "COLLATE") return "collate"
      if (token.startsWith("'")) return token
      // Let the SQL printer retain quotes around keywords such as "true".
      if (token.startsWith('"')) return token.replace(/^"([a-z_][a-z0-9_]*)"$/, (_, name: string) =>
        toSql.expr({ type: "ref", name }))
      return " "
    })
    .replace(
      /('(?:[^']|'')*'|"(?:[^"]|"")*")|cast\(((?:'(?:[^']|'')*'|"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*|\([^()]+\))) as ([^)]+)\)/gi,
      (_, literal: string | undefined, expression: string, target: string) =>
        literal ?? `${expression}::${target.trim()}`
    ))

export const normalizeDdlExpressionSql = (
  expression: DdlExpressionLike,
  state?: Partial<RenderState>
): string => {
  const rendered = renderDdlExpressionSql(expression, state)
  // JS numbers lose precision and decimal scale. Even 1.0 and 1.00 can
  // produce different predicates when passed to scale() or cast to text.
  if (/\d{16}|\.\d|\d[eE][+-]?\d/.test(rendered.replace(quoted, " "))) return normalizeUnparsed(rendered)
  try {
    const ast = parse(rendered, "expr")
    if (ast.type === "call" && ast.function.schema === "public" && (
      ast.function.name === "json_matches_schema" || ast.function.name === "jsonb_matches_schema"
    )) {
      // The default search path makes public functions visible unqualified.
      return stripRedundantOuterParens(toSql.expr({ ...ast, function: { name: ast.function.name } }))
    }
    return stripRedundantOuterParens(toSql.expr(ast))
  } catch {
    return normalizeUnparsed(rendered)
  }
}
