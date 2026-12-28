import { renderDdlExpressionSql, type TableModel, type ColumnModel } from "effect-qb/postgres/metadata"
import { astVisitor, parse, type Expr as PgSqlExpr } from "pgsql-ast-parser"
import { parseIdentifierPart } from "./postgres-identifier.js"
import { inferPostgresTypeKind } from "./postgres-type-utils.js"

export const objectKey = (
  schemaName: string | undefined,
  name: string
): string =>
  JSON.stringify([schemaName ?? "public", name])

export const parseQualifiedNameLiteral = (
  value: string
): {
  readonly schemaName?: string
  readonly name: string
} | undefined => {
  const trimmed = value.trim()
  const nameOf = (part: { value: string; quoted: boolean }) => part.quoted ? part.value : part.value.toLowerCase()
  const first = parseIdentifierPart(trimmed, 0)
  if (!first || !first.value) return undefined
  if (first.next === trimmed.length) return { name: nameOf(first) }
  if (trimmed[first.next] !== ".") return undefined
  const second = parseIdentifierPart(trimmed, first.next + 1)
  if (!second || !second.value || second.next !== trimmed.length) return undefined
  return { schemaName: nameOf(first), name: nameOf(second) }
}

export const extractSequenceReference = (
  expression: PgSqlExpr,
  fallbackSchemaName?: string
): {
  readonly schemaName?: string
  readonly name: string
} | undefined => {
  switch (expression.type) {
    case "string": {
      const parsed = parseQualifiedNameLiteral(expression.value)
      return parsed === undefined
        ? undefined
        : {
            ...parsed,
            schemaName: parsed.schemaName ?? fallbackSchemaName
          }
    }
    case "cast":
      return extractSequenceReference(expression.operand, fallbackSchemaName)
    default:
      return undefined
  }
}

export const inferTypeNameFromDdl = (ddlType: string): {
  readonly schemaName?: string
  readonly kind: string
} => {
  const normalized = ddlType.trim()
  const withoutArray = normalized.replace(/(?:\[\])+$/, "")
  const withoutParams = withoutArray.replace(/\(.+\)$/, "")
  const parsed = parseQualifiedNameLiteral(withoutParams)
  if (parsed === undefined) {
    return {
      schemaName: undefined,
      kind: inferPostgresTypeKind(ddlType)
    }
  }
  return {
    schemaName: parsed.schemaName,
    kind: parsed.name
  }
}

interface ReferenceCounts {
  readonly enumUsageByKey: Map<string, number>
  readonly sequenceUsageByKey: Map<string, number>
}

const increment = (map: Map<string, number>, key: string) =>
  map.set(key, (map.get(key) ?? 0) + 1)

// pgsql-ast-parser removes surrounding quotes but retains escaped quotes.
const catalogName = (identifier: string) => identifier.replaceAll('""', '"')

/** Unknown syntax may reference any base column. */
export const generatedColumnInputs = (sql: string): ReadonlySet<string> | undefined => {
  try {
    const inputs = new Set<string>()
    astVisitor(() => ({
      ref: ref => { inputs.add(catalogName(ref.name)) }
    })).expr(parse(sql, "expr"))
    return inputs
  } catch {
    return undefined
  }
}

/** Only literal regclass references and explicit casts establish static dependencies. */
export const collectExpressionReferences = (
  sql: string,
  knownTypes: ReadonlySet<string>,
  counts: ReferenceCounts,
  fallbackSchemaName?: string,
  mode: "expression" | "query" = "expression"
): void => {
  if (!/nextval|currval|setval|::|cast\s*\(/i.test(sql)) return
  const visitor = astVisitor((visitor) => ({
    call: (call) => {
      if (["nextval", "currval", "setval"].includes(call.function.name.toLowerCase()) && call.args.length > 0 &&
          (!call.function.schema || call.function.schema === "pg_catalog")) {
        const sequence = extractSequenceReference(call.args[0]!, fallbackSchemaName)
        if (sequence) increment(counts.sequenceUsageByKey, objectKey(sequence.schemaName, sequence.name))
      }
      visitor.super().call(call)
    },
    cast: (cast) => {
      let type = cast.to
      while (type.kind === "array") type = type.arrayOf
      const key = objectKey(type.schema === undefined ? fallbackSchemaName : catalogName(type.schema), catalogName(type.name))
      if (knownTypes.has(key)) increment(counts.enumUsageByKey, key)
      visitor.super().cast(cast)
    }
  }))
  try {
    if (mode === "query") {
      for (const query of parse(sql)) visitor.statement(query)
    } else {
      visitor.expr(parse(sql, "expr"))
    }
  } catch {
    // Some extensions have syntax that the optional expression parser cannot represent.
  }
}

export const columnTypeKey = (
  column: ColumnModel,
  knownTypes: ReadonlySet<string>,
  tableSchema?: string
): string | undefined => {
  const direct = objectKey(column.typeSchema, column.dbTypeKind)
  const type = inferTypeNameFromDdl(column.ddlType)
  const inferred = objectKey(type.schemaName ?? column.typeSchema, type.kind)
  if (type.schemaName !== undefined) return knownTypes.has(inferred) ? inferred : undefined
  if (knownTypes.has(direct)) return direct
  if (knownTypes.has(inferred)) return inferred
  if (column.typeSchema === undefined) {
    const local = objectKey(tableSchema, type.kind)
    if (knownTypes.has(local)) return local
  }
  return undefined
}

export const countTableReferences = (
  table: TableModel,
  knownTypes: ReadonlySet<string>,
  fallbackSchemaName: string = table.schemaName ?? "public"
): ReferenceCounts => {
  const counts: ReferenceCounts = {
    enumUsageByKey: new Map(),
    sequenceUsageByKey: new Map()
  }
  const visit = (sql: string) => collectExpressionReferences(sql, knownTypes, counts, fallbackSchemaName)
  for (const column of table.columns) {
    const key = columnTypeKey(column, knownTypes, table.schemaName)
    if (key !== undefined) {
      increment(counts.enumUsageByKey, key)
    }
    if (column.defaultSql) visit(column.defaultSql)
    if (column.generatedSql) visit(column.generatedSql)
  }
  const visitExpression = (expression: Parameters<typeof renderDdlExpressionSql>[0]) => {
    let sql: string
    try {
      sql = renderDdlExpressionSql(expression)
    } catch {
      return // Legacy source discovery tolerates unknown option metadata.
    }
    visit(sql)
  }
  for (const option of table.options) {
    if (!option) continue
    if ((option.kind === "check" || option.kind === "index") && option.predicate) {
      visitExpression(option.predicate)
    }
    if (option.kind === "index") {
      for (const key of Array.isArray(option.keys) ? option.keys : []) {
        if (key?.kind === "expression") visitExpression(key.expression)
      }
    }
  }
  return counts
}
