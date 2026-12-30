import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import * as JsonPath from "./json/path.js"
import { columnPredicateKey } from "./predicate/runtime.js"

const groupingIds = new WeakMap<object, number>()
let nextGroupingId = 0

const planId = (plan: object) => {
  if (!plan || typeof plan !== "object") return
  if (!groupingIds.has(plan)) groupingIds.set(plan, nextGroupingId++)
  return groupingIds.get(plan)
}

const isExpression = (value: unknown): value is Expression.Any =>
  value !== null && typeof value === "object" && Expression.TypeId in value

// SQL path shorthand and the equivalent explicit segment must compare equal.
const path = (segments: readonly (JsonPath.CanonicalSegment | string | number)[] = []) =>
  !Array.isArray(segments) ? undefined : segments.map(segment => {
    if (!segment || typeof segment !== "object") return segment
    switch (segment.kind) {
      case "key": return segment.key
      case "index": return segment.index
      case "slice": return [segment.kind, segment.start, segment.end]
      default: return [segment.kind]
    }
  })

const order = (term: ExpressionAst.WindowOrderByNode): unknown => [parts(term.value), term.direction]

// Encode a tree of tuples once. Quoted literals, identifiers, SQL fragments and
// JSON keys can all contain delimiters, including the commas used in lists.
const parts = (value: unknown): unknown => {
  if (!isExpression(value)) return undefined
  const ast = (value as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]
  const { kind } = ast
  const modifiers = "modifiers" in ast ? ast.modifiers : undefined
  const clauses = modifiers && [modifiers.distinct, parts(modifiers.filter), modifiers.orderBy?.map(order)]
  switch (kind) {
    case "column": return `column:${columnPredicateKey(ast.tableName, ast.columnName)}`
    case "literal": {
      const literal = ast.value
      if (literal instanceof Date) return [kind, "date", literal.getTime()]
      return [kind, typeof literal, typeof literal === "number" || typeof literal === "bigint" ? String(literal) : literal]
    }
    case "parameter": return [kind, ast.value.name]
    case "cast": return [kind, parts(ast.value), ast.target?.dialect, ast.target?.kind]
    case "collate": return [kind, parts(ast.value), ast.collation]
    case "function": return [kind, ast.name, ast.args.map(parts), ast.withinGroup, clauses]
    case "customSql": return [kind, ast.strings, ast.values.map(item => isExpression(item) ? parts(item) : ["identifier", item.parts]), clauses]
    case "case": return [kind, ast.branches.map(branch => [parts(branch.when), parts(branch.then)]), parts(ast.else)]
    case "exists":
    case "scalarSubquery": return [kind, planId(ast.plan)]
    case "inSubquery": return [kind, parts(ast.left), planId(ast.plan)]
    case "comparisonAny":
    case "comparisonAll": return [kind, ast.operator, parts(ast.left), planId(ast.plan)]
    case "jsonSet": return [kind, parts(ast.base), parts(ast.newValue), path(ast.segments), ast.createMissing]
    case "jsonInsert": return [kind, parts(ast.base), parts(ast.insert), path(ast.segments), ast.insertAfter]
    case "jsonPathExists":
    case "jsonPathMatch": {
      const query = ast.query
      return [kind, parts(ast.base), typeof query === "string" ? query :
        query && typeof query === "object" && JsonPath.TypeId in query ? ["path", path(query.segments)] : ["expression", parts(query)]]
    }
    case "jsonLength": return [kind, parts(ast.value), "native" in ast && !!ast.native]
    case "jsonBuildObject": return [kind, ast.entries?.map(entry => [entry.key, parts(entry.value)])]
    case "window":
      return [kind, ast.function, parts(ast.value), parts(ast.offset), parts(ast.defaultValue), ast.partitionBy.map(parts),
        ast.orderBy.map(order), ast.frame]
    case "excluded": return [kind, ast.columnName]
    default:
      if ("base" in ast) return [kind, parts(ast.base), "keys" in ast ? ast.keys : path(ast.segments)]
      if ("right" in ast) return [kind, parts(ast.left), parts(ast.right)]
      if ("values" in ast && ast.values) return [kind, ast.values.map(parts)]
      return [kind, "value" in ast && parts(ast.value), clauses]
  }
}

export const groupingKeyOfExpression = (expression: Expression.Any): string => {
  const key = parts(expression)
  // Plain column keys are also used for primary-key dependency lookups.
  return typeof key === "string" ? key : JSON.stringify(key)
}

export const dedupeGroupedExpressions = <Values extends readonly Expression.Any[]>(
  values: Values
): Values => {
  const seen = new Set<string>()
  return values.filter((value) => {
    const key = groupingKeyOfExpression(value)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  }) as unknown as Values
}
