import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import * as JsonPath from "./json/path.js"
import { columnPredicateKey } from "./predicate/runtime.js"

const groupingIds = new WeakMap<object, string>()
let nextGroupingId = 0

const objectGroupingKey = (plan: unknown): string => {
  if (plan === null || typeof plan !== "object") {
    return "unknown"
  }
  const existing = groupingIds.get(plan)
  if (existing !== undefined) {
    return existing
  }
  const next = `${nextGroupingId++}`
  groupingIds.set(plan, next)
  return next
}

const literalGroupingKey = (value: unknown): string => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? "date:invalid"
      : `date:${value.toISOString()}`
  }
  if (value === null) {
    return "null"
  }
  switch (typeof value) {
    case "string":
      return `string:${JSON.stringify(value)}`
    case "number":
      return `number:${value}`
    case "boolean":
      return `boolean:${value}`
    default:
      return `literal:${JSON.stringify(value)}`
  }
}

const isExpression = (value: unknown): value is Expression.Any =>
  value !== null && typeof value === "object" && Expression.TypeId in value

const expressionGroupingKey = (value: unknown): string =>
  isExpression(value) ? groupingKeyOfExpression(value) : "missing"

const castTargetGroupingKey = (target: unknown): string => {
  const typed = target as { readonly dialect?: string; readonly kind?: string } | null | undefined
  return `${typed?.dialect}:${typed?.kind}`
}

const escapeGroupingText = (value: string): string => value.replace(/[\\,|=>]/g, "\\$&")

const customSqlGroupingKey = (
  strings: readonly string[],
  values: readonly (Expression.Any | ExpressionAst.SqlIdentifierNode)[]
): string => strings.map((part, index) => {
  const value = values[index]
  if (value === undefined) {
    return escapeGroupingText(part)
  }
  const rendered = isExpression(value)
    ? groupingKeyOfExpression(value)
    : `identifier:${JSON.stringify(value.parts)}`
  return `${escapeGroupingText(part)}${rendered}`
}).join("|")

const caseGroupingKey = (
  branches: unknown,
  fallback: unknown
): string => {
  const typedBranches = branches as readonly ExpressionAst.CaseBranchNode[]
  return `case(${typedBranches.map((branch) =>
    `when:${groupingKeyOfExpression(branch.when)}=>${groupingKeyOfExpression(branch.then)}`).join("|")};else:${groupingKeyOfExpression(fallback as Expression.Any)})`
}

const collationGroupingKey = (collation: unknown): string => {
  if (Array.isArray(collation)) {
    return collation.map((part) => escapeGroupingText(String(part))).join(",")
  }
  return escapeGroupingText(String(collation))
}

const jsonSegmentGroupingKey = (segment: unknown): string => {
  if (segment !== null && typeof segment === "object" && "kind" in segment) {
    switch ((segment as { readonly kind: string }).kind) {
      case "key":
        return `key:${escapeGroupingText((segment as JsonPath.KeySegment).key)}`
      case "index":
        return `index:${(segment as JsonPath.IndexSegment).index}`
      case "wildcard":
        return "wildcard"
      case "slice": {
        const slice = segment as JsonPath.SliceSegment
        return `slice:${slice.start ?? ""}:${slice.end ?? ""}`
      }
      case "descend":
        return "descend"
    }
  }
  if (typeof segment === "string") {
    return `key:${escapeGroupingText(segment)}`
  }
  if (typeof segment === "number") {
    return `index:${segment}`
  }
  return "unknown"
}

const jsonPathGroupingKey = (segments: unknown): string => {
  if (segments === undefined) {
    return ""
  }
  if (!Array.isArray(segments)) {
    return "unknown"
  }
  return segments.map(jsonSegmentGroupingKey).join(",")
}

const isJsonPath = (value: unknown): value is JsonPath.Path =>
  value !== null && typeof value === "object" && JsonPath.TypeId in value

const jsonOpaquePathGroupingKey = (value: unknown): string => {
  if (isJsonPath(value)) {
    return `jsonpath:${jsonPathGroupingKey(value.segments)}`
  }
  if (typeof value === "string") {
    return `jsonpath:${escapeGroupingText(value)}`
  }
  if (isExpression(value)) {
    return `jsonpath:${groupingKeyOfExpression(value)}`
  }
  return "jsonpath:unknown"
}

