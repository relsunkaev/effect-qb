import { renderIdentifier } from "effect-qb/postgres/metadata"
import { parseIdentifierPart } from "./postgres-identifier.js"

const normalize = (value: string): string =>
  value.trim().replace(/\s+/g, " ").toLowerCase()

const stripOuterQuotes = (value: string): string =>
  value.startsWith("\"") && value.endsWith("\"")
    ? value.slice(1, -1).replaceAll("\"\"", "\"")
    : value

const renderCanonicalIdentifier = (value: string, quoted: boolean): string =>
  renderIdentifier(quoted ? value : value.toLowerCase())

const parseQualifiedTypeName = (
  value: string
): { readonly schemaName: string; readonly name: string } | undefined => {
  const schema = parseIdentifierPart(value, 0)
  if (schema === undefined || value[schema.next] !== ".") {
    return undefined
  }
  const name = parseIdentifierPart(value, schema.next + 1)
  return name !== undefined && name.next === value.length
    ? {
        schemaName: renderCanonicalIdentifier(schema.value, schema.quoted),
        name: renderCanonicalIdentifier(name.value, name.quoted)
      }
    : undefined
}

const parseTypeKindName = (value: string): string | undefined => {
  const first = parseIdentifierPart(value, 0)
  if (first !== undefined && value[first.next] === ".") {
    const second = parseIdentifierPart(value, first.next + 1)
    return second !== undefined && second.next === value.length
      ? canonicalBaseType(second.quoted ? second.value : second.value.toLowerCase())
      : undefined
  }
  return first !== undefined && first.next === value.length
    ? canonicalBaseType(first.quoted ? first.value : first.value.toLowerCase())
    : undefined
}

const canonicalBaseType = (value: string): string => {
  switch (value) {
    case "boolean":
      return "bool"
    case "smallint":
      return "int2"
    case "int":
    case "integer":
      return "int4"
    case "bigint":
      return "int8"
    case "dec":
    case "decimal":
      return "numeric"
    case "real":
      return "float4"
    case "double precision":
      return "float8"
    case "character varying":
      return "varchar"
    case "character":
    case "bpchar":
      return "char"
    case "time without time zone":
      return "time"
    case "time with time zone":
      return "timetz"
    case "timestamp without time zone":
      return "timestamp"
    case "timestamp with time zone":
      return "timestamptz"
    case "bit varying":
      return "varbit"
    case "jsonb":
      return "jsonb"
    default:
      return value
  }
}

export const normalizePostgresTypeName = normalize

export const canonicalizePostgresTypeName = (value: string): string => {
  const trimmed = value.trim()
  if (trimmed.endsWith("[]")) {
    return `${canonicalizePostgresTypeName(trimmed.slice(0, -2))}[]`
  }
  // Resolve names before normalizing built-ins. A leading underscore on a
  // schema is unrelated to the catalog's naming convention for array types.
  const rawBase = trimmed.replace(/\s*\([^()]+\)$/, "")
  const suffix = trimmed.slice(rawBase.length).trimStart()
  const qualified = parseQualifiedTypeName(rawBase)
  if (qualified) return `${qualified.schemaName}.${qualified.name}${suffix}`
  // Quoted names are case and whitespace sensitive. PostgreSQL also resolves
  // "integer" as an identifier, whereas unquoted INTEGER aliases int4.
  const identifier = parseIdentifierPart(rawBase, 0)
  if (identifier?.quoted && identifier.next === rawBase.length) {
    // format_type emits "char" for the internal PostgreSQL type. Its catalog
    // key is char, even though a schema named "char" must stay quoted.
    if (identifier.value === "char") return identifier.value + suffix
    const name = canonicalBaseType(identifier.value) !== identifier.value
      ? rawBase
      : renderCanonicalIdentifier(identifier.value, true)
    return name + suffix
  }
  const normalized = normalize(trimmed)
  const arrayPrefix = /^_+/.exec(normalized)
  if (arrayPrefix !== null) {
    const depth = arrayPrefix[0].length
    const base = stripOuterQuotes(normalized.slice(depth))
    return `${canonicalBaseType(base)}${"[]".repeat(depth)}`
  }
  const base = normalize(rawBase)
  const unquotedBase = stripOuterQuotes(base)
  if (unquotedBase === "character" || unquotedBase === "bpchar") {
    return `${canonicalBaseType(unquotedBase)}${suffix || "(1)"}`
  }
  return `${canonicalBaseType(unquotedBase)}${suffix}`
}

/** PostgreSQL reports an explicit zero scale even when the source omits it. */
export const comparableTypeName = (value: string): string =>
  canonicalizePostgresTypeName(value).replace(
    /^numeric\(\s*(\d+)\s*(?:,\s*(-?\d+)\s*)?\)(?=(?:\[\])*$)/,
    (_, precision, scale) => `numeric(${precision},${scale ?? "0"})`
  )

export const inferPostgresTypeKind = (ddlType: string): string => {
  const trimmed = ddlType.trim()
  if (trimmed.endsWith("[]")) {
    return `${inferPostgresTypeKind(trimmed.slice(0, -2))}[]`
  }
  const normalized = normalize(trimmed)
  const arrayPrefix = /^_+/.exec(normalized)
  if (arrayPrefix !== null && !normalized.includes(".")) {
    const depth = arrayPrefix[0].length
    const base = stripOuterQuotes(normalized.slice(depth))
    return `${canonicalBaseType(base)}${"[]".repeat(depth)}`
  }
  const rawBase = trimmed.replace(/\s*\([^()]+\)$/, "")
  const parsedKind = parseTypeKindName(rawBase)
  if (parsedKind !== undefined) {
    return parsedKind
  }
  const base = stripOuterQuotes(normalized.replace(/\s*\([^()]+\)$/, ""))
  return canonicalBaseType(base)
}