const jsonKeysGroupingKey = (keys: unknown): string => {
  if (!Array.isArray(keys) || keys.length === 0) {
    return ""
  }
  return keys.map((key) => escapeGroupingText(String(key))).join(",")
}

const jsonBuildObjectGroupingKey = (entries: unknown): string => {
  return (entries as readonly { readonly key: string; readonly value: Expression.Any }[]).map((entry) =>
    `${escapeGroupingText(entry.key)}=>${groupingKeyOfExpression(entry.value)}`).join("|")
}

export const groupingKeyOfExpression = (expression: Expression.Any): string => {
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  switch (ast.kind) {
    case "column":
      return `column:${columnPredicateKey(ast.tableName, ast.columnName)}`
    case "literal":
      return `literal:${literalGroupingKey(ast.value)}`
    case "parameter":
      return `parameter:${escapeGroupingText(ast.value.name)}`
    case "cast":
      return `cast(${groupingKeyOfExpression(ast.value)} as ${castTargetGroupingKey(ast.target)})`
    case "collate":
      return `collate(${groupingKeyOfExpression(ast.value)},${collationGroupingKey(ast.collation)})`
    case "function":
      return `function(${escapeGroupingText(ast.name)},${ast.args.map(groupingKeyOfExpression).join(",")})`
    case "customSql":
      return `customSql(${customSqlGroupingKey(ast.strings, ast.values)})`
    case "case":
      return caseGroupingKey(ast.branches, ast.else)
    case "exists":
    case "scalarSubquery":
      return `${ast.kind}(${objectGroupingKey(ast.plan)})`
    case "inSubquery":
      return `inSubquery(${groupingKeyOfExpression(ast.left)},${objectGroupingKey(ast.plan)})`
    case "comparisonAny":
    case "comparisonAll":
      return `${ast.kind}(${ast.operator},${groupingKeyOfExpression(ast.left)},${objectGroupingKey(ast.plan)})`
    case "jsonHasKey":
    case "jsonKeyExists":
    case "jsonHasAnyKeys":
    case "jsonHasAllKeys":
      return `json(${ast.kind},${expressionGroupingKey(ast.base)},${jsonKeysGroupingKey(ast.keys)})`
    case "jsonSet":
      return `json(${ast.kind},${expressionGroupingKey(ast.base)},${expressionGroupingKey(ast.newValue)},${jsonPathGroupingKey(ast.segments)},${ast.createMissing})`
    case "jsonInsert":
      return `json(${ast.kind},${expressionGroupingKey(ast.base)},${expressionGroupingKey(ast.insert)},${jsonPathGroupingKey(ast.segments)},${ast.insertAfter})`
    case "jsonPathExists":
    case "jsonPathMatch":
      return `json(${ast.kind},${expressionGroupingKey(ast.base)},${jsonOpaquePathGroupingKey(ast.query)})`
    case "jsonBuildObject":
      return `json(${ast.kind},${jsonBuildObjectGroupingKey(ast.entries)})`
    case "window":
      return JSON.stringify([
        "window", ast.function, expressionGroupingKey(ast.value), expressionGroupingKey(ast.offset),
        expressionGroupingKey(ast.defaultValue), ast.partitionBy.map(groupingKeyOfExpression),
        ast.orderBy.map(term => [groupingKeyOfExpression(term.value), term.direction]), ast.frame
      ])
    case "excluded":
      return `excluded:${escapeGroupingText(ast.columnName)}`
    default:
      // The remaining operators share four shapes. Keep the operator name
      // in the key without duplicating every member of each family.
      if ("base" in ast) return `${ast.kind}(${expressionGroupingKey(ast.base)},${jsonPathGroupingKey(ast.segments)})`
      if ("right" in ast) return `${ast.kind}(${expressionGroupingKey(ast.left)},${expressionGroupingKey(ast.right)})`
      if ("values" in ast && ast.values) return `${ast.kind}(${ast.values.map(groupingKeyOfExpression).join(",")})`
      if ("value" in ast) return `${ast.kind}(${expressionGroupingKey(ast.value)})`
      return `unknown:${ast.kind}`
  }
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
